// The whole bench: the world (chain, market, clock, faults) and any number of computers in it.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,renameSync,rmSync,unlinkSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {Chain,protocolParts} from './chain.mjs';
import {kept} from './kept.mjs';
import {Computer,Terminal,WorldClock} from './computer.mjs';
import {FrontDoor,certificates} from './net.mjs';
import {Market} from './market.mjs';

const RPC=new Map([['api.mainnet-beta.solana.com','/'],['marketplace.agenc.tech','/api/rpc']]);
/** AgenC's server counts the last 60 seconds of a computer, 360 units at most, and each answer says what is left. A call is one unit, these are more. */
const COUNTED='marketplace.agenc.tech',MINUTE=360,UNITS={getProgramAccounts:5,getTokenAccountsByOwner:3,sendTransaction:3,simulateTransaction:3,getMultipleAccounts:2,getSignaturesForAddress:2,getTransaction:2};

/**
 * A rule for one kind of request. `act`:
 *   'lost'   the world does it, the answer never arrives        'hang'  nothing happens, no answer
 *   'drop'   a transaction is taken but never lands             429, 503, ...  refused with this status
 */
class Rule{
  hits=0;done=0;
  constructor(rule){Object.assign(this,{times:1,skip:0,...rule});}
  meets(r){
    if(this.done>=this.times)return false;
    if(this.computer&&this.computer!==r.computer)return false;
    if(this.rpc&&!(this.rpc instanceof RegExp?this.rpc.test(r.rpc??''):this.rpc===r.rpc))return false;
    if(this.path&&!(this.path instanceof RegExp?this.path.test(r.host+r.url):r.url.startsWith(this.path)))return false;
    if(this.when&&!this.when(r))return false;
    if(this.hits++<this.skip)return false;
    this.done++;
    return true;
  }
}

