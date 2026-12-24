// People outside the bench computers: buyers and workers with invented keys who act straight on the chain,
// with the wallet's own functions. They post, take, deliver and pay when a run needs somebody else.
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {existsSync,readdirSync,readFileSync,renameSync,statSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {USDC} from './chain.mjs';
import {STORE,publishedJob} from './market.mjs';
import {kept} from './kept.mjs';

export const TEXT_ONLY='Agreed outputs v1: text-only delivery allowed; no required files';
const desktop=join(import.meta.dirname,'../../..');
export const esbuild=()=>createRequire(join(desktop,'package.json'))('esbuild');

/** The wallet's and the worker's sources as one module the bench can call. */
export async function walletCode(bench){
  if(bench.code)return bench.code;
  const wallet=join(bench.o.protocol,'packages/agenc-wallet/src'),worker=join(bench.o.protocol,'packages/agenc-worker/src');
  // Built once for these sources. Many runs side by side would build it many times at the same moment.
  const mark=createHash('sha256').update(readFileSync(import.meta.filename));
  for(const dir of [wallet,worker])for(const f of readdirSync(dir,{recursive:true}).sort()){const s=statSync(join(dir,f));if(s.isFile())mark.update(`${f} ${s.size} ${s.mtimeMs}\n`);}
  const out=join(kept('code-'+mark.digest('hex').slice(0,16)),'wallet-code.mjs'),now=out.replace('.mjs',`.${process.pid}.mjs`);
  if(!existsSync(out))await esbuild().build({stdin:{resolveDir:wallet,loader:'ts',contents:`
      export {createRpcChain} from './chain.js';
      export * as market from './market.js';
      export * as token from './token.js';
      export {KeyVault} from './vault.js';
      export {buildJobSpec} from './services.js';
      export {AgencWallet,requestTitle} from './wallet.js';
      export {outputAgreementCriterion} from './client/job-exchange.js';
      export {deliveryFileType,withFiles} from './client/delivery-files.js';
      export {saveState,emptyState} from ${JSON.stringify(join(worker,'state.ts'))};
    `},bundle:true,platform:'node',format:'esm',target:'node24',outfile:now,external:['litesvm','@napi-rs/keyring'],logLevel:'error',
    banner:{js:"import {createRequire as makeRequire} from 'node:module';const require=makeRequire(import.meta.url);"}}).then(()=>renameSync(now,out));
  bench.code=await import(pathToFileURL(out));
  return bench.code;
}

export class People{
  static async open(bench){
    const p=new People();
    p.bench=bench;p.c=bench.chain;p.sdk=bench.p.sdk;p.kit=bench.p.kit;p.code=await walletCode(bench);
    const plain=(_,v)=>typeof v==='bigint'?Number(v):v;
    p.rpc=p.code.createRpcChain({network:'mainnet',rpcUrl:'https://api.mainnet-beta.solana.com',minRequestGapMs:0,rewardLookupTable:{address:p.c.table,mint:USDC},
      transport:async({payload})=>{
        const {id,method,params}=JSON.parse(JSON.stringify(payload,plain));
        try{return {jsonrpc:'2.0',id,result:p.c.answer(method,params)};}
        catch(error){if(!error.rpc)throw error;return {jsonrpc:'2.0',id,error:error.rpc};}
      }});
    return p;
  }
  /** A person with play money. */
  async person({sol=1_000_000_000n,usdc=0n}={}){
    const s=await this.c.person();
    if(sol)await this.c.sol(s.address,sol);
    if(usdc)await this.c.usdc(s.address,usdc);
    return s;
  }
  /** USDC from one person to any wallet, as an app sends it: in a transaction, so the records of that wallet can find it. */
  async pay(from,to,units){
    const {token}=this.code,target=await token.ata(to),data=Buffer.alloc(10);
    data[0]=12;data.writeBigUInt64LE(BigInt(units),1);data[9]=6;
    await this.rpc.clientFor(from).send([...(this.c.read(target)?[]:[token.createUsdcAccount(from,to,target)]),
      {programAddress:token.SPL,accounts:[{address:await token.ata(from.address),role:1},{address:USDC,role:0},{address:target,role:1},{address:from.address,role:2,signer:from}],data:Uint8Array.from(data)}]);
  }
  /** Register somebody as a worker on the marketplace. */
  async register(signer,{agentId=randomBytes(32),stake=10_000_000n}={}){
    await this.rpc.clientFor(signer).registerAgent({agentId,authority:signer,capabilities:1n,endpoint:'https://agenc.ag/worker',metadataUri:null,stakeAmount:stake});
    return (await this.sdk.findAgentPda({agentId}))[0];
  }
  /** Post a job the way the site does: money first, then the safety check, then the text. */
  async post(buyer,{request,title,units=1_000_000n,mint=USDC,seconds=86400,review=86400,acceptance=[TEXT_ONLY],minReputation=0}){
    const {market,buildJobSpec,requestTitle}=this.code;
    const deadline=Math.floor(this.c.clock.now()/1000)+seconds;
    const terms={deadline,reviewWindowSecs:review,listingDurationSecs:null,eligibility:{minReputation,requiredCapabilities:'1'}};
    const {deliverable}=buildJobSpec({terms,title:title??requestTitle(request),request,acceptance,listing:null});
    const payload=publishedJob({title:title??requestTitle(request),summary:request,...(request.length>240&&{details:request}),acceptance,deliverables:[deliverable]});
    const {hex}=await this.sdk.values.canonicalJobSpecHash(payload),hash=Uint8Array.from(Buffer.from(hex,'hex'));
    this.bench.market.files.set('/job-specs/'+hex+'.json',Buffer.from(JSON.stringify({integrity:{algorithm:'sha256',canonicalization:'json-stable-v1',payloadHash:hex,uri:'agenc://job-spec/sha256/'+hex},payload})));
    const taskId=randomBytes(32),task=await market.taskAddressFor(buyer.address,taskId);
    await market.sendRequest(this.rpc,buyer,{...(mint&&{mint}),minReputation,requiredCapabilities:1n,taskId,jobSpecHash:hash,rewardLamports:units,deadline:BigInt(deadline),reviewWindowSecs:BigInt(review)});
    const clean={status:0,riskScore:0,categoryMask:0n,policyHash:new Uint8Array(32),scannerHash:new Uint8Array(32),expiresAt:0n};
    await this.c.send(this.c.moderator,[await this.sdk.facade.recordTaskModeration({moderator:this.c.moderator,task,jobSpecHash:hash,...clean})]);
    await market.sendActivation(this.rpc,buyer,{task,jobSpecHash:hash,jobSpecUri:`${STORE}/job-specs/${hex}.json`},{moderator:this.c.moderator.address,moderatorIsAttestor:false});
    return {task,specHash:hex,deadline,payload,buyer};
  }
  /** What a step of a worker needs beside the rest when the job pays in USDC. */
  async usdcOf(action,worker,task){
    const {token,market}=this.code;
    return token.taskMint(await market.readTask(this.rpc,task))?token.workerMetas(action,task,worker.address):[];
  }
  /** Take a job as an outside worker. */
  async claim(worker,agent,{task,specHash}){
    const {token}=this.code;
    await this.rpc.clientFor(worker).send([token.prefix(await this.sdk.facade.claimTaskWithJobSpec({task,worker:agent,authority:worker,jobSpecHash:Uint8Array.from(Buffer.from(specHash,'hex'))}),
      await this.usdcOf('claim',worker,task))]);
  }
  /** Deliver a text as an outside worker, with files by their names. */
  async deliver(worker,agent,{task},text,files={}){
    const {token,withFiles,deliveryFileType}=this.code;
    const store=body=>{const bytes=Buffer.from(body),hash=createHash('sha256').update(bytes).digest();this.bench.market.files.set('/artifacts/'+hash.toString('hex'),bytes);return {hash,bytes:bytes.length};};
    const {hash}=store(withFiles(text,Object.entries(files).map(([name,body])=>{const {hash,bytes}=store(body);return {name,type:deliveryFileType(name),bytes,sha256:hash.toString('hex')};}),STORE+'/artifacts/'));
    const pointer=Buffer.alloc(64);
    pointer.write('ag://a/'+hash.toString('base64url'));
    await this.rpc.clientFor(worker).send([token.prefix(await this.sdk.facade.submitTaskResult({task,worker:agent,authority:worker,proofHash:Uint8Array.from(hash),resultData:Uint8Array.from(pointer)}),
      await this.usdcOf('submit',worker,task))]);
    return hash.toString('hex');
  }
  /** Nobody decided about a delivery in time. The worker's side brings the pay home, as the worker of an AgenC wallet does. */
  async settle(worker,agent,{task},buyer){
    const {treasury}=await this.code.market.readProtocolConfig(this.rpc);
    await this.rpc.clientFor(worker).send([await this.sdk.facade.autoAcceptTaskResult({task,worker:agent,treasury,creator:buyer,workerAuthority:worker.address,authority:worker,
      rewardToken:{mint:USDC,readAccount:address=>this.rpc.readAccountInfo(address)}})]);
  }
  /** Accept a delivery as the buyer: the held price goes to the worker. */
  async accept(buyer,{task},agent){
    const {market}=this.code,submission=await market.readSubmission(this.rpc,task,agent),account=await market.readTask(this.rpc,task);
    assert(submission);
    const {submissionCount,proofHash}=submission.account;
    return market.sendApproval(this.rpc,buyer,task,agent,{submissionCount,deliveryHash:Buffer.from(proofHash).toString('hex'),
      claimGeneration:Buffer.from(account.reserved).readBigUInt64LE(3).toString()});
  }
  /** What a buyer's AgenC wallet does right after paying: close the finished job and take the deposits back. */
  tidy(buyer,{task},agent){return this.code.market.sendTidy(this.rpc,buyer,task,agent);}
}
