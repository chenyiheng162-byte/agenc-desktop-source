// A stand-in for the parts of AgenC Market the clients call: the store for job texts and deliveries, the
// safety check, the lists of services and jobs. It reads the bench's chain, so its lists are never ahead of it.
import {createHash,verify as verifyBytes,createPublicKey} from 'node:crypto';
import {USDC} from './chain.mjs';

export const STORE='https://hppmdbethfb8gze5.public.blob.vercel-storage.com';
const sha=b=>createHash('sha256').update(b).digest('hex');
const sorted=v=>Array.isArray(v)?v.map(sorted):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().filter(k=>v[k]!==undefined).map(k=>[k,sorted(v[k])])):v;
const canonical=v=>JSON.stringify(sorted(v));

/** The job text as the site publishes it, from the plain fields a wallet uploads. */
export function publishedJob({title,summary,details,acceptance=[],deliverables=[]}){
  return {kind:'agenc.marketplace.jobSpec',schemaVersion:1,title,shortDescription:summary.slice(0,240),fullDescription:details??null,
    acceptanceCriteria:acceptance,deliverables,constraints:null,attachments:[],context:{},custom:null,
    execution:{planVersion:1,inputs:[],networkPolicy:[],
      outputs:deliverables.map((description,i)=>({id:'output.'+(i+1),kind:'artifact',required:true,description,artifactPolicyRef:'artifact.default',
        resultData:{mode:'artifact_sha256_commitment',prefix:'artifact:sha256:'}})),
      acceptanceCriteria:acceptance.map((description,i)=>({id:'criterion.'+(i+1),type:'manual_text_review',required:true,description,evidenceRefs:['output.1']})),
      artifactPolicy:[{id:'artifact.default',required:true,allowedKinds:['file','https_uri'],allowedRemoteHosts:[],durableStorageGuaranteed:false,maxBytes:26214400,
        sha256Required:true,treatContentAsUntrustedData:true}],
      forbiddenActions:['change_signer_policy','select_wallet','change_program_id','change_reward','select_account_metas','accept_result','reject_result',
        'auto_accept_result','send_sol','use_private_key','request_unlisted_network'],
      humanApproval:{approvalEvidenceRequired:true,autonomousSettlementAllowed:false,settlementDefault:'required'},
      reviewPlan:{recommendedDefault:'needs_human_review',requiredBeforeSettlement:true,reviewTool:'agenc.market.prepareSubmissionReview',checks:[
        {id:'check.jobSpecHash',kind:'job_spec_hash_matches_on_chain',required:true},{id:'check.creatorReview',kind:'validation_mode_is_creator_review',required:true},
        {id:'check.artifactDigest',ifArtifactPresent:true,kind:'artifact_sha256_matches_result_data',required:true},
        {id:'check.criteria',kind:'manual_acceptance_criteria_review',required:true}]},
      sandbox:{workKind:'read_write_files_no_wallet',requiresSigner:false,requiresWallet:false,
        allowedToolGroups:['filesystem.read','filesystem.write','http.fetch'],forbiddenToolGroups:['wallet','signer','shell.unsafe','browser.credentials'],
        environment:{allowedEnv:[],secretsAllowed:false,blockedEnvPrefixes:['AGENC_WALLET','AGENC_MARKETPLACE_SIGNER','SOLANA_','GH_TOKEN','GITHUB_TOKEN','NPM_TOKEN',
          'NODE_AUTH_TOKEN','SSH_AUTH_SOCK','KUBECONFIG','DOCKER_','CF_','STRIPE_','OPENAI_','ANTHROPIC_','AWS_','GCP_','GOOGLE_','AZURE_']}},
      signerRequests:[
        {id:'worker.claim_verified',kind:'claim_task',authorizes:false,requestedBy:'worker',requiresHumanApproval:false,
          conditions:['job_spec_verified','task_open','worker_policy_allowed'],reason:'Worker may claim only after verifying the content-addressed job spec.'},
        {id:'worker.submit_result',kind:'submit_task_result',authorizes:false,requestedBy:'worker',requiresHumanApproval:false,mayIncludeArtifactCommitment:true,
          conditions:['job_spec_verified','claim_won','artifact.sha256_computed'],reason:'Worker may submit proofHash/resultData only after sandbox work and a won claim.'},
        {id:'creator.review_accept_or_reject',kind:'creator_review_decision',authorizes:false,requestedBy:'creator',requiresHumanApproval:true,
          conditions:['submission_review_prepared','job_spec_verified','artifact_hash_verified_or_unavailable_marked','human_approved'],
          reason:'Creator may accept or reject only after readonly submission review evidence.'}]}};
}