export class Bench{
  computers=new Map();
  log=[];
  rules=[];
  limits=new Map();
  minutes=new Map();
  /** How far the clock was moved on. */
  jumped=0;
  /** Time that was lived through, for whoever waits: a night that went by in a moment does not count. */
  lived(){return this.clock.now()-this.jumped;}
  /** @param {{protocol:string,program:string,node?:string,bwrap?:'plain'|'genuine',root?:string,finalitySlots?:number,slotMs?:number,pace?:number}} o */
  static async open(o){
    const b=new Bench();
    b.o={bwrap:'plain',node:process.execPath,...o};
    // Short on purpose: a socket's path has little room.
    b.root=o.root??mkdtempSync('/tmp/gb-');
    // Also when somebody stops the bench: the computers end first (computer.mjs), then their disks go.
    if(!o.root)process.on('exit',()=>{if(!b.kept)try{rmSync(b.root,{recursive:true,force:true,maxRetries:3,retryDelay:50});}catch{/* A program was still writing. */}});
    mkdirSync(b.root,{recursive:true,mode:0o700});
    b.clock=new WorldClock(o.pace??1);
    b.tools=Bench.build();
    b.tools.node=b.o.node;
    b.certs=certificates(join(b.root,'certs'));
    b.chain=await Chain.start({protocol:protocolParts(o.protocol),program:o.program,clock:b.clock,slotMs:o.slotMs,finalitySlots:o.finalitySlots});
    b.market=new Market({chain:b.chain});
    b.p=b.chain.p;
    return b;
  }
  /** The two small C programs every computer uses, built once for their sources. */
  static build(){
    const sources=['shim.c','enter.c'].map(f=>join(import.meta.dirname,f)),mark=createHash('sha256');
    for(const f of sources)mark.update(readFileSync(f));
    const dir=kept('tools-'+mark.digest('hex').slice(0,16)),out={so:join(dir,'bench.so'),enter:join(dir,'enter')};
    if(!existsSync(out.so)||!existsSync(out.enter)){
      const cc=['/usr/bin/cc','/usr/bin/gcc','/usr/bin/clang'].find(existsSync);
      if(!cc)throw Error('The bench needs a C compiler.');
      const now=f=>`${f}.${process.pid}`;
      execFileSync(cc,['-shared','-fPIC','-O2','-o',now(out.so),sources[0],'-ldl','-lpthread'],{stdio:'inherit'});
      execFileSync(cc,['-O2','-o',now(out.enter),sources[1]],{stdio:'inherit'});
      for(const f of [out.so,out.enter])renameSync(now(f),f);
    }
    return out;
  }
  async computer(name,options={}){
    const door=await new FrontDoor({name,certs:this.certs,answer:r=>this.#answer(r),now:()=>this.clock.now()}).open();
    door.trouble=(error,host,url)=>this.log.push({at:this.clock.now(),computer:name,host,url,trouble:error.stack});
    const c=new Computer({name,root:join(this.root,name),tools:this.tools,clock:this.clock,net:door,bwrap:this.o.bwrap,...options});
    this.computers.set(name,c);
    await c.start();
    this.#windows(c);
    return c;
  }
  // A program on a computer may open a window itself (xfce4-terminal). Its display says who can see it.
  #windows(c){
    const folder=join(c.sys,'windows');
    const look=()=>{
      if(!this.computers.has(c.name))return clearInterval(c.watch);
      if(!c.on||c.asleep||!existsSync(folder))return;
      for(const file of readdirSync(folder).filter(f=>f.endsWith('.json'))){
        const want=JSON.parse(readFileSync(join(folder,file),'utf8')),close=join(folder,file.replace('.json','.closed'));
        unlinkSync(join(folder,file));
        const t=c.terminal(want.argv,{cols:want.cols,rows:want.rows,env:want.env,cwd:want.cwd,display:want.display});
        Object.assign(t,{title:want.title,seen:want.display===c.display,file});
        c.windows.push(t);
        t.ended.then(()=>{if(!want.hold&&existsSync(folder))writeFileSync(close,'');});
      }
      for(const t of c.windows)if(t.open&&existsSync(join(folder,t.file.replace('.json','.stop'))))t.close();
    };
    c.watch=setInterval(look,100);
    c.watch.unref();
  }
  async remove(c){this.computers.delete(c.name);clearInterval(c.watch);await c.delete();await c.net.close();}

  // ---- time

  /**
   * The world moves on by `ms`. A computer that is awake lives through it in steps, so that its timers come one after
   * the other. One that sleeps notices nothing.
   */
  async pass(ms,{step=600_000}={}){
    for(let left=ms;left>0;left-=step){
      const now=Math.min(step,left);
      this.clock.skip(now);
      this.jumped+=now;
      for(const c of this.computers.values())if(c.on&&!c.asleep)c.passed(now);
      if(left>step)await delay(150);
    }
  }
  /** Slow down for what needs this machine's strength, such as a set-up, and speed up for what only waits. */
  setPace(pace){
    if(pace===this.clock.pace)return;
    const go=[...this.computers.values()].map(c=>c.paced(()=>{}));
    this.clock.setPace(pace);
    for(const f of go)f();
  }
  /** Wait until the chain has made `n` more blocks. */
  async slots(n){const to=this.chain.slot()+n;while(this.chain.slot()<to)await delay(20);}
  /**
   * One computer sleeps for `ms`, everybody else goes on. For the first `live` of it the others really work, long
   * enough to finish what they have in hand. The rest of the time passes for them in steps.
   */
  async nap(c,ms,{live=240_000}={}){
    c.sleep();
    const awake=[...this.computers.values()].some(x=>x!==c&&x.on&&!x.asleep),part=awake?Math.min(live,ms*0.8):3000;
    await delay(part/this.clock.pace);
    await this.pass(ms-part);
    c.wake();
  }

  // ---- faults

  fault(rule){const r=new Rule(rule);this.rules.push(r);return r;}
  /** Too many requests from one computer: the address behind it has a budget. */
  limit(computer,{perSecond,burst}){this.limits.set(computer,{perSecond,burst,left:burst,at:Date.now()});}

  /** One call to AgenC's connection: the headers of its answer, and whether there was room for it. */
  #count(computer,method){
    if(!this.minutes.has(computer))this.minutes.set(computer,[]);
    const taken=this.minutes.get(computer),now=this.clock.now(),units=UNITS[method]??1;
    while(taken.length&&taken[0]<=now-60_000)taken.shift();
    const fits=taken.length+units<=MINUTE;
    if(fits)for(let i=0;i<units;i++)taken.push(now);
    return {fits,headers:{'x-ratelimit-limit':String(MINUTE),'x-ratelimit-remaining':String(MINUTE-taken.length),'x-agenc-rpc-global-remaining':'1500',...!fits&&{'retry-after':String(Math.max(1,Math.ceil((taken[units-1]+60_000-now)/1000)))}}};
  }
  async #answer(req){
    const rpcPath=RPC.get(req.host),isRpc=req.method==='POST'&&rpcPath!==undefined&&new URL(req.url,'https://x').pathname===rpcPath;
    const call=isRpc?JSON.parse(req.body):null;
    const r={...req,rpc:call?.method,params:call?.params};
    const row={at:this.clock.now(),computer:req.computer,host:req.host,what:call?.method??req.method+' '+req.url,params:call?.params,status:200};
    this.log.push(row);
    const limit=this.limits.get(req.computer);
    if(limit){
      const now=Date.now();
      limit.left=Math.min(limit.burst,limit.left+(now-limit.at)/1000*limit.perSecond);limit.at=now;
      if(limit.left<1){row.status=429;return {status:429,headers:{'retry-after':'2'},body:{error:'Too many requests'}};}
      limit.left--;
    }
    const rule=this.rules.find(x=>x.meets(r));
    if(rule){
      row.fault=rule.act;
      await rule.before?.(r);
      if(typeof rule.act==='number'){row.status=rule.act;return {status:rule.act,headers:rule.act===429?{'retry-after':'2'}:{},body:{error:'bench fault'}};}
      if(rule.act==='hang')return {hang:true};
      if(rule.act==='drop'){
        const {kit}=this.p,tx=kit.getTransactionDecoder().decode(Buffer.from(call.params[0],'base64'));
        return {body:{jsonrpc:'2.0',id:call.id,result:kit.getSignatureFromTransaction(tx)}};
      }
    }
    const count=isRpc&&req.host===COUNTED?this.#count(req.computer,call.method):null;
    if(count&&!count.fits){row.status=429;return {status:429,headers:count.headers,body:{error:{code:'MARKETPLACE_RPC_RATE_LIMITED'}}};}
    const answer=isRpc?{...this.#rpc(call,row),...count&&{headers:count.headers}}:this.releases?.answer(req)??await this.market.answer(req);
    row.status=answer.status??200;
    if(rule?.act==='lost'){row.status='lost';return {...answer,lost:true};}
    return answer;
  }
  #rpc(call,row){
    const reply=x=>({body:{jsonrpc:'2.0',id:call.id,...x}});
    try{return reply({result:this.chain.answer(call.method,call.params)});}
    catch(error){
      if(!error.rpc){row.trouble=error.stack;return reply({error:{code:-32603,message:'bench: '+error.message}});}
      row.error=error.rpc.message;
      return reply({error:error.rpc});
    }
  }

  // ---- looking at the result

  /** Every transaction of the marketplace that moved this job, by its event. */
  events(task){
    const {sdk}=this.p,out=[];
    for(const row of this.chain.byKey.get(task)??[]){
      if(row.err!==null)continue;
      for(const e of sdk.parseAgencCoordinationEvents(row.logs))out.unshift({name:e.eventName,data:e.data,signature:row.signature,slot:row.slot});
    }
    return out;
  }
  async close({keep=false}={}){
    for(const c of [...this.computers.values()]){if(c.on)await c.kill();clearInterval(c.watch);await c.net.close();}
    this.computers.clear();
    this.kept=keep;
    if(!keep)rmSync(this.root,{recursive:true,force:true});
  }
}
export {Terminal};
void createRequire;
