// One local chain for all bench computers: the compiled marketplace program in LiteSVM behind a Solana
// JSON-RPC. It has slots, a finality that can be held back, blockhashes that expire and a full history.
// Every account of a person here is invented. The mint, the program and the table carry mainnet's
// addresses because the clients insist on them.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {gunzipSync} from 'node:zlib';

export const USDC='EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const SPL='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',ATA='ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
const SYSTEM='11111111111111111111111111111111',MEMO='MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
const TABLES='AddressLookupTab1e1111111111111111111111111',CLOCK='SysvarC1ock11111111111111111111111111111111';
const PYTH={account:'7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE',owner:'rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ',
  feed:'ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d'};
export const GENESIS='5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const LIFETIME=150,FIRST=484_400_000;
// What mainnet asks per byte in December 2026. Read on 2026-12-21 at slot 484326149: 932150 lamports for the
// 234 bytes of a safety check's record, 852325 for the 203 bytes of a claim. LiteSVM still starts with 6960.
const RENT_PER_BYTE=2575n;
// LiteSVM gives these as numbers, a node as words.
const TX_ERRORS=('AccountInUse AccountLoadedTwice AccountNotFound ProgramAccountNotFound InsufficientFundsForFee InvalidAccountForFee '+
  'AlreadyProcessed BlockhashNotFound CallChainTooDeep MissingSignatureForFee InvalidAccountIndex SignatureFailure '+
  'InvalidProgramForExecution SanitizeFailure ClusterMaintenance AccountBorrowOutstanding WouldExceedMaxBlockCostLimit '+
  'UnsupportedVersion InvalidWritableAccount WouldExceedMaxAccountCostLimit WouldExceedAccountDataBlockLimit '+
  'TooManyAccountLocks AddressLookupTableNotFound InvalidAddressLookupTableOwner InvalidAddressLookupTableData '+
  'InvalidAddressLookupTableIndex InvalidRentPayingAccount WouldExceedMaxVoteCostLimit WouldExceedAccountDataTotalLimit '+
  'MaxLoadedAccountsDataSizeExceeded ResanitizationNeeded InvalidLoadedAccountsDataSizeLimit UnbalancedTransaction '+
  'ProgramCacheHitMaxLimit CommitCancelled').split(' ');
const IX_ERRORS=('GenericError InvalidArgument InvalidInstructionData InvalidAccountData AccountDataTooSmall InsufficientFunds '+
  'IncorrectProgramId MissingRequiredSignature AccountAlreadyInitialized UninitializedAccount UnbalancedInstruction '+
  'ModifiedProgramId ExternalAccountLamportSpend ExternalAccountDataModified ReadonlyLamportChange ReadonlyDataModified '+
  'DuplicateAccountIndex ExecutableModified RentEpochModified NotEnoughAccountKeys AccountDataSizeChanged '+
  'AccountNotExecutable AccountBorrowFailed AccountBorrowOutstanding DuplicateAccountOutOfSync InvalidError '+
  'ExecutableDataModified ExecutableLamportChange ExecutableAccountNotRentExempt UnsupportedProgramId CallDepth '+
  'MissingAccount ReentrancyNotAllowed MaxSeedLengthExceeded InvalidSeeds InvalidRealloc ComputationalBudgetExceeded '+
  'PrivilegeEscalation ProgramEnvironmentSetupFailure ProgramFailedToComplete ProgramFailedToCompile Immutable '+
  'IncorrectAuthority AccountNotRentExempt InvalidAccountOwner ArithmeticOverflow UnsupportedSysvar IllegalOwner '+
  'MaxAccountsDataAllocationsExceeded MaxAccountsExceeded MaxInstructionTraceLengthExceeded '+
  'BuiltinProgramsMustConsumeComputeUnits BorshIoError').split(' ');

/** The parts of an agenc-protocol checkout the bench works with. */
export function protocolParts(dir){
  const need=createRequire(join(dir,'packages/agenc-wallet/package.json'));
  return {dir,kit:need('@solana/kit'),sdk:need('@tetsuo-ai/marketplace-sdk'),testing:need('@tetsuo-ai/marketplace-sdk/testing'),
    vm:need('litesvm'),tables:need('@solana-program/address-lookup-table')};
}
const fail=(code,message,data)=>Object.assign(Error(message),{rpc:{code,message,...(data&&{data})}});