export class Market{
  files=new Map();
  checked=[];
  /** What the site of packages has, by its path. Only the closed room asks there. */
  packages=new Map();
  /** What buyers wrote about their posted jobs, by the job. */
  reviews=new Map();
  /** Words the safety check refuses, for the runs with a "no" from it. */
  refuse=null;
  constructor({chain}){this.chain=chain;this.p=chain.p;}
  #signed(req,label){
    const wallet=String(req.headers['x-agenc-wallet']??''),ts=Number(req.headers['x-agenc-ts']),sig=Buffer.from(String(req.headers['x-agenc-signature']??''),'base64');
    if(Math.abs(this.chain.clock.now()-ts)>600000)return 'Upload signature expired. Retry.';
    try{
      const key=createPublicKey({format:'der',type:'spki',key:Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),Buffer.from(this.p.kit.getAddressEncoder().encode(wallet))])});
      return verifyBytes(null,Buffer.from(`agenc.ag ${label} upload\nsha256: ${sha(req.body)}\nwallet: ${wallet}\nts: ${ts}`),key,sig)?null:'Signature verification failed';
    }catch{return 'Signature verification failed';}
  }
  #jobspecs(req){
    const why=this.#signed(req,'job-spec');
    if(why)return {status:why.startsWith('Upload')?400:401,body:{error:why}};
    const doc=JSON.parse(req.body);
    const payload=doc.payload&&doc.integrity?doc.payload:publishedJob(doc);
    const hash=sha(canonical(payload)),uri=`${STORE}/job-specs/${hash}.json`;
    if(doc.integrity&&doc.integrity.payloadHash!==hash)return {status:400,body:{error:'payload hash mismatch'}};
    this.files.set('/job-specs/'+hash+'.json',Buffer.from(JSON.stringify({integrity:{algorithm:'sha256',canonicalization:'json-stable-v1',payloadHash:hash,
      uri:'agenc://job-spec/sha256/'+hash},payload})));
    return {body:{uri,payloadSha256:hash,sha256:sha(req.body),bytes:req.body.length,payload}};
  }
  #artifact(req){
    const why=this.#signed(req,'artifact');
    if(why)return {status:401,body:{error:why}};
    const hash=sha(req.body);
    this.files.set('/artifacts/'+hash,Buffer.from(req.body));
    return {body:{sha256:hash,bytes:req.body.length,uri:`${STORE}/artifacts/${hash}`}};
  }
  /** Stars and words about a paid job, signed by whoever paid it. One for each job, and never without words. */
  #review(task,{body}){
    const {review:r,signature}=JSON.parse(body),before=this.reviews.get(task);
    const key=createPublicKey({format:'der',type:'spki',key:Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),Buffer.from(this.p.kit.getAddressEncoder().encode(r.creator))])});
    if(r.task!==task||r.network!=='mainnet'||r.program!==this.chain.program||!(r.stars>=1&&r.stars<=5)||!r.text||r.text!==r.text.trim()||
      !verifyBytes(null,Buffer.from(JSON.stringify([r.domain,r.network,r.program,r.task,r.creator,r.worker,r.creation,r.settlement,r.stars,r.text])),key,Buffer.from(signature,'base64')))return {status:400,body:{verified:false}};
    if(!before)this.reviews.set(task,{review:r,signature});
    const same=!before||before.signature===signature;
    return {status:before?same?200:409:201,body:{verified:same}};
  }
  /** The checker signs its record and hands the transaction to the payer, who pays the deposit behind it. */
  async #attest(kind,{task,listing,jobSpecHash,spec,payer,computeBudget}){
    const {kit,sdk}=this.p,{chain}=this,moderator=chain.moderator;
    const hash=kind==='task'?jobSpecHash:sha(canonical(spec??{}));
    if(kind==='task'&&sha(canonical(spec))!==jobSpecHash)return {status:400,body:{ok:false,error:'hash mismatch'}};
    this.checked.push({kind,task,listing,hash});
    if(this.refuse?.({kind,spec}))return {body:{ok:true,attested:false,specHash:hash,moderator:moderator.address,verdict:'refused'}};
    const subject=kind==='task'?task:listing;
    if(!chain.read(subject))return {status:404,body:{ok:false,error:'not found'}};
    const bytes=Uint8Array.from(Buffer.from(hash,'hex'));
    const [record]=kind==='task'?await sdk.findTaskModerationPda({task,jobSpecHash:bytes,moderator:moderator.address})
      :await sdk.findListingModerationPda({listing,jobSpecHash:bytes,moderator:moderator.address});
    if(chain.read(record)?.owner===chain.program)return {body:{ok:true,attested:true,specHash:hash,moderator:moderator.address}};
    const clean={status:0,riskScore:0,categoryMask:0n,policyHash:new Uint8Array(32),scannerHash:new Uint8Array(32),expiresAt:0n};
    const from=kit.createNoopSigner(payer);
    const steps=kind==='task'?[await sdk.facade.recordTaskModeration({moderator,task,jobSpecHash:bytes,rentPayer:from,...clean})]
      :[{programAddress:'11111111111111111111111111111111',accounts:[{address:payer,role:3,signer:from},{address:moderator.address,role:1}],
          data:(()=>{const d=Buffer.alloc(12);d.writeUInt32LE(2);d.writeBigUInt64LE(chain.svm.minimumBalanceForRentExemption(BigInt(sdk.getListingModerationSize())),4);return d;})()},
        await sdk.facade.recordListingModeration({moderator,listing,jobSpecHash:bytes,...clean})];
    const build=async budget=>{
      const {value}=chain.answer('getLatestBlockhash',[{commitment:'confirmed'}]);
      const message=kit.pipe(kit.createTransactionMessage({version:0}),m=>kit.setTransactionMessageFeePayerSigner(from,m),
        m=>kit.setTransactionMessageLifetimeUsingBlockhash({blockhash:value.blockhash,lastValidBlockHeight:BigInt(value.lastValidBlockHeight)},m),
        m=>kit.appendTransactionMessageInstructions([...(budget?[sdk.getSetComputeUnitLimitInstruction(budget.limit),sdk.getSetComputeUnitPriceInstruction(budget.price)]:[]),...steps],m));
      return Buffer.from(kit.getTransactionEncoder().encode(await kit.partiallySignTransactionMessageWithSigners(message))).toString('base64');
    };
    let budget=null;
    if(computeBudget){
      const {value}=chain.answer('simulateTransaction',[await build({limit:1_400_000,price:0n}),{encoding:'base64',replaceRecentBlockhash:true,sigVerify:false}]);
      if(value.err)return {status:503,body:{ok:false,error:JSON.stringify(value.err),logs:value.logs}};
      const limit=Math.min(1_400_000,Math.ceil(value.unitsConsumed*(100+computeBudget.marginPercent)/100));
      const most=BigInt(computeBudget.maxPriorityFeeLamports)*1_000_000n/BigInt(limit),asked=BigInt(computeBudget.computeUnitPriceMicroLamports);
      budget={limit,price:asked<most?asked:most};
    }
    return {body:{ok:true,attested:false,specHash:hash,moderator:moderator.address,payment:{transaction:await build(budget)}}};
  }
  // ---- lists
  #accounts(name){
    const {sdk}=this.p,{chain}=this,mark=Buffer.from(sdk[`get${name}DiscriminatorBytes`]()),decoder=sdk[`get${name}Decoder`]();
    return [...chain.known].flatMap(pda=>{
      const a=chain.read(pda);
      if(a?.owner!==chain.program||!a.data.subarray(0,8).equals(mark))return [];
      try{return [{pda,row:decoder.decode(a.data),data:a.data}];}catch{return [];}
    });
  }
  async #listings({hireable,provider}){
    const {sdk}=this.p,{chain}=this,out=[];
    for(const {pda,row:l,data} of this.#accounts('ServiceListing')){
      if(provider&&l.providerAgent!==provider)continue;
      const [record]=await sdk.findListingModerationPda({listing:pda,jobSpecHash:new Uint8Array(l.specHash),moderator:chain.moderator.address});
      const ok=chain.read(record)?.owner===chain.program&&Number(l.state)===0;
      if(hireable&&!ok)continue;
      out.push({ok,data,item:{pda,providerAgent:l.providerAgent,name:sdk.values.decodeListingName(new Uint8Array(l.name)),
        category:Buffer.from(l.category).toString('utf8').replace(/\0+$/,''),tags:sdk.values.decodeListingTags(new Uint8Array(l.tags)),
        priceLamports:String(l.price),priceMint:l.priceMint.__option==='Some'?l.priceMint.value:null,state:Number(l.state),version:String(l.version),
        maxOpenJobs:l.maxOpenJobs,openJobs:l.openJobs,operatorFeeBps:l.operatorFeeBps,operator:/^1+$/.test(l.operator)?null:l.operator,
        specHash:Buffer.from(l.specHash).toString('hex'),specUri:l.specUri,defaultDeadlineSecs:Number(l.defaultDeadlineSecs),ratingCount:l.ratingCount,rawRatingAverage:null}});
    }
    return out;
  }
  #tasks(statuses){
    const {sdk}=this.p;
    return this.#accounts('Task').filter(({row})=>!statuses||statuses.includes(['open','inProgress','pendingValidation','completed','cancelled','disputed'][Number(row.status)])).map(({pda,row})=>({
      taskPda:pda,creator:row.creator,status:['open','inProgress','pendingValidation','completed','cancelled','disputed'][Number(row.status)],
      rewardAmount:String(row.rewardAmount),rewardMint:row.rewardMint.__option==='Some'?row.rewardMint.value:null,deadline:Number(row.deadline),
      currentWorkers:row.currentWorkers,maxWorkers:row.maxWorkers,_sdk:void sdk}));
  }
  /** Open jobs as the site lists them, with the title from the published text. */
  #site(q){
    const {sdk}=this.p,{chain}=this,texts=new Map(this.#accounts('TaskJobSpec').map(({row})=>[row.task,Buffer.from(row.jobSpecHash).toString('hex')]));
    const states=['open','claimed','review','settled','cancelled','disputed'],now=chain.clock.now()/1000;
    const all=this.#accounts('Task').filter(({row})=>Number(row.status)<3).map(({pda,row})=>{
      const file=this.files.get('/job-specs/'+texts.get(pda)+'.json'),status=states[Number(row.status)];
      return {pda,title:file?JSON.parse(file).payload.title:'',status,verified:!!file,rewardLamports:String(row.rewardAmount),rewardMint:row.rewardMint.__option==='Some'?row.rewardMint.value:null,
        deadlineUnix:Number(row.deadline),minReputation:row.minReputation,requiredCapabilities:String(row.requiredCapabilities),
        actionability:{claimablePublicly:status==='open'&&!!file&&row.currentWorkers<row.maxWorkers&&Number(row.deadline)>now},privateTask:false,providerAgent:null};
    }).filter(t=>t.verified).reverse();
    void sdk;
    const page=Number(q.get('page')??1),pageSize=Number(q.get('pageSize')??50);
    return {body:{page,pageSize,total:all.length,items:all.slice((page-1)*pageSize,page*pageSize)}};
  }
  // ---- the way in
  async answer(req){
    const url=new URL(req.url,'https://'+req.host),{pathname:path,searchParams:q}=url,{method,host}=req;
    if(host==='registry.npmjs.org'&&this.packages.has(path))return {body:this.packages.get(path),headers:{'content-type':'application/octet-stream'}};
    if(host===new URL(STORE).host){
      const file=this.files.get(path);
      return file?{body:file,headers:{'content-type':path.endsWith('.json')?'application/json':'application/octet-stream'}}:{status:404,body:{error:'not found'}};
    }
    if(host==='attest.agenc.ag'){
      if(path==='/v1/info')return {body:{signerConfigured:true,moderator:this.chain.moderator.address}};
      if(method==='POST'&&path==='/v1/moderation/tasks')return this.#attest('task',JSON.parse(req.body));
      if(method==='POST'&&path==='/v1/moderation/listings')return this.#attest('listing',JSON.parse(req.body));
    }
    if(host==='agenc.ag'){
      if(method==='POST'&&path==='/api/jobspecs')return this.#jobspecs(req);
      if(method==='POST'&&path==='/api/artifacts')return this.#artifact(req);
      if(method==='POST'&&path.startsWith('/api/task-reviews/'))return this.#review(path.split('/')[3],req);
      if(path==='/api/listings'){
        const all=(await this.#listings({hireable:q.get('hireable')==='1',provider:q.get('providerAgent')})).map(r=>r.item);
        const page=Number(q.get('page')??1),size=Number(q.get('pageSize')??50);
        return {body:{items:all.slice((page-1)*size,page*size),total:all.length,page,generation:'g'+this.chain.slot()}};
      }
      if(path==='/api/tasks')return q.get('provider')?{body:{items:[],total:0,page:Number(q.get('page')??1),generation:'g'}}:this.#site(q);
      let m=/^\/api\/explorer\/listings\/([^/]+)$/.exec(path);
      if(m){
        const row=(await this.#listings({})).find(r=>r.item.pda===decodeURIComponent(m[1]));
        return row?{body:{listing:{pda:row.item.pda,metadataValid:true,accountData:row.data.toString('base64'),decoded:{...row.item,provider:row.item.providerAgent,price:row.item.priceLamports}}}}:{status:404,body:{}};
      }
      m=/^\/listings\/([^/]+)\/agent-card\.json$/.exec(path);
      if(m){
        const row=(await this.#listings({})).find(r=>r.item.pda===decodeURIComponent(m[1]));
        return row?{body:{id:row.item.pda,providerAgent:row.item.providerAgent,hireability:{hireable:row.ok}}}:{status:404,body:{}};
      }
    }
    if(host==='marketplace.agenc.tech'){
      if(path==='/api/price/sol-usd')return {body:{solUsd:this.chain.usdPerSol,stale:false}};
      if(path==='/api/tasks'){
        const all=this.#tasks(q.get('status')?.split(',')),offset=Number(q.get('offset')??0),limit=Number(q.get('limit')??50);
        return {body:{tasks:all.slice(offset,offset+limit),total:all.length}};
      }
      const m=/^\/api\/artifacts\/([0-9a-f]{64})$/.exec(path);
      if(m){const file=this.files.get('/artifacts/'+m[1]);return file?{body:file,headers:{'content-type':'application/octet-stream'}}:{status:404,body:{error:'not found'}};}
    }
    return {status:404,body:{error:'bench: no such address '+method+' '+host+path}};
  }
}
void USDC;
