// A Grok computer with AgenC on it, as far as a run needs it: installed, set up by its owner, with money and limits.
import {createHash} from 'node:crypto';
import {cpSync,existsSync,mkdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {basename,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {kept} from '../lib/kept.mjs';
import {People} from '../lib/people.mjs';
import {Bench} from '../lib/bench.mjs';
import {Bot,Chat,Owner,commandOf} from './hands.mjs';
import {Releases} from './release.mjs';

/** What the owner allows, done to the proposal of the limits page. */
export const LIMITS={
  none:null,
  work:async()=>{},
  buy:async o=>{await o.pick('Allow buying');},
  // One job only, and answers with files too.
  one:async o=>{await o.pick('Change work');await o.pick('Jobs: 3');await o.see('How many jobs');await o.enter('1');await o.see('Jobs: 1');await o.pick('Back');},
  files:async o=>{await o.pick('Change work');await o.pick('Kinds:');await o.pick('answers with files');await o.see(/\[x\] answers with files/);await o.pick('Back');await o.pick('Back');},
  // Works and buys, for a life with both.
  both:async o=>{await o.pick('Allow buying');await o.pick('Change buying');await o.pick('Orders: 2');await o.see('How many orders');await o.enter('5');await o.see('Orders: 5');
    await o.pick('Most together');await o.see('New number');await o.enter('8.00');await o.see('together: 8.00');await o.pick('Back');},
  // The bot settles a delivery itself.
  alone:async o=>{await o.pick('Allow buying');await o.pick('Change buying');await o.pick('without asking you: no');await o.see('without asking you: yes');await o.pick('Back');},
};

export class Place{
  /** Tool calls that run now. */
  busy=0;
  /** How long a drowsy computer stays awake after an answer. */
  awake=60_000;
  static async open({env=process.env,say=()=>{},...o}={}){
    const p=new Place(),pace=Number(env.PACE??6),releases=Releases.in(env.RELEASES);
    // A set-up is hard work for this machine (three times a slow key, several starts). Waiting is not.
    p.fast=pace;
    p.bench=await Bench.open({protocol:env.PROTOCOL,program:env.PROGRAM,bwrap:env.BWRAP??'plain',pace:1,...o});
    Object.assign(p,{archive:env.ARCHIVE,t0:p.bench.clock.now(),lines:[]});
    p.say=text=>{const line=((p.bench.clock.now()-p.t0)/1000).toFixed(0)+'s '+text;p.lines.push(line);say(line);};
    const mark=createHash('sha256').update(readFileSync(join(p.archive,'agenc-market.mjs'))).update(readFileSync(join(p.archive,'service.mjs'))).digest('hex').slice(0,16);
    p.kept=kept(mark);
    p.people=await People.open(p.bench);
    p.releases=p.bench.releases=releases;
    return p;
  }
  get pace(){return this.bench.clock.pace;}
  /** A computer with the archive unpacked in the bot's home, nothing set up. `empty`: without it. */
  async computer(name,{empty=false}={}){
    const c=await this.bench.computer(name);
    if(!empty)c.put(this.archive,'/home/box/agenc-market');
    c.owner=new Owner(c,{say:t=>this.say(name+' owner: '+t)});
    return c;
  }
  /** An archive the person attached, installed with what a bot runs for the message of a private version. */
  async installed(c,file){
    const name=basename(file),bytes=readFileSync(file),digest=createHash('sha256').update(bytes).digest('hex');
    c.write('/home/box/attached/'+name,bytes);
    const r=await c.run(['bash','-c',`cd ~/attached && tar -xzf ${name} agenc-market/setup.mjs && node agenc-market/setup.mjs install-file ${name} ${digest}`],{timeout:240_000});
    this.say(`${c.name} installs ${name}: ${r.code} ${(r.out+r.err).trim()}`);
    return {code:r.code,text:(r.out+r.err).trim(),version:/^AgenC-Grok-(.+)\.tar\.gz$/.exec(name)[1]};
  }
  /**
   * A computer whose owner has set it up and given limits, with money in the bot's wallet. The set-up itself was typed
   * once for this archive and kept: later runs start from a copy of that disk. `who` keeps two wallets apart.
   */
  async ready(name,{who='a',limits='work',usdc=8_000_000n,sol=100_000_000n}={}){
    const kept=join(this.kept,`${who}-${limits}`);
    if(!existsSync(join(kept,'wallets.json')))await this.#prepare(kept,limits);
    const c=await this.computer(name),{chain}=this.bench;
    cpSync(join(kept,'home'),c.path('/home/box/.agenc-market'),{recursive:true});
    c.wallets=JSON.parse(readFileSync(join(kept,'wallets.json'),'utf8'));
    Object.assign(c.owner,{wallet:c.wallets.wallet,botWallet:c.wallets.bot});
    // One gift each, as if the owner had moved it there.
    if(sol)await chain.sol(c.wallets.bot,sol);
    if(usdc)await chain.usdc(c.wallets.bot,usdc);
    this.bench.setPace(this.fast);
    // From here on a fault may strike at a transaction.
    this.armed=true;
    this.say(`${name} is ready (${limits}), bot ${c.wallets.bot}`);
    return c;
  }
  async #prepare(kept,limits){
    this.bench.setPace(1);
    const c=await this.computer('prepare'),{owner}=c;
    await owner.open();
    const wallets=await owner.makeWallet();
    if(LIMITS[limits])await owner.allow(LIMITS[limits]);
    await owner.close();
    const r=await c.run([commandOf(c),'stop'],{timeout:60_000});
    if(!/stopped/.test(r.out))throw Error('The prepared bot did not stop: '+r.out+r.err);
    const now=kept+'.'+process.pid;
    mkdirSync(now,{recursive:true,mode:0o700});
    cpSync(c.path('/home/box/.agenc-market'),join(now,'home'),{recursive:true,filter:from=>!/\.agenc-market\/run\/./.test(from)});
    writeFileSync(join(now,'wallets.json'),JSON.stringify(wallets));
    try{renameSync(now,kept);}catch{rmSync(now,{recursive:true,force:true});}
    await this.bench.remove(c);
  }
  /**
   * The computer was replaced, as Grok does it with an update, Recover or Reset. Files stay, installed programs do not.
   * The bot installs AgenC again by the same message. With `older` the wallet's folder is a copy from some time before.
   */
  async replaced(c,older){
    const home='/home/box/';
    // That takes a few minutes.
    await c.kill();
    await this.bench.pass(180_000);
    await c.replace({older,without:[home+'.local/share/agenc-market',home+'.local/bin/agenc-market',home+'agenc-market',home+'.agenc-market/run']});
    c.put(this.archive,home+'agenc-market');
  }
  /** The wallet's folder as it is now, for a computer that is replaced later. */
  keep(c){const to=join(this.bench.root,'kept-'+c.name+'-'+Date.now());return c.keep('/home/box/.agenc-market',to);}
  bot(c){const b=new Bot(this,c);(this.chats??=[]).push(b);return b;}
  command(c){return commandOf(c);}
  /** Journeys call this at their steps. run.mjs puts the fault in here. */
  async step(){}
  /**
   * What a person does on the owner's screen, again if a fault cut it off. `done` says from the screen or the chain
   * that the thing was finished in the meantime, so that nobody does it twice.
   */
  async again(c,work,done=()=>false,tries=5){
    for(let i=0;;i++){
      try{return await work();}
      catch(error){
        this.say('person: '+error.message.split('\n')[0].slice(0,160)+(c.owner?.w?'\n'+c.owner.picture():''));
        if(i>=tries)throw error;
        while(!c.on||c.asleep)await delay(100);
        await this.wait(5000);
        if(await done())return null;
      }
    }
  }
  /** The requests that wait for the owner, as the computer's own status names them once it is awake and ready. */
  async open(c){
    for(let i=0;i<40;i++){
      const {out}=await c.run([commandOf(c),'status','--json'],{timeout:60_000});
      let now=null;
      try{now=JSON.parse(out);}catch{/* Cut off. */}
      if(now?.ready&&now.asks)return now.asks.filter(a=>a.state!=='unknown').map(a=>a.id??a.ask);
      // Nothing runs after a restart before somebody comes. The bot in the chat is asked how things are.
      if(i%4===1)await (this.chats?.find(b=>b.c===c)??this.bot(c)).tool('market_status').catch(()=>{});
      await this.wait(3000);
    }
    throw Error('The computer does not say what waits for the owner.');
  }
  /** The owner says yes to a request. The bot opens the screen for it, or brings the open one to the front. */
  async decide(c,title,answer='yes',o){
    const {owner}=c,waiting=await this.open(c).catch(()=>[]);
    // Whether it was decided in the meantime: one of the requests of before does not wait any more.
    const done=async()=>{const now=await this.open(c);return waiting.length>0&&waiting.some(id=>!now.includes(id));};
    return this.again(c,async()=>{
      await owner.open();
      await this.step('decide '+title);
      const quote=await owner.decide(title,answer,{before:()=>this.step('quote '+title),...o});
      if(/^\s*Done/m.test(owner.answer))await owner.key().catch(()=>{});
      // The page can say that there was no answer, or no figures. Then the person has not decided anything yet.
      if(/Try again|no exact figures|Stopped waiting|did not answer/i.test(owner.answer)&&!await done())throw Error('No decision yet: '+owner.answer.split('\n').slice(2,6).join(' / '));
      return quote;
    },done,7);
  }
  /** The bot asks for work, the owner lets it register once. */
  async registered(c,bot){
    const first=await bot.tool('market_work',{action:'next',wait_seconds:0});
    this.say('asked for work: '+(first.text??first.message));
    if(first.data?.ask||/not registered/.test(first.text??first.message??'')){
      await this.decide(c,'Register');
      await this.until(async()=>[...this.bench.chain.known].some(k=>{
        const a=this.bench.chain.read(k);
        return a?.owner===this.bench.chain.program&&a.data.subarray(0,8).equals(Buffer.from(this.bench.p.sdk.getAgentRegistrationDiscriminatorBytes()))&&
          this.bench.p.sdk.getAgentRegistrationDecoder().decode(a.data).authority===c.wallets.bot;
      }),x=>x,{what:'the registration',timeout:600_000});
    }
  }
  /** What a bot does: call next until it holds a job with its text. */
  async nextJob(bot,timeout=1200_000){
    const r=await bot.until('market_work',{action:'next',wait_seconds:20},r=>r.ok&&r.data?.job&&(r.data.text||r.data.about),{what:'a job to do',timeout,every:1000});
    this.say('has a job: '+JSON.stringify(r.data).slice(0,200));
    return {...r.data,job:typeof r.data.job==='string'?r.data.job:r.data.job.job};
  }
  /** Hand a job in. An answer that got lost is looked up with read, as the tool asks for, never repeated blindly. */
  async deliver(bot,job,what){
    for(let i=0;;i++){
      let r=await bot.tool('market_work',{action:'deliver',job,...what});
      this.say('handed in: '+JSON.stringify(r).slice(0,260));
      if(r.ok)return r;
      if(r.error==='unknown_outcome'){
        await this.wait(5000);
        r=await bot.until('market_work',{action:'read',job},x=>x.ok||x.error!=='unknown_outcome',{what:'what became of the hand-in',timeout:300_000});
        this.say('looked up: '+JSON.stringify(r).slice(0,260));
        // Still with the bot, with its text: it was never taken over. Then it is handed in again.
        if(r.ok&&!(r.data?.state==='yours'||r.data?.text))return r;
        if(i<10)continue;
      }
      // "Later" means the same call again in a moment.
      if(r.again==='never'||i>=10)throw Error('Not handed in: '+JSON.stringify(r));
      bot.later=[...bot.later??[],r.message];
      await this.wait(10_000);
    }
  }
  /** Who holds a job, from its claim on the chain. */
  async workerOf(task){
    const {sdk}=this.bench.p,{chain}=this.bench,mark=Buffer.from(sdk.getTaskClaimDiscriminatorBytes());
    for(const pda of chain.known){
      const a=chain.read(pda);
      if(a?.owner!==chain.program||!a.data.subarray(0,8).equals(mark))continue;
      const claim=sdk.getTaskClaimDecoder().decode(a.data);
      if(claim.task===task)return {agent:claim.worker};
    }
    return {agent:null};
  }
  async chat(c){const chat=new Chat(c);await chat.hello();return chat;}
  wait(ms){return delay(ms/this.pace);}
  /**
   * What a Grok computer does when nobody uses it: about a minute after the last answer it falls asleep, and it wakes
   * with the next message. `drowsy` is how long people take between two messages. All computers of a run share this rhythm.
   */
  async rest(){
    return this.resting??=(async()=>{
      await this.wait(this.awake);
      while(this.busy>0)await delay(100);
      const all=[...this.bench.computers.values()].filter(c=>c.on&&!c.asleep);
      for(const c of all)c.sleep();
      await this.bench.pass(this.drowsy);
      await delay(200);
      for(const c of all)if(c.on)c.wake();
      this.say(`(slept ${Math.round(this.drowsy/60_000)} minutes)`);
    })().finally(()=>{this.resting=null;});
  }
  /** Ask again and again, as a bot in a chat does, until `test` likes the answer. */
  async until(ask,test,{timeout=300_000,every=5000,what='it'}={}){
    const end=this.bench.lived()+timeout;
    for(let last;;){
      try{last=await ask();}catch(error){last={error:'threw',message:error.message};}
      const hit=await test(last);
      if(hit){this.say(`(${what} after ${Math.round((this.bench.lived()-end+timeout)/1000)} s)`);return last;}
      if(this.bench.lived()>end)throw Object.assign(Error(`Waited ${Math.round(timeout/1000)} s for ${what}. Last answer: ${JSON.stringify(last)?.slice(0,700)}`),{code:'LATE'});
      // A bot goes on at once while it is told to. Otherwise its turn ends and the computer may sleep.
      if(this.drowsy&&!/again now|in this turn/i.test(last?.text??last?.message??''))await this.rest();
      else await this.wait(every);
    }
  }
  close(){return this.bench.close();}
}