export class Chain{
  static async start({protocol,program,clock,slotMs=200,finalitySlots=12,usdPerSol=120}){
    const c=new Chain();
    Object.assign(c,{p:protocol,clock,slotMs,finalitySlots,usdPerSol,born:clock.now()});
    const {kit,sdk,testing,vm}=protocol;
    c.svm=new vm.LiteSVM().withBlockhashCheck(false).withTransactionHistory(0n);
    c.svm.setRent(new vm.Rent(RENT_PER_BYTE,1,50));
    if(c.svm.minimumBalanceForRentExemption(234n)!==932_150n)throw Error('The bench chain has a different rent than mainnet.');
    c.program=sdk.AGENC_COORDINATION_PROGRAM_ADDRESS;
    c.svm.addProgramFromFile(c.program,program);
    const lighthouse=JSON.parse(readFileSync(join(protocol.dir,'packages/agenc-wallet/testing-assets/lighthouse.so.json'),'utf8'));
    c.svm.addProgram(sdk.lighthouse.LIGHTHOUSE,gunzipSync(Buffer.from(lighthouse.gzipBase64,'base64')));
    c.admin=await c.person();c.moderator=await c.person();
    for(const s of [c.admin,c.moderator])c.put(s.address,Buffer.alloc(0),SYSTEM,100_000_000_000n);
    const config=await testing.seedProtocolConfig(c.svm,c.admin.address);
    c.known.add(config);
    const now=c.#raw(config);
    const bytes=Buffer.from(sdk.getProtocolConfigEncoder().encode({...sdk.getProtocolConfigDecoder().decode(now.data),
      protocolFeeBps:500,minAgentStake:10_000_000n}));
    bytes.writeUInt16LE(sdk.SURFACE_REVISION_CURRENT,sdk.SURFACE_REVISION_OFFSET);
    c.put(config,bytes,c.program);
    c.known.add(await testing.seedModerationConfig(c.svm,c.admin.address,c.moderator.address,true));
    const mint=Buffer.alloc(82);
    mint.writeBigUInt64LE(10n**15n,36);mint.set([6,1],44);
    c.put(USDC,mint,SPL);
    const [entry,bump]=await sdk.facade.findRewardMintPda(USDC);
    c.put(entry,sdk.getRewardMintEncoder().encode({mint:USDC,bump,decimals:6,enabled:true,minReward:1_000_000n,minDeposit:300_000n,minBond:600_000n}),c.program);
    c.treasury=c.admin.address;
    await c.usdc(c.treasury,0n);
    c.table=JSON.parse(readFileSync(new URL('../../../packaging/market-usdc.json',import.meta.url),'utf8')).address;
    c.put(c.table,protocol.tables.getAddressLookupTableEncoder().encode({addresses:[config,SYSTEM,SPL,USDC,c.treasury,await c.ata(c.treasury)],
      authority:null,deactivationSlot:0xffff_ffff_ffff_ffffn,lastExtendedSlot:0n,lastExtendedSlotStartIndex:0}),TABLES);
    void kit;
    c.sync();
    return c;
  }
  known=new Set();
  versions=new Map();
  byKey=new Map();
  landed=new Map();
  order=[];
  hashes=new Map();
  waiting=[];
  held=null;
  /** Told of every transaction that lands: {signature,slot,keys,logs,err}. */
  onLand=[];

  // ---- time

  slot(){return this.fixed??FIRST+Math.floor((this.clock.now()-this.born)/this.slotMs);}
  timeAt(slot){return Math.floor((this.born+(slot-FIRST)*this.slotMs)/1000);}
  finalized(){const s=this.slot()-this.finalitySlots;return this.held===null?s:Math.min(s,this.held);}
  /** Nothing after this moment becomes final until it is let go. */
  holdFinality(on){this.held=on?this.finalized():null;}
  at(commitment){return commitment==='finalized'?this.finalized():this.slot();}
  sync(){
    const clock=this.svm.getClock(),slot=BigInt(this.slot());
    if(clock.slot!==slot)this.svm.warpToSlot(slot);
    const c=this.svm.getClock();
    c.unixTimestamp=BigInt(Math.floor(this.clock.now()/1000));
    this.svm.setClock(c);
    this.known.add(CLOCK);
    this.#price();
  }
  #price(){
    const sec=Math.floor(this.clock.now()/1000);
    if(this.priced&&sec-this.priced<30)return;
    this.priced=sec;
    const b=Buffer.alloc(134);
    b.set(Buffer.from('22f123639d7ef4cd','hex'));b[40]=1;b.set(Buffer.from(PYTH.feed,'hex'),41);
    b.writeBigInt64LE(BigInt(Math.round(this.usdPerSol*1e8)),73);b.writeBigUInt64LE(1000n,81);b.writeInt32LE(-8,89);b.writeBigInt64LE(BigInt(sec),93);
    this.put(PYTH.account,b,PYTH.owner);
  }
  hashAt(slot){return this.p.kit.getBase58Decoder().decode(createHash('sha256').update('bench block '+this.born+' '+slot).digest());}
  #latest(commitment){
    const slot=this.at(commitment),hash=this.hashAt(slot);
    this.hashes.set(hash,slot);
    return {hash,slot};
  }
  #alive(hash,commitment){const s=this.hashes.get(hash);return s!==undefined&&this.at(commitment)-s<=LIFETIME;}

  // ---- people and money

  async person(){const s=await this.p.kit.generateKeyPairSigner(true);this.known.add(s.address);return s;}
  async ata(owner){
    const {kit}=this.p,key=a=>kit.getAddressEncoder().encode(a);
    return (await kit.getProgramDerivedAddress({programAddress:ATA,seeds:[key(owner),key(SPL),key(USDC)]}))[0];
  }
  put(address,data,owner,lamports){
    const space=BigInt(data.length);
    this.svm.setAccount({address,data:Uint8Array.from(data),programAddress:owner,executable:false,space,
      lamports:lamports??this.svm.minimumBalanceForRentExemption(space)});
    this.known.add(address);this.#version(address);
  }
  /** Give an address play money. As a transfer from outside it shows in the history. */
  async sol(address,lamports){
    if(!this.giver){this.giver=await this.person();this.put(this.giver.address,Buffer.alloc(0),SYSTEM,10n**15n);}
    const {giver}=this;
    const data=Buffer.alloc(12);data.writeUInt32LE(2);data.writeBigUInt64LE(BigInt(lamports),4);
    return this.send(giver,[{programAddress:SYSTEM,accounts:[{address:giver.address,role:3,signer:giver},{address,role:1}],data}]);
  }
  async usdc(owner,units){
    const {kit}=this.p,account=await this.ata(owner),a=Buffer.alloc(165);
    a.set(kit.getAddressEncoder().encode(USDC));a.set(kit.getAddressEncoder().encode(owner),32);
    a.writeBigUInt64LE(BigInt(units),64);a[108]=1;
    this.put(account,a,SPL);
    return account;
  }
  async usdcOf(owner){const a=this.#raw(await this.ata(owner));return a&&a.owner===SPL?a.data.readBigUInt64LE(64):0n;}
  solOf(address){return BigInt(this.svm.getBalance(address)??0n);}
  /** Sign with an invented person and land at once. */
  async send(signer,instructions){
    const {kit}=this.p;
    const {hash,slot}=this.#latest('confirmed');
    const message=kit.pipe(kit.createTransactionMessage({version:0}),m=>kit.setTransactionMessageFeePayerSigner(signer,m),
      m=>kit.setTransactionMessageLifetimeUsingBlockhash({blockhash:hash,lastValidBlockHeight:BigInt(slot+LIFETIME)},m),
      m=>kit.appendTransactionMessageInstructions(instructions,m));
    const tx=await kit.signTransactionMessageWithSigners(message);
    const row=this.land(tx,Buffer.from(kit.getTransactionEncoder().encode(tx)));
    assert(row.err===null,'A bench transaction failed: '+JSON.stringify(row.err)+'\n'+row.logs.join('\n'));
    return row;
  }
  /** A marketplace client for an invented person, straight on this chain. */
  client(signer){
    const base=this.p.testing.createLiteSvmTransport(this.svm);
    const transport={...base,getLatestBlockhash:async()=>{const {hash,slot}=this.#latest('confirmed');return {blockhash:hash,lastValidBlockHeight:BigInt(slot+LIFETIME)};},
      sendAndConfirm:async(tx,before)=>{
        before?.();
        const row=this.land(tx,Buffer.from(this.p.kit.getTransactionEncoder().encode(tx)));
        if(row.err!==null)throw Object.assign(Error('Transaction failed: '+JSON.stringify(row.err)+'\n'+row.logs.join('\n')),{logs:row.logs});
        return {signature:row.signature,logs:row.logs};
      }};
    return this.p.sdk.createMarketplaceClient({transport,signer});
  }

  // ---- accounts

  #raw(address){
    const a=this.svm.getAccount(address);
    return a.exists?{owner:a.programAddress,data:Buffer.from(a.data),lamports:BigInt(a.lamports),executable:a.executable}:null;
  }
  #version(address,slot=this.p&&this.clock?this.slot():0){
    const list=this.versions.get(address)??this.versions.set(address,[]).get(address);
    list.push({slot,account:this.#raw(address)});
  }
  read(address,commitment='confirmed'){
    if(address===CLOCK){
      const slot=this.at(commitment),data=Buffer.alloc(40);
      data.writeBigUInt64LE(BigInt(slot),0);data.writeBigUInt64LE(BigInt(Math.floor(slot/432000)),16);data.writeBigInt64LE(BigInt(this.timeAt(slot)),32);
      return {owner:'Sysvar1111111111111111111111111111111111111',data,lamports:1_169_280n,executable:false};
    }
    if(address===PYTH.account)this.sync();
    if(commitment!=='finalized')return this.#raw(address);
    const list=this.versions.get(address);
    if(!list)return this.#raw(address);
    const limit=this.finalized();
    return (list.findLast(v=>v.slot<=limit)??list[0]).account;
  }
  #show(a,slice){
    if(!a)return null;
    const data=slice?a.data.subarray(slice.offset,slice.offset+slice.length):a.data;
    return {data:[data.toString('base64'),'base64'],executable:a.executable,lamports:Number(a.lamports),owner:a.owner,rentEpoch:0,space:a.data.length};
  }
  #token(address){
    const a=this.#raw(address);
    if(a?.owner!==SPL||a.data.length!==165||!a.data[108])return null;
    const d=this.p.kit.getAddressDecoder();
    return {mint:d.decode(a.data.subarray(0,32)),owner:d.decode(a.data.subarray(32,64)),amount:a.data.readBigUInt64LE(64)};
  }

  // ---- transactions

  #open(tx){
    const {kit}=this.p,m=kit.getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
    const statics=m.staticAccounts,h=m.header,writable=[],signer=[],source=[];
    statics.forEach((_,i)=>{
      signer.push(i<h.numSignerAccounts);source.push('transaction');
      writable.push(i<h.numSignerAccounts?i<h.numSignerAccounts-h.numReadonlySignerAccounts:i<statics.length-h.numReadonlyNonSignerAccounts);
    });
    const keys=[...statics];
    const looked={w:[],r:[]};
    for(const l of m.addressTableLookups??[]){
      const a=this.#raw(l.lookupTableAddress);
      if(!a)throw fail(-32002,'Transaction simulation failed: Transaction loads an address table account that doesn\'t exist',{err:'AddressLookupTableNotFound',logs:[]});
      const list=this.p.tables.getAddressLookupTableDecoder().decode(a.data).addresses;
      for(const i of l.writableIndexes??l.writableIndices??[])looked.w.push(list[i]);
      for(const i of l.readonlyIndexes??l.readonlyIndices??[])looked.r.push(list[i]);
    }
    for(const [side,w] of [['w',true],['r',false]])for(const k of looked[side]){keys.push(k);writable.push(w);signer.push(false);source.push('lookupTable');}
    return {m,keys,writable,signer,source};
  }
  #error(e){
    if(typeof e==='number')return TX_ERRORS[e]??'Unknown'+e;
    if('accountIndex' in e)return {InsufficientFundsForRent:{account_index:e.accountIndex}};
    if(typeof e.err==='function'){const k=e.err();return {InstructionError:[e.index,typeof k==='number'?IX_ERRORS[k]??'Unknown'+k:'code' in k?{Custom:k.code}:{BorshIoError:k.msg}]};}
    return {DuplicateInstruction:e.index};
  }
  /** Execute a transaction and write it into the history. */
  land(tx,wire){
    const {kit}=this.p;
    this.sync();
    const signature=kit.getSignatureFromTransaction(tx);
    const slot=this.slot(),o=this.#open(tx),{keys}=o;
    for(const k of keys)if(!this.versions.has(k)&&k!==CLOCK)this.#version(k,0);
    const lamports=()=>keys.map(k=>Number(this.svm.getBalance(k)??0n)),tokens=()=>keys.map(k=>this.#token(k));
    const pre=lamports(),preTokens=tokens();
    const r=this.svm.sendTransaction(tx);
    const bad=typeof r.err==='function',meta=bad?r.meta():r;
    const post=lamports(),postTokens=tokens();
    const row={signature,slot,time:Math.floor(this.clock.now()/1000),err:bad?this.#error(r.err()):null,logs:meta.logs(),inner:meta.innerInstructions(),
      units:Number(meta.computeUnitsConsumed()),pre,post,preTokens,postTokens,fee:pre.reduce((n,v,i)=>n+v-post[i],0),keys,open:o,wire,bytes:wire.length,at:Date.now()};
    keys.forEach((k,i)=>{this.known.add(k);if(o.writable[i])this.#version(k,slot);});
    this.landed.set(signature,row);this.order.push(row);
    for(const k of new Set(keys)){const list=this.byKey.get(k)??this.byKey.set(k,[]).get(k);list.unshift(row);}
    for(const f of this.onLand)f(row);
    return row;
  }
  #simulate(tx,{replace}={}){
    const {kit}=this.p;
    this.sync();
    let use=tx;
    if(replace){
      const m=kit.getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
      use={...tx,messageBytes:kit.getCompiledTransactionMessageEncoder().encode({...m,lifetimeToken:this.#latest('confirmed').hash})};
    }
    const {keys}=this.#open(use);
    this.svm.withSigverify(false);
    try{
      const r=this.svm.simulateTransaction(use),bad=typeof r.err==='function',meta=r.meta();
      const pre=keys.map(k=>Number(this.svm.getBalance(k)??0n));
      const after=new Map(bad?[]:r.postAccounts().map(a=>[a.address,a]));
      const post=keys.map((k,i)=>after.has(k)?Number(after.get(k).lamports):pre[i]);
      return {err:bad?this.#error(r.err()):null,logs:meta.logs(),unitsConsumed:Number(meta.computeUnitsConsumed()),pre,post,keys,after,
        fee:pre.reduce((n,v,i)=>n+v-post[i],0)};
    }finally{this.svm.withSigverify(true);}
  }

  // ---- how a node writes a transaction down

  #instruction(ix,keys,height){
    const {kit}=this.p;
    const programId=keys[ix.program],accounts=ix.accounts.map(i=>keys[i]),d=Buffer.from(ix.data);
    const parsed=(program,type,info)=>({program,programId,parsed:{type,info},stackHeight:height});
    if(programId===MEMO)return {program:'spl-memo',programId,parsed:d.toString('utf8'),stackHeight:height};
    if(programId===SYSTEM&&d.length>=4){
      const kind=d.readUInt32LE();
      if(kind===2)return parsed('system','transfer',{source:accounts[0],destination:accounts[1],lamports:Number(d.readBigUInt64LE(4))});
      if(kind===0)return parsed('system','createAccount',{source:accounts[0],newAccount:accounts[1],lamports:Number(d.readBigUInt64LE(4)),space:Number(d.readBigUInt64LE(12)),owner:kit.getAddressDecoder().decode(d.subarray(20,52))});
      if(kind===8)return parsed('system','allocate',{account:accounts[0],space:Number(d.readBigUInt64LE(4))});
      if(kind===1)return parsed('system','assign',{account:accounts[0],owner:kit.getAddressDecoder().decode(d.subarray(4,36))});
    }
    if(programId===SPL&&d.length){
      if(d[0]===3)return parsed('spl-token','transfer',{source:accounts[0],destination:accounts[1],authority:accounts[2],amount:String(d.readBigUInt64LE(1))});
      if(d[0]===12)return parsed('spl-token','transferChecked',{source:accounts[0],mint:accounts[1],destination:accounts[2],authority:accounts[3],
        tokenAmount:this.#amount(d.readBigUInt64LE(1))});
      if(d[0]===18||d[0]===16)return parsed('spl-token',d[0]===18?'initializeAccount3':'initializeAccount2',{account:accounts[0],mint:accounts[1],owner:kit.getAddressDecoder().decode(d.subarray(1,33))});
      if(d[0]===9)return parsed('spl-token','closeAccount',{account:accounts[0],destination:accounts[1],owner:accounts[2]});
      if(d[0]===22)return parsed('spl-token','initializeImmutableOwner',{account:accounts[0]});
      if(d[0]===21)return parsed('spl-token','getAccountDataSize',{mint:accounts[0],extensionTypes:['immutableOwner']});
    }
    if(programId===ATA&&d.length<=1)return parsed('spl-associated-token-account',d[0]===1?'createIdempotent':'create',
      {source:accounts[0],account:accounts[1],wallet:accounts[2],mint:accounts[3],systemProgram:accounts[4],tokenProgram:accounts[5]});
    return {programId,accounts,data:kit.getBase58Decoder().decode(d),stackHeight:height};
  }
  #amount(n){const s=String(n).padStart(7,'0');const text=(s.slice(0,-6)+'.'+s.slice(-6)).replace(/\.?0+$/,'')||'0';return {amount:String(n),decimals:6,uiAmount:Number(text),uiAmountString:text};}
  #transaction(row,encoding){
    const {kit}=this.p,{m,writable,signer,source}=row.open,{keys}=row,parsed=encoding==='jsonParsed';
    const balances=list=>list.flatMap((t,accountIndex)=>t?[{accountIndex,mint:t.mint,owner:t.owner,programId:SPL,uiTokenAmount:this.#amount(t.amount)}]:[]);
    // `jsonParsed` names programs and accounts, `json` counts them.
    const show=(ix,height)=>parsed?this.#instruction(ix,keys,height):{programIdIndex:ix.program,accounts:ix.accounts,data:kit.getBase58Decoder().decode(ix.data),stackHeight:height};
    const top=m.instructions.map(ix=>({program:ix.programAddressIndex,accounts:[...(ix.accountIndices??[])],data:ix.data??new Uint8Array()}));
    const looked=w=>keys.filter((_,i)=>source[i]==='lookupTable'&&writable[i]===w);
    return {slot:row.slot,blockTime:row.time,version:0,
      transaction:{signatures:[row.signature],message:{recentBlockhash:m.lifetimeToken,
        ...(parsed?{accountKeys:keys.map((pubkey,i)=>({pubkey,signer:signer[i],writable:writable[i],source:source[i]}))}
          :{accountKeys:[...m.staticAccounts],header:{numRequiredSignatures:m.header.numSignerAccounts,numReadonlySignedAccounts:m.header.numReadonlySignerAccounts,
            numReadonlyUnsignedAccounts:m.header.numReadonlyNonSignerAccounts}}),
        instructions:top.map(ix=>show(ix,1)),
        addressTableLookups:(m.addressTableLookups??[]).map(l=>({accountKey:l.lookupTableAddress,writableIndexes:[...(l.writableIndexes??l.writableIndices??[])],readonlyIndexes:[...(l.readonlyIndexes??l.readonlyIndices??[])]}))}},
      meta:{err:row.err,status:row.err===null?{Ok:null}:{Err:row.err},fee:row.fee,preBalances:row.pre,postBalances:row.post,
        preTokenBalances:balances(row.preTokens),postTokenBalances:balances(row.postTokens),logMessages:row.logs,rewards:[],computeUnitsConsumed:row.units,
        ...(!parsed&&{loadedAddresses:{writable:looked(true),readonly:looked(false)}}),
        innerInstructions:row.inner.flatMap((list,index)=>list.length?[{index,instructions:list.map(x=>{
          const c=x.instruction();
          return show({program:c.programIdIndex(),accounts:[...c.accounts()],data:c.data()},x.stackHeight());
        })}]:[])}};
  }
  status(row){return row.slot<=this.finalized()?'finalized':'confirmed';}

  // ---- the RPC

  /** Answer one request the way a node does: from one slot. Throws {rpc} for a node's error. */
  answer(method,params=[]){
    this.fixed=undefined;this.fixed=this.slot();
    try{return this.#answer(method,params);}finally{this.fixed=undefined;}
  }
  #answer(method,params){
    const [a,b]=params,options=(typeof b==='object'&&b)||{},kit=this.p.kit;
    const context=(commitment=options.commitment??a?.commitment)=>({apiVersion:'3.0.0',slot:this.at(commitment)});
    const reach=o=>{const slot=this.at(o.commitment);if(o.minContextSlot!==undefined&&slot<Number(o.minContextSlot))throw fail(-32016,'Minimum context slot has not been reached',{contextSlot:slot});};
    switch(method){
      case 'getHealth':return 'ok';
      case 'getVersion':return {'solana-core':'3.0.0','feature-set':0};
      case 'getGenesisHash':return GENESIS;
      case 'getSlot':reach(a??{});return this.at(a?.commitment);
      case 'getBlockHeight':return this.at(a?.commitment);
      case 'getEpochInfo':{const slot=this.at(a?.commitment);return {absoluteSlot:slot,blockHeight:slot,epoch:Math.floor(slot/432000),slotIndex:slot%432000,slotsInEpoch:432000,transactionCount:slot};}
      case 'getBlockTime':return this.timeAt(Number(a));
      case 'getBlock':{const slot=Number(a);return slot>this.at(options.commitment)?null:{blockHeight:slot,blockTime:this.timeAt(slot),blockhash:this.hashAt(slot),parentSlot:slot-1,previousBlockhash:this.hashAt(slot-1)};}
      case 'getLatestBlockhash':{const {hash,slot}=this.#latest(a?.commitment);return {context:context(a?.commitment),value:{blockhash:hash,lastValidBlockHeight:slot+LIFETIME}};}
      case 'isBlockhashValid':reach(options);return {context:context(),value:this.#alive(a,options.commitment)};
      case 'getMinimumBalanceForRentExemption':return Number(this.svm.minimumBalanceForRentExemption(BigInt(a)));
      case 'getRecentPrioritizationFees':return [];
      case 'getBalance':reach(options);return {context:context(),value:Number(this.read(a,options.commitment)?.lamports??0n)};
      case 'getAccountInfo':reach(options);return {context:context(),value:this.#show(this.read(a,options.commitment),options.dataSlice)};
      case 'getMultipleAccounts':reach(options);if(a.length>100)throw fail(-32602,'Too many inputs provided; max 100');
        return {context:context(),value:a.map(k=>this.#show(this.read(k,options.commitment),options.dataSlice))};
      case 'getTokenAccountBalance':{const t=this.#token(a);if(!t)throw fail(-32602,'Invalid param: could not find account');return {context:context(),value:this.#amount(t.amount)};}
      case 'getProgramAccounts':{
        const want=(options.filters??[]).map(f=>'dataSize' in f?d=>d.length===Number(f.dataSize):(()=>{
          const {bytes,offset,encoding}=f.memcmp,x=Buffer.from(encoding==='base64'?Buffer.from(bytes,'base64'):kit.getBase58Encoder().encode(bytes));
          return d=>d.subarray(Number(offset),Number(offset)+x.length).equals(x);
        })());
        const value=[...this.known].flatMap(pubkey=>{
          const x=this.read(pubkey,options.commitment);
          return x&&x.owner===a&&want.every(f=>f(x.data))?[{pubkey,account:this.#show(x,options.dataSlice)}]:[];
        });
        return options.withContext?{context:context(),value}:value;
      }
      case 'getSignatureStatuses':return {context:context(),value:a.map(sig=>{
        const row=this.landed.get(sig);
        if(!row||(!options.searchTransactionHistory&&this.slot()-row.slot>150&&this.status(row)==='finalized'))return null;
        const final=this.status(row)==='finalized';
        return {slot:row.slot,confirmations:final?null:Math.min(31,this.slot()-row.slot),err:row.err,status:row.err===null?{Ok:null}:{Err:row.err},confirmationStatus:this.status(row)};
      })};
      case 'getSignaturesForAddress':{
        reach(options);
        const limit=this.at(options.commitment);
        let rows=(this.byKey.get(a)??[]).filter(r=>r.slot<=limit);
        if(options.before){const i=rows.findIndex(r=>r.signature===options.before);rows=i<0?[]:rows.slice(i+1);}
        if(options.until){const i=rows.findIndex(r=>r.signature===options.until);if(i>=0)rows=rows.slice(0,i);}
        return rows.slice(0,Number(options.limit??1000)).map(r=>({signature:r.signature,slot:r.slot,err:r.err,memo:null,blockTime:r.time,confirmationStatus:this.status(r)}));
      }
      case 'getTransaction':{
        const row=this.landed.get(a);
        if(!row||row.slot>this.at(options.commitment))return null;
        const encoding=options.encoding??'json';
        assert(encoding==='jsonParsed'||encoding==='json','bench: no transactions as '+encoding);
        return this.#transaction(row,encoding);
      }
      case 'simulateTransaction':{
        const tx=kit.getTransactionDecoder().decode(Buffer.from(a,'base64'));
        if(!options.replaceRecentBlockhash&&!this.#alive(this.#open(tx).m.lifetimeToken,options.commitment))
          return {context:context(),value:{err:'BlockhashNotFound',logs:[],accounts:null,unitsConsumed:0,returnData:null,innerInstructions:null}};
        const s=this.#simulate(tx,{replace:options.replaceRecentBlockhash});
        const accounts=options.accounts?.addresses.map(k=>{
          const x=s.after.get(k);
          return this.#show(x?{owner:x.programAddress,data:Buffer.from(x.data),lamports:BigInt(x.lamports),executable:x.executable}:this.#raw(k));
        })??null;
        return {context:context(),value:{err:s.err,logs:s.logs,unitsConsumed:s.unitsConsumed,accounts,returnData:null,innerInstructions:null,
          ...(s.err===null&&{fee:s.fee,preBalances:s.pre,postBalances:s.post})}};
      }
      case 'sendTransaction':{
        const wire=Buffer.from(a,'base64'),tx=kit.getTransactionDecoder().decode(wire),signature=kit.getSignatureFromTransaction(tx);
        const refuse=(text,err,logs=[],unitsConsumed=0)=>fail(-32002,'Transaction simulation failed: '+text,{accounts:null,err,logs,unitsConsumed,returnData:null,innerInstructions:null});
        if(this.landed.has(signature)){
          if(options.skipPreflight)return signature;
          throw refuse('This transaction has already been processed','AlreadyProcessed');
        }
        const alive=this.#alive(this.#open(tx).m.lifetimeToken,'confirmed');
        if(!alive){if(options.skipPreflight)return signature;throw refuse('Blockhash not found','BlockhashNotFound');}
        if(!options.skipPreflight){
          const s=this.#simulate(tx);
          if(s.err!==null)throw refuse(`Error processing transaction: ${JSON.stringify(s.err)}`,s.err,s.logs,s.unitsConsumed);
        }
        this.land(tx,wire);
        return signature;
      }
      default:throw fail(-32601,'Method not found: '+method);
    }
  }
}
