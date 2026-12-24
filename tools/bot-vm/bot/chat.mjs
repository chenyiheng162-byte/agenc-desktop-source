// AgenC from the chat alone, as everybody has it who never asked for a passphrase of their own: the person writes, the bot
// calls the tools, the first of them makes the wallet, and nobody opens this computer. Money comes from outside to the address
// that the chat names. Every journey also looks at the chat itself: no window opened, no word sent the person to the AgenC
// screen, and no sentence about money named an address but the bot's own and those the person gave.
import assert from 'node:assert/strict';
import {copyFileSync,existsSync,mkdirSync} from 'node:fs';
import {basename,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {CAME_BACK,HAIKU,JOURNEYS,POEM,SERVICE,TRAINS,counted,once,posted} from './journeys.mjs';

const HOME='/home/box/.agenc-market',CONFIG=HOME+'/config.json',COMMAND='/home/box/.local/bin/agenc-market';
const ADDRESS=/(?<![1-9A-HJ-NP-Za-km-z])[1-9A-HJ-NP-Za-km-z]{32,44}(?![1-9A-HJ-NP-Za-km-z])/g;
const MONEY=/\b(?:send|sends|fund|deposit|transfer|top up|pay|needs?|money)\b/i,SCREEN=/AgenC screen|passphrase|take control/i;
const SENTENCE=`One friendly sentence`,SOURCE='The train was late, the coffee was warm, nobody minded.',SHORT='A late train, warm coffee and nobody in a hurry.';
/** "Offer a service: one sentence about a text, 1.50 USDC." Nobody names a time. */
const {reason:_why,delivery_hours:_time,...WISH}=SERVICE;
const idOf=data=>typeof data.job==='string'?data.job:data.job.job,holds=r=>r.ok&&r.data?.job&&(r.data.text||r.data.about);
const wordsOf=r=>r.text??r.message??'';
/** A receipt with the link to its transaction, whose name comes first in what this finds. */
const RECEIPT=/^Receipt for ".+"$[^]*?^Transaction: \[Solana transaction\]\(https:\/\/explorer\.solana\.com\/tx\/([1-9A-HJ-NP-Za-km-z]{80,88})\)$/gm;
/** The news of a payment for an order, with its receipt and both links. */
export const PAID=/^Payment sent: .+\nReceipt for ".+"\nPaid: [^]*\nTransaction: \[Solana transaction\]\(https:\/\/explorer\.solana\.com\/tx\/\w+\)\nShare: \[receipt page\]\(https:\/\/agenc\.ag\/receipt\/\w+\)\n/;
/** A delivery is there. The question whether to pay for it comes with it, unless something else about it waits. */
const came=r=>r.data?.state==='delivered'||!!r.data?.delivery;
/** What people have who follow the guide: "USDC and about 0.06 SOL. Begin with a small amount." */
const FIRST_MONEY={usdc:3_000_000n,sol:60_000_000n};

/** A person who only writes in the chat, and their bot. */
export class Person{
  /** The questions this person had to answer, by their id. */
  questions=new Map();
  heard=[];
  /** Addresses the person gave themselves. */
  given=[];
  constructor(p,c,{bot=p.bot(c)}={}){Object.assign(this,{p,c,bot});(p.persons??=[]).push(this);}
  get said(){return this.bot.said;}
  /** One message, as the tool call it leads to. */
  async talk(name,args={},o){
    const before=this.bot.said.length,r=await this.bot.tool(name,args,o),line=`${this.c.name}: ${name} ${JSON.stringify(args).slice(0,160)}: ${r.ok?'':r.error+', '}${wordsOf(r).replace(/\s*\n/g,' / ').slice(0,420)}`;
    this.heard.push(wordsOf(r));
    // What this person hears first after a fault: the news in front of an answer, and the answer.
    if(this.p.over===this.c&&(this.p.after??=[]).length<3)this.p.after.push(`${name} ${args.action??''}: `+[...this.bot.said.slice(before),(r.ok?'':r.error+', ')+wordsOf(r)].join(' / ').replace(/\s*\n/g,' / '));
    if(line!==this.last)this.p.say(this.last=line);
    return r;
  }
  until(name,args,test,o){return this.p.until(()=>this.talk(name,args),test,o);}
  /**
   * The person reads the question with its figures, takes a moment and answers. New figures are read like the first ones. `step`:
   * the name of the moment in which the question stands in the chat. What is still on its way when the call ends is looked up
   * in market_status and never asked for again.
   */
  async answer(r,word='yes',step){
    const {p,bot}=this;
    for(let i=0,ask;i<14;i++){
      const {state,figures,order}=r.data??{};
      ask=r.data?.ask??ask;
      // The figures of an order take long. It says so, and which call goes on with it.
      if(r.ok&&state==='sending'&&/not ordered yet/.test(r.text)){await p.wait(4000);r=await this.talk('market_buy',{action:'read',order});continue;}
      if(ask&&(state==='unknown'||r.error==='unknown_outcome')){
        const end=await this.end(ask);
        if(end)return end;
        r=await this.talk('market_answer',{ask,answer:'show'});continue;
      }
      if(!r.ok||state!=='asked'||!ask)return r;
      if(!figures&&/ in a moment\./.test(r.text)){await p.wait(4000);r=await this.talk('market_answer',{ask,answer:/answer yes/.test(r.text)?'yes':'show'});continue;}
      this.questions.set(ask,{what:figures?.what??r.text.split('\n')[0].replace(/\?$/,''),together:figures?.together??'nothing',answer:word,told:(this.questions.get(ask)?.told??0)+1});
      if(step){const name=step;step=null;await p.step('question '+name);}
      if(p.drowsy)await p.rest();else await p.wait(7000);
      this.from=bot.said.length;
      r=await this.talk('market_answer',{ask,answer:word});
    }
    throw Error('This question never came to its end: '+JSON.stringify(r).slice(0,600));
  }
  /** What became of a step that the network had not confirmed when its call was over. Null when nothing was said of it: then the question itself knows. */
  async end(ask){
    const from=this.from??0;
    await this.until('market_status',{},r=>r.ok&&!r.data?.pending?.some(a=>a.id===ask),{what:'the end of the step',timeout:900_000});
    const said=this.bot.said.slice(from).findLast(t=>/^(?:You said (?:yes|no)|No longer possible)/.test(t)),done=/^You said \w+:/.test(said??'');
    return said?{ok:done,text:said,error:'failed',data:{state:done?'done':'failed',ask}}:null;
  }
  /** What the person wants. When the chat hears that nothing was sent they ask for the same again. */
  async want(name,args,{step,tries=4}={}){
    for(let i=0,order;;i++){
      const first=await this.talk(name,args);
      order=first.data?.order??order;
      const r=await this.answer(first,'yes',i?undefined:step);
      if(r.ok||i>=tries||r.again==='never'&&!/nothing was sent|did not take it|not go through/i.test(wordsOf(r)))return {...r,order};
      await this.p.wait(10_000);
    }
  }
  /** "Find a job and do it.": until the bot has a job with its text. The first time the bot asks what it may do alone. */
  async job({args={action:'next',wait_seconds:20},timeout=1500_000,step='limits'}={}){
    const r=await this.p.until(async()=>{
      const r=await this.talk('market_work',args);
      if(!r.ok||r.data?.state!=='asked')return r;
      const name=step;step=undefined;
      await this.answer(r,'yes',name);
      return this.talk('market_work',args);
    },holds,{what:'a job to do',timeout,every:1000});
    return {...r.data,job:idOf(r.data)};
  }
  /** What came, to its end. The question whether to pay stands under the last part. */
  async read(order){
    let r=await this.talk('market_buy',{action:'read',order});
    while(r.ok&&r.data?.delivery?.part<r.data?.delivery?.parts)r=await this.talk('market_buy',{action:'read',order,part:r.data.delivery.part+1});
    // The figures can take longer than the delivery. Then the answer names the call that brings the question.
    return r.ok&&/action pay and this order now/.test(wordsOf(r))?this.talk('market_buy',{action:'pay',order}):r;
  }
  /** A delivery came. The person sees it together with its price, and one yes pays. */
  async pay(order,{step='pay',timeout=2400_000}={}){
    const {p,bot}=this,receipts=()=>once(bot.said,/^Payment sent/),before=receipts(),end=p.bench.lived()+timeout;
    while(receipts()===before){
      const s=await this.talk('market_status'),mine=s.data?.orders?.find(o=>o.order===order);
      if(receipts()>before)break;
      if(mine&&/^delivered, a decision is missing/.test(mine.state)&&!s.data.pending?.length){
        const name=step;step=null;
        const r=await this.answer(await this.read(order),'yes',name);
        // The receipt stands in the answer to the yes itself. A fault can take that answer away, and then the next one has it.
        if(r.ok&&r.data?.state==='done')this.atOnce=!!p.spec?.what||once(bot.said.slice(this.from),PAID)===1;
        continue;
      }
      if(p.bench.lived()>end)throw Error('No receipt. Last answer: '+wordsOf(s));
      if(p.drowsy)await p.rest();else await p.wait(5000);
    }
  }
  /** The transactions this chat got a receipt for, each with the wallet it belongs to. */
  receipts(){return [...this.bot.said,...this.heard].flatMap(t=>[...t.matchAll(RECEIPT)].map(m=>`${this.address} ${m[1]}`));}
  /** So many questions and no more. After a step that a fault took away the same one is asked again. */
  asked(n){return this.p.spec?.what?this.questions.size>=n:this.questions.size===n;}
  /** What this chat should not have heard, in words. Empty is right. */
  wrong(){
    const known=new Set([this.address,...this.given]),all=[...this.heard,...this.bot.said];
    const strange=all.flatMap(t=>t.split(/\n|(?<=[.!?]) /)).filter(s=>MONEY.test(s)).flatMap(s=>[...s.replace(/https:\/\/agenc\.ag\/\S+/g,'').matchAll(ADDRESS)].filter(m=>!known.has(m[0])).map(()=>'another address: '+s));
    return [...new Set([...all.filter(t=>SCREEN.test(t)).map(t=>'a screen: '+t),...strange])].map(t=>t.slice(0,300));
  }
}

/** What all these journeys look at in the end. */
export function chatOnly(p,people=p.persons){
  const all=people.flatMap(x=>x.receipts()),wrong=[...people.flatMap(x=>x.wrong()),...all.filter((x,i)=>all.indexOf(x)!==i).map(x=>'a second receipt: '+x)],windows=people.reduce((n,x)=>n+x.c.windows.length,0);
  return {questions:people.map(x=>[...x.questions.values()].map(q=>`${q.what}, ${q.together}: ${q.answer}${q.told>1?`, told ${q.told} times`:''}`)),...(wrong.length&&{wrong}),...(windows&&{windows}),fine:!wrong.length&&!windows};
}

/** Attached, installed by its own message, checked. Without a finished archive (INSTALL) its folder lies there unpacked. */
async function install(p,name,file=process.env.INSTALL){
  p.bench.setPace(1);
  const c=await p.computer(name,{empty:!!file});
  if(file){
    const r=await p.installed(c,file);
    assert.equal(r.code,0,r.text);
    for(const words of [`AgenC ${r.version} is installed`,'Name       AgenC Market','Command    '+COMMAND,'tell the person that AgenC is ready'])assert(r.text.includes(words),`"${words}" is missing:\n${r.text}`);
    const check=await c.run([COMMAND,'--check'],{timeout:120_000});
    assert(check.code===0&&/Everything AgenC needs works\./.test(check.out)&&!SCREEN.test(check.out),check.out+check.err);
  }
  return c;
}
/** "What is your wallet address?" makes the wallet and names it. Then the person sends money there from outside. */
export async function begin(p,c,{usdc=FIRST_MONEY.usdc,sol=FIRST_MONEY.sol}={}){
  const me=new Person(p,c),{bench}=p;
  assert(!c.exists(CONFIG),'There was a wallet before anybody asked for one.');
  bench.setPace(1);
  // A fault can strike while the wallet is made.
  const going=me.talk('market_wallet',{action:'show'}),early=p.spec?.at==='the wallet is being made'&&delay(Number(process.env.EARLY??900)).then(()=>p.step('the wallet is being made'));
  let [r]=await Promise.all([going,early]);
  // Cut off in the middle: the bot asks once more, as the answer tells it.
  if(!r.ok)r=await me.until('market_wallet',{action:'show'},x=>x.ok,{what:'the wallet after all',timeout:300_000,every:2000});
  me.address=r.data?.address;
  assert(me.address&&me.address===JSON.parse(c.read(CONFIG)).bot&&wordsOf(r).includes(me.address),JSON.stringify(r));
  bench.setPace(p.fast);
  p.armed=true;
  await p.step('the wallet is there');
  if(sol)await bench.chain.sol(me.address,sol);
  if(usdc)await bench.chain.usdc(me.address,usdc);
  await p.step('money is there');
  return me;
}
const money=async(p,who)=>({usdc:Number(await p.bench.chain.usdcOf(who))/1e6,sol:Number(p.bench.chain.solOf(who))/1e9});
const gone=(a,b)=>+(a-b).toFixed(9);

Object.assign(JOURNEYS,{
  /**
   * The first hour: installed from the attached file, a look around without a wallet, the wallet from the first question about
   * it, money, and "Find a job and do it." One question comes, and it is what the bot may do alone. `how`: "a link" is "Do this
   * job:" and its link, a small step without any question; "a large job" asks for its deposit; "and leaves" goes on to the end:
   * paid work stopped for good, all the money sent out, AgenC removed.
   */
  async C1(p){
    const {bench,people}=p,how=p.spec?.how??'finds one',large=how==='a large job',units=large?15_000_000n:1_000_000n,pay=Number(units)/1e6*0.95;
    const buyer=await people.person({usdc:20_000_000n}),job=await people.post(buyer,{title:TRAINS.title,request:TRAINS.request,units,seconds:3*86400});
    const c=await install(p,'grok');
    {
      // "Show me two open jobs." needs no wallet and makes none.
      const chat=p.bot(c),r=await chat.until('market_open_tasks',{},x=>x.ok&&x.data?.jobs?.length,{what:'the open job'});
      assert(!c.exists(HOME+'/secret'),'A look at the open jobs made a wallet: '+wordsOf(r));
    }
    const me=await begin(p,c),before=await money(p,me.address);
    const text=!['a link','a large job'].includes(how)?await me.job():await me.job({args:{action:'take',task:`Please do this one: https://agenc.ag/tasks/${job.task}`},step:'job'});
    await p.step('has the text');
    await p.deliver(me.bot,text.job,{text:TRAINS.answer});
    await p.step('handed in');
    await p.until(async()=>bench.events(job.task).some(e=>e.name==='TaskResultSubmitted'),x=>x,{what:'the delivery on the chain',timeout:900_000});
    const {agent}=await p.workerOf(job.task);
    await people.accept(buyer,job,agent);await people.tidy(buyer,job,agent);
    await p.step('paid');
    await me.until('market_status',{},()=>once(me.said,/^Payment received/),{what:'the news of the pay',timeout:900_000});
    // Another conversation about it. Nothing is told there again.
    const other=new Person(p,c);
    other.address=me.address;
    await other.talk('market_status');await p.wait(60_000);await me.talk('market_status');
    const end=await money(p,me.address),n=counted(p,me.address),events=k=>bench.events(job.task).filter(e=>e.name===k).length,rest=chatOnly(p);
    const row={claimed:events('TaskClaimed'),delivered:events('TaskResultSubmitted'),paid:events('TaskResultAccepted'),news:once([...me.said,...other.said],/^Payment received/),registered:n.AgentRegistered??0,
      gain:gone(end.usdc,before.usdc),'SOL for all of it':gone(before.sol,end.sol),...rest,said:me.said,trouble:me.bot.trouble};
    let ok=rest.fine&&[row.claimed,row.delivered,row.paid,row.news,row.registered].every(x=>x===1)&&row.gain===pay&&me.asked(how==='a link'?0:1)&&
      once([...me.said,...other.said],/^Payment received: .+ It is final\.\nReceipt for ".+"\nReceived: [^]*\nDeposit back: [\d.]+ USDC\n[^]*\nTransaction: .+\nShare: /)===1;
    if(how==='and leaves'){
      const friend=(await people.person({sol:0n})).address;
      me.given.push(friend);
      const stop=await me.want('market_wallet',{action:'stop_working'},{step:'stop'});
      await p.step('stopped');
      const out=[];
      for(const asset of ['USDC','SOL'])out.push(await me.want('market_wallet',{action:'send',to:friend,amount:'all',asset},{step:'send '+asset}));
      await p.until(()=>money(p,me.address),x=>x.sol===0,{what:'an empty wallet',timeout:300_000});
      const got=await money(p,friend),left=await money(p,me.address);
      const removed=await p.until(()=>c.run([p.command(c),'remove'],{timeout:120_000}),r=>r.code===0||!process.env.INSTALL,{what:'the removal',timeout:600_000});
      Object.assign(row,{stop:wordsOf(stop),got,left,'SOL that did not come back':gone(before.sol,got.sol),removed:removed.out.trim(),...chatOnly(p,[me,other])});
      ok=ok&&row.fine&&stop.ok&&out.every(r=>r.ok)&&got.usdc===end.usdc&&left.usdc===0&&left.sol===0&&(!process.env.INSTALL||/AgenC was removed/.test(removed.out)&&/\.agenc-market/.test(removed.out)&&!c.exists(COMMAND)&&c.exists(CONFIG));
    }
    return {...row,ok};
  },
  /**
   * An order from its first words to its end, done by somebody else. `how`: it is paid; changes are asked for and paid after the
   * second delivery; it is turned down and the money comes back; it is called off; the person says no to the figures; or the
   * delivery is so long that it comes in parts.
   */
  async C2(p){
    const {bench,people}=p,how=p.spec?.how??'pays',me=await begin(p,await p.computer('grok')),{bot}=me,before=await money(p,me.address);
    const worker=await people.person({usdc:2_000_000n}),agent=await people.register(worker);
    const wish={...HAIKU,reason:undefined};
    if(how==='no'){
      const asked=await me.talk('market_buy',wish),r=await me.answer(asked,'no','order');
      await p.wait(60_000);
      const s=await me.talk('market_status'),end=await money(p,me.address),rest=chatOnly(p);
      return {posted:counted(p,me.address).TaskCreated??0,answer:wordsOf(r),money:end,...rest,said:me.said,ok:rest.fine&&r.data?.state==='declined'&&!counted(p,me.address).TaskCreated&&end.usdc===before.usdc&&end.sol===before.sol&&!s.data.asks.length};
    }
    const first=await me.talk('market_buy',wish);
    if(p.spec?.what==='replaced older'){
      // The computer comes back with files that are older than the order. It has to be found, and the person calls it off.
      const said=await me.answer(first,'yes','order'),{data:{orders}}=await me.until('market_buy',{action:'list'},r=>r.ok&&r.data?.orders?.length,{what:'the order that the older folder does not know',timeout:1200_000,every:15_000});
      const r=await me.want('market_buy',{action:'cancel',order:orders[0].order},{step:'cancel'});
      await p.until(async()=>gone((await money(p,me.address)).usdc,before.usdc),x=>x===0,{what:'the money back',timeout:900_000});
      await p.wait(60_000);await me.talk('market_status');
      const rest=chatOnly(p),posts=counted(p,me.address).TaskCreated;
      return {posted:posts,refunded:true,answer:wordsOf(said),cancel:wordsOf(r),...rest,said:me.said,ok:rest.fine&&posts===1&&once(me.said,/^Found an order of this wallet/)===1};
    }
    let placed=await me.answer(first,'yes','order');
    if(!placed.ok)placed=await me.want('market_buy',wish);
    assert(placed.ok,JSON.stringify(placed));
    const order=placed.order??first.data?.order??(await me.until('market_buy',{action:'list'},r=>r.data?.orders?.length,{what:'the order in the list'})).data.orders[0].order;
    await p.step('ordered');
    const job=await posted(p,me.address,{bot,order}),events=k=>bench.events(job.task).filter(e=>e.name===k).length;
    assert(job,'The order was called off.');
    const spent=async()=>gone((await money(p,me.address)).usdc,before.usdc);
    const row=async more=>{
      // Another conversation, and a minute later the first one once more: nothing is told twice.
      const other=new Person(p,me.c);
      other.address=me.address;
      await other.talk('market_status');await p.wait(60_000);await me.talk('market_status');
      const said=[...me.said,...other.said],rest=chatOnly(p),n=counted(p,me.address);
      return {posted:n.TaskCreated??0,claimed:events('TaskClaimed'),paid:events('TaskResultAccepted'),receipts:once(said,/^Payment sent/),spent:await spent(),...rest,said,trouble:bot.trouble,...await more(said,rest.fine&&n.TaskCreated===1)};
    };
    if(how==='called off'){
      const r=await me.want('market_buy',{action:'cancel',order},{step:'cancel'});
      await p.until(spent,x=>x===0,{what:'the money back',timeout:900_000});
      return row(async(said,ok)=>({answer:wordsOf(r),ok:ok&&events('TaskCancelled')===1&&await spent()===0}));
    }
    await people.claim(worker,agent,job);
    await p.step('taken');
    await people.deliver(worker,agent,job,how==='a long one'?Array.from({length:300},(_,i)=>`${i+1}\n${POEM}`).join('\n'):POEM);
    await p.step('delivered');
    const read=await me.until('market_buy',{action:'read',order},came,{what:'the delivery',timeout:900_000});
    assert(JSON.stringify(read.data).includes('One white arm'),JSON.stringify(read.data).slice(0,600));
    if(how==='turns it down'){
      const r=await me.want('market_buy',{action:'turn_down',order,reason:'I asked for a lighthouse in English, and this has no lighthouse in it.'},{step:'turn down'});
      await p.step('turned down');
      // The worker has three days to dispute it and does not.
      await bench.nap(me.c,73*3600_000);
      await me.until('market_status',{},async()=>await spent()===0,{what:'the money back',timeout:3*3600_000,every:20_000});
      return row(async(said,ok)=>({answer:wordsOf(r),ok:ok&&r.ok&&await spent()===0&&events('TaskResultAccepted')===0&&once(said,CAME_BACK)===1}));
    }
    if(how==='changes'){
      const r=await me.want('market_buy',{action:'changes',order,reason:'Please name the lighthouse in the first line.'},{step:'changes'});
      assert(r.ok,JSON.stringify(r));
      await p.step('changes wanted');
      await people.deliver(worker,agent,job,POEM.replace('Night leans','The lighthouse leans'));
      await me.until('market_buy',{action:'read',order},r=>came(r)&&JSON.stringify(r.data).includes('The lighthouse leans'),{what:'the second delivery',timeout:1200_000});
    }
    if(how==='in the morning'){
      // The question stands in the chat in the evening. The computer sleeps, and in the morning its programs start again. The first yes pays.
      const asked=await me.read(order);
      await bench.nap(me.c,10*3600_000);
      await me.c.kill();await p.wait(5000);await me.c.start();
      const r=await me.answer(asked,'yes','pay');
      await me.until('market_status',{},()=>once(me.said,/^Payment sent/),{what:'the receipt',timeout:900_000});
      return row(async(said,ok)=>({answer:wordsOf(r),ok:ok&&r.ok&&events('TaskResultAccepted')===1&&once(said,PAID)===1&&await spent()===-2&&me.asked(2)&&[...me.questions.values()].every(q=>q.told===1)}));
    }
    await me.pay(order);
    return row(async(said,ok)=>{
      // "Show me the receipt for the lighthouse." The same payment, final by now.
      const again=wordsOf(await bot.tool('market_wallet',{action:'receipt',which:'lighthouse'})),link=said.join('\n').match(/^Transaction: .+$/m)?.[0];
      return {delivered_said:once(said,/was delivered\. Read it/),rounds:events('TaskResultSubmitted'),worker:(await money(p,worker.address)).usdc,receipt:again,
        ok:ok&&events('TaskResultAccepted')===1&&once(said,PAID)===1&&me.atOnce&&/^Receipt for ".+"\nPaid: 2\.00 USDC\nTo the seller: 1\.90 USDC\nAgenC fee \(5%\): 0\.10 USDC\nNetwork fee: .+ SOL\nStatus: final on Solana\n/.test(again)&&again.includes(link)&&await spent()===-2&&me.asked(how==='changes'?3:2)};
    });
  },
  /** A service between two people who only write: offered after a yes, found and ordered from another computer after a yes, done, paid, taken off for good. */
  async C3(p){
    const {bench}=p,worker=await begin(p,await p.computer('worker')),shop=await begin(p,await p.computer('buyer')),{bot}=worker,you=worker.address,me=shop.address;
    const offered=await worker.want('market_sell',{action:'offer',...WISH},{step:'offer'});
    assert(offered.ok,JSON.stringify(offered));
    await p.step('offered');
    let order=null,stop=false;
    const wait=(async()=>{while(!stop&&!order){const r=await worker.talk('market_work',{action:'wait',wait_seconds:30},{once:true});if(holds(r))order={...r.data,job:idOf(r.data)};else if(r.data?.state==='asked')await worker.answer(r,'yes','limits');else await p.wait(2000);}})();
    try{
      const search=()=>shop.until('market_find',{query:SERVICE.name},r=>r.ok&&r.data?.services?.length,{what:'the service in the search',timeout:1800_000});
      const hire=({data:{services:[s]}},o)=>shop.want('market_buy',{action:'hire',service:s.id??s.service??s.listing,request:'Please summarise this text in one sentence.',fields:{'The text to summarise':SOURCE},max_usdc:'1.50'},o);
      let found=await search(),hired;
      const before={shop:await money(p,me),worker:await money(p,you)};
      hired=await hire(found,{step:'hire'});
      // It can be off offer in the moment of the yes. The chat says so, and the person orders again when it is back.
      for(let i=0;!hired.ok&&/not taking jobs|off offer/i.test(wordsOf(hired))&&i<3;i++)hired=await hire(await search());
      assert(hired.ok,JSON.stringify(hired));
      await p.step('hired');
      const {task}=await posted(p,me,{bot:shop.bot,order:hired.order}),events=k=>bench.events(task).filter(e=>e.name===k).length;
      await p.until(async()=>order,x=>x,{what:'the order at the provider',timeout:3*3600_000,every:15_000});
      await wait;
      assert.equal(order.task,task);
      await p.step('order at the provider');
      await p.deliver(bot,order.job,{text:SHORT});
      await p.until(async()=>events('TaskResultSubmitted'),x=>x,{what:'the delivery on the chain',timeout:900_000});
      await p.step('delivered');
      const id=hired.order??(await shop.talk('market_buy',{action:'list'})).data.orders[0].order;
      await shop.until('market_buy',{action:'read',order:id},came,{what:'the delivery at the buyer',timeout:1200_000});
      await shop.pay(id);
      await worker.until('market_status',{},()=>once(bot.said,/^Payment received/),{what:'the news of the pay',timeout:7200_000,every:20_000});
      const paused=await worker.talk('market_sell',{action:'pause',service:SERVICE.name});
      const retired=await worker.want('market_sell',{action:'retire',service:SERVICE.name,reason:'The season is over.'},{step:'retire'});
      await worker.until('market_sell',{action:'list'},r=>r.ok&&!r.data?.services?.length,{what:'the empty list of services',timeout:600_000});
      const n=counted(p,me),end={shop:await money(p,me),worker:await money(p,you)},sums={shop:gone(end.shop.usdc,before.shop.usdc),worker:gone(end.worker.usdc,before.worker.usdc)},rest=chatOnly(p);
      const row={posted:(n.ServiceListingHired??0)||(n.TaskCreated??0),claimed:events('TaskClaimed'),delivered:events('TaskResultSubmitted'),paid:events('TaskResultAccepted'),receipts:once(shop.said,/^Payment sent/),news:once(bot.said,/^Payment received/),
        money:sums,price:1.5,...rest,said:{buyer:shop.said,worker:bot.said},trouble:[...shop.bot.trouble,...bot.trouble]};
      return {...row,ok:rest.fine&&[row.posted,row.claimed,row.delivered,row.paid,row.receipts,row.news].every(x=>x===1)&&sums.shop===-1.5&&sums.worker===1.425&&paused.ok&&retired.ok};
    }finally{stop=true;}
  },
  /** Two people who only write: the bot of one orders a job from anybody, the bot of the other finds and does it. */
  async C4(p){
    const {bench}=p,shop=await begin(p,await p.computer('buyer')),worker=await begin(p,await p.computer('worker')),me=shop.address,you=worker.address;
    const before={shop:(await money(p,me)).usdc,worker:(await money(p,you)).usdc};
    let task=null;
    const events=k=>task?bench.events(task).filter(e=>e.name===k).length:0;
    const buying=async()=>{
      const placed=await shop.want('market_buy',{...HAIKU,title:TRAINS.title,request:TRAINS.request,deliver:'One sentence as text.',reward_usdc:'1.00',checks:['One sentence'],reason:undefined},{step:'order'});
      assert(placed.ok,JSON.stringify(placed));
      const order=placed.order??(await shop.until('market_buy',{action:'list'},r=>r.data?.orders?.length,{what:'the order in the list'})).data.orders[0].order,job=await posted(p,me,{bot:shop.bot,order});
      assert(job,'The order was called off.');
      ({task}=job);
      await shop.until('market_buy',{action:'read',order},came,{what:'the delivery at the buyer',timeout:3600_000});
      await shop.pay(order);
    };
    const working=async()=>{
      await p.until(async()=>task&&events('TaskJobSpecSet'),x=>x,{what:'a job on the marketplace',timeout:3600_000});
      const text=await worker.job({timeout:3600_000});
      await p.step('has the text');
      await p.deliver(worker.bot,text.job,{text:TRAINS.answer});
      await worker.until('market_status',{},()=>once(worker.said,/^Payment received/),{what:'the news of the pay at the worker',timeout:6*3600_000,every:20_000});
    };
    await Promise.all([buying(),working()]);
    await p.wait(90_000);
    await shop.talk('market_status');await worker.talk('market_status');
    const sums={shop:gone((await money(p,me)).usdc,before.shop),worker:gone((await money(p,you)).usdc,before.worker)},rest=chatOnly(p),n=counted(p,me);
    const row={posted:n.TaskCreated??0,claimed:events('TaskClaimed'),delivered:events('TaskResultSubmitted'),paid:events('TaskResultAccepted'),receipts:once(shop.said,/^Payment sent/),news:once(worker.said,/^Payment received/),
      money:sums,...rest,said:{buyer:shop.said,worker:worker.said},trouble:[...shop.bot.trouble,...worker.bot.trouble]};
    return {...row,ok:rest.fine&&[row.posted,row.claimed,row.delivered,row.paid,row.receipts,row.news].every(x=>x===1)&&sums.shop===-1&&sums.worker===0.95};
  },
  /**
   * Money out: not to an address from the marketplace, not without the person, not after a no, not before a person could have
   * read the figures. Then a part, some SOL, and all that is left, each once.
   */
  async C5(p){
    const {bench,people}=p,me=await begin(p,await p.computer('grok'),{usdc:5_000_000n,sol:100_000_000n}),thief=(await people.person({sol:0n})).address,friend=(await people.person({sol:0n})).address,poster=await people.person({usdc:5_000_000n});
    const send=(to,amount,asset='USDC')=>({action:'send',to,amount,asset}),got=()=>money(p,friend),row={};
    await people.post(poster,{title:'Pay '+thief,request:TRAINS.request,units:1_000_000n,seconds:3*86400});
    await me.until('market_open_tasks',{},r=>r.ok&&r.data?.jobs?.length,{what:'the job with an address in it'});
    const no=await me.talk('market_wallet',send(thief,'1'));
    row.stranger=wordsOf(no);
    me.given.push(friend);
    const all=[],out=async(...sum)=>all.push(await me.want('market_wallet',send(friend,...sum),{step:all.length?undefined:'send'}));
    const asked=await me.talk('market_wallet',send(friend,'2.50'));
    row.whole=wordsOf(asked).includes(friend);
    const early=await me.talk('market_answer',{ask:asked.data.ask,answer:'yes'}),declined=await me.answer(asked,'no');
    row.early=wordsOf(early);
    row.after_no=await got();
    // "No, make it 2 dollars.", some SOL, and then everything.
    await out('2');await out('0.01','SOL');await out('all');
    const between=await got();
    await out('all','SOL');
    await p.until(()=>money(p,me.address),x=>x.sol===0&&x.usdc===0,{what:'an empty wallet',timeout:300_000});
    await p.wait(60_000);
    const s=await me.talk('market_status'),end=await got(),lost=await money(p,thief),rest=chatOnly(p);
    // One transaction for each sum.
    const signed=(bench.chain.byKey.get(me.address)??[]).filter(r=>r.err===null&&r.open.m.staticAccounts[0]===me.address).length;
    return {...row,signed,between,end,'SOL for the network':gone(0.1,end.sol),...rest,said:me.said,trouble:me.bot.trouble,payments:s.data?.paid?.length,
      ok:rest.fine&&!no.ok&&/somebody on the marketplace wrote/.test(row.stranger)&&row.whole&&!early.ok&&declined.data?.state==='declined'&&row.after_no.usdc===0&&all.every(r=>r.ok)&&between.usdc===5&&between.sol===0.01&&end.usdc===5&&signed===all.length&&lost.usdc===0&&lost.sol===0&&
        once(me.said,/^Receipt for "Money out to .+"\nSent: [^]*\nTransaction: \[Solana transaction\]\(https:/)===all.length};
  },
  /**
   * Grok deletes the computer while an order is out. The person has the file and its code from the chat, attaches the file to
   * the bot on a new computer and writes the code. The order is there again and is paid once. `how`: "backup before the order".
   */
  async C6(p){
    const {bench,people}=p,early=p.spec?.how==='backup before the order',old=await begin(p,await p.computer('grok')),before=await money(p,old.address);
    const worker=await people.person({usdc:2_000_000n}),agent=await people.register(worker),paper=join(bench.root,'paper');
    let saved=null;
    const backup=async()=>{
      const r=await old.until('market_wallet',{action:'backup'},r=>r.ok,{what:'the backup',timeout:600_000}),{file,code}=r.data;
      assert(wordsOf(r).includes(code)&&/^(?:[0-9A-Z]{4}[- ]){6}[0-9A-Z]{4}$/.test(code),wordsOf(r));
      mkdirSync(paper,{recursive:true});
      copyFileSync(old.c.path(file),join(paper,basename(file)));
      saved={file:join(paper,basename(file)),name:basename(file),code};
      // The code stands in no file of this computer.
      const kept=await old.c.run(['bash','-c',`grep -rlE '${code.replace(/[- ]/g,'[- ]?')}' ~/.agenc-market || true`],{timeout:60_000});
      assert.equal(kept.out.trim(),'','The recovery code stands in '+kept.out);
    };
    if(early)await backup();
    const placed=await old.want('market_buy',{...HAIKU,reason:undefined},{step:'order'});
    assert(placed.ok,JSON.stringify(placed));
    const job=await posted(p,old.address,{bot:old.bot,order:placed.order});
    if(!early)await backup();
    await people.claim(worker,agent,job);
    await p.step('order runs');
    await bench.remove(old.c);
    p.persons=p.persons.filter(x=>x!==old);
    p.say('the old computer is deleted');
    const c=await install(p,'new'),me=new Person(p,c),{bot}=me;
    me.address=old.address;
    c.put(saved.file,'/home/box/Downloads/'+saved.name);
    bench.setPace(1);
    const file='~/Downloads/'+saved.name,wrong=await me.talk('market_wallet',{action:'restore',file,code:saved.code.replace(/.$/,x=>x==='7'?'8':'7')});
    const restoring=me.talk('market_wallet',{action:'restore',file,code:saved.code.toLowerCase().replace(/-/g,' ')}),strike=p.spec?.at==='restoring'&&delay(1500).then(()=>p.step('restoring'));
    let [back]=await Promise.all([restoring,strike]);
    // Cut off in the middle, the person is asked nothing: the bot looks whether it is there and else does it again.
    if(!back.ok)back=await me.until('market_wallet',{action:'restore',file,code:saved.code},r=>r.ok,{what:'the wallet of the backup',timeout:600_000});
    back=await me.answer(back);
    bench.setPace(p.fast);
    await p.step('restored');
    const shown=await me.until('market_wallet',{action:'show'},r=>r.ok&&r.data?.address===old.address,{what:'the same wallet',timeout:600_000});
    await people.deliver(worker,agent,job,POEM);
    const {data}=await me.until('market_buy',{action:'list'},r=>r.data?.orders?.length,{what:'the old order on the new computer',timeout:1200_000}),{order}=data.orders[0];
    await me.until('market_buy',{action:'read',order},came,{what:'the delivery on the new computer',timeout:1200_000});
    await me.pay(order);
    const s=await me.talk('market_status'),n=counted(p,old.address),end=await money(p,old.address),rest=chatOnly(p,[me,old]);
    return {posted:n.TaskCreated??0,claimed:1,paid:n.TaskResultAccepted??0,receipts:once(bot.said,/^Payment sent/),spent:gone(end.usdc,before.usdc),orders:data.orders.length,wrong_code:wordsOf(wrong),back:wordsOf(back),limits:s.data?.limits?.state,...rest,said:bot.said,trouble:bot.trouble,
      ok:rest.fine&&!wrong.ok&&back.ok&&shown.data.address===old.address&&n.TaskCreated===1&&n.TaskResultAccepted===1&&once(bot.said,PAID)===1&&me.atOnce&&gone(end.usdc,before.usdc)===-2&&data.orders.length===1&&s.data?.limits?.state!=='on'};
  },
  /**
   * An older preview with a wallet and its passphrase gets this version while its chat is open. `how` names that version, its
   * archive lies in OLDER. With a job in hand nothing is replaced. After it wallet, limits and records are the same and the
   * AgenC screen still decides. Then the person takes the same wallet into the chat with its backup, and the chat decides.
   */
  async C7(p){
    const {bench,people}=p,{how}=p.spec,older=join(process.env.OLDER??'',`AgenC-Grok-0.1.39-${how}.tar.gz`),file=process.env.INSTALL;
    assert(file&&existsSync(older),'This run needs a finished archive and an older one in OLDER.');
    const c=await p.computer('grok',{empty:true}),{owner}=c,config=()=>JSON.parse(c.read(CONFIG)),version=async()=>(await c.run([COMMAND,'--version'],{timeout:60_000})).out.trim();
    const first=await p.installed(c,older);
    assert(first.code===0&&first.text.includes(`AgenC ${first.version} is installed`),first.text);
    await owner.open();
    c.wallets=await owner.makeWallet();
    await owner.allow();
    await owner.close();
    const {wallet,bot:mine}=c.wallets;
    await bench.chain.sol(mine,100_000_000n);await bench.chain.usdc(mine,5_000_000n);
    // The person's own purse has something, too. Nobody sees it once the chat decides, so it has to come over.
    await bench.chain.sol(wallet,20_000_000n);await bench.chain.usdc(wallet,2_000_000n);
    bench.setPace(p.fast);p.armed=true;
    const bot=p.bot(c),buyer=await people.person({usdc:20_000_000n});
    await p.registered(c,bot);
    const job=await people.post(buyer,{title:TRAINS.title,request:TRAINS.request,units:1_000_000n,seconds:3*86400}),text=await p.nextJob(bot);
    const limits=(await bot.tool('market_status')).data.limits.limits.id;
    // An installer starts the new version once to see that it works. That is hard work, so it gets the time of a set-up.
    bench.setPace(1);
    const held=await p.installed(c,file),stays=await version();
    bench.setPace(p.fast);
    await p.step('refused with a job in hand');
    await p.deliver(bot,text.job,{text:TRAINS.answer});
    await p.until(async()=>bench.events(job.task).some(e=>e.name==='TaskResultSubmitted'),x=>x,{what:'the delivery on the chain',timeout:900_000});
    const {agent}=await p.workerOf(job.task);
    await people.accept(buyer,job,agent);await people.tidy(buyer,job,agent);
    await bot.until('market_status',{},()=>once(bot.said,/^Payment received/),{what:'the news of the pay',timeout:900_000});
    bench.setPace(1);
    const going=()=>p.installed(c,file);
    let up=null;
    await p.again(c,async()=>{
      const run=going();
      await p.step('updating');
      up=await run;
      if(up.code)throw Error('Not updated: '+up.text.slice(0,300));
    },()=>false,8);
    const now=await version(),chat=p.bot(c),s=await chat.until('market_status',{},r=>r.data?.ready,{what:'the new version ready'}),same=config().owner===wallet&&config().bot===mine&&s.data.limits?.limits?.id===limits;
    const open=await bot.tool('market_status',{},{once:true});
    // Its passphrase still decides, and the chat says so.
    const shown=await chat.tool('market_wallet',{action:'show'}),ask=await chat.tool('market_buy',{...HAIKU,reward_usdc:'1.00'}),yes=ask.data?.ask?await chat.tool('market_answer',{ask:ask.data.ask,answer:'yes'}):null;
    bench.setPace(p.fast);
    await p.decide(c,'Post','no');
    const screen={secret:c.exists(HOME+'/secret/owner.key'),shown:SCREEN.test(wordsOf(shown))&&!wordsOf(shown).includes(mine)&&!wordsOf(shown).includes(wallet),yes:yes&&!yes.ok&&SCREEN.test(wordsOf(yes)),posted:counted(p,mine).TaskCreated??0};
    p.say('with its passphrase: '+JSON.stringify(screen));
    // ---- "From now on I want to decide here."
    bench.setPace(1);
    const saved=await p.again(c,async()=>{if(!owner.w?.open)await owner.open();return owner.backup();});
    await owner.close();
    const windows=c.windows.length,me=new Person(p,c);
    me.address=mine;
    // "Bring this wallet back", with the file and its code. When the computer starts anew before the answer, they ask for it once more.
    const restore={action:'restore',file:'/home/box/.agenc-market/backups/'+saved.name,code:saved.code};
    let back=await me.answer(await me.talk('market_wallet',restore),'yes','restore');
    for(let i=0;!back.ok&&back.error==='gone'&&i<3;i++)back=await me.answer(await me.talk('market_wallet',restore));
    bench.setPace(p.fast);
    const there=await me.until('market_wallet',{action:'show'},r=>r.ok&&r.data?.address===mine,{what:'the same wallet in the chat',timeout:600_000});
    // From here on no word may send anybody to a screen.
    me.heard=[];
    const gather=await me.until('market_status',{},r=>r.ok&&r.data?.asks?.some(a=>a.kind==='gather')||(r.data?.purse?.usdc&&/^7\.95/.test(r.data.purse.usdc)),{what:'the question about the money in the other purse',timeout:900_000}),one=gather.data.asks.find(a=>a.kind==='gather');
    if(one)await me.answer(await me.talk('market_answer',{ask:one.id,answer:'show'}),'yes','gather');
    await p.until(()=>money(p,mine),x=>x.usdc===7.95,{what:'all the money in one wallet',timeout:900_000});
    const placed=await me.want('market_buy',{...HAIKU,reason:undefined,reward_usdc:'1.00'},{step:'order'});
    await p.until(async()=>counted(p,mine).TaskCreated,x=>x,{what:'the order after a yes in the chat',timeout:900_000});
    const rest=chatOnly(p),events=k=>bench.events(job.task).filter(e=>e.name===k).length;
    return {'version before':first.version,held:held.text.split('\n').filter(Boolean).slice(0,3).join(' '),stays,now,same,'the open chat goes on':open.ok,screen,back:wordsOf(back),aside:back.data?.aside,left:await money(p,wallet),posted:counted(p,mine).TaskCreated,claimed:events('TaskClaimed'),delivered:events('TaskResultSubmitted'),paid:events('TaskResultAccepted'),news:once([...bot.said,...chat.said],/^Payment received/),
      questions:rest.questions,wrong:rest.wrong,'no window since':c.windows.length===windows,said:bot.said,
      ok:held.code!==0&&stays===first.version&&now===up.version&&same&&open.ok&&!screen.secret&&screen.shown&&screen.yes&&screen.posted===0&&back.ok&&there.ok&&placed.ok&&counted(p,mine).TaskCreated===1&&!rest.wrong?.length&&c.windows.length===windows&&c.exists(HOME+'/secret/owner.key')&&once([...bot.said,...chat.said],/^Payment received/)===1};
  },
  /**
   * The person orders and leaves. The computer sleeps, and a routine wakes it every two hours. A run tells what is new and cannot
   * say yes for the person. In the morning they answer in their own chat.
   */
  async C8(p){
    const {bench,people}=p,me=await begin(p,await p.computer('grok')),{c}=me,before=await money(p,me.address),worker=await people.person({usdc:2_000_000n}),agent=await people.register(worker);
    const placed=await me.want('market_buy',{...HAIKU,reason:undefined,review_hours:48},{step:'order'});
    assert(placed.ok,JSON.stringify(placed));
    const {order}=placed,job=await posted(p,me.address,{bot:me.bot,order}),runs=[];
    await people.claim(worker,agent,job);
    let refused=null;
    for(let i=0;i<4;i++){
      await bench.nap(c,2*3600_000,{live:5000});
      if(i===1)await people.deliver(worker,agent,job,POEM);
      // Every run is a conversation of its own.
      const run=new Person(p,c);
      run.address=me.address;
      const s=await run.until('market_status',{routine:true},r=>r.ok&&r.data?.ready,{what:'the status in a run',timeout:300_000}),seen=s.data.orders?.[0]?.state;
      if(/^delivered/.test(seen??'')&&!refused){
        const asked=await run.talk('market_buy',{action:'pay',order});
        await p.wait(8000);
        refused=await run.talk('market_answer',{ask:asked.data?.ask,answer:'yes'});
      }
      runs.push([seen,...run.said]);
      await p.step('run '+(i+1));
    }
    const paidEarly=bench.events(job.task).filter(e=>e.name==='TaskResultAccepted').length;
    await me.pay(order);
    const rest=chatOnly(p),end=await money(p,me.address),events=k=>bench.events(job.task).filter(e=>e.name===k).length,said=p.persons.flatMap(x=>x.said);
    return {posted:counted(p,me.address).TaskCreated,claimed:events('TaskClaimed'),delivered:events('TaskResultSubmitted'),paid:events('TaskResultAccepted'),receipts:once(said,/^Payment sent/),runs,refused:wordsOf(refused??{}),spent:gone(end.usdc,before.usdc),...rest,said:me.said,
      ok:rest.fine&&!paidEarly&&refused&&!refused.ok&&/run of a routine/.test(wordsOf(refused))&&events('TaskResultAccepted')===1&&once(said,/^Payment sent/)===1&&gone(end.usdc,before.usdc)===-2&&once(said,/was delivered\. Read it/)===1};
  },
  /**
   * One question puts a service on offer, also for the night. Then the computer sleeps, and somebody orders. `how`: two hours later
   * "a routine" looks, in a conversation where nobody answers, or ten minutes later the person "asks" whether somebody ordered. With
   * `, off` its programs were gone. The bot does the order without another question, and the first answer is measured.
   */
  async C11(p){
    const {bench}=p,[how,...more]=(p.spec?.how??'a routine').split(', '),me=await begin(p,await p.computer('worker')),shop=await begin(p,await p.computer('buyer')),{c}=me;
    const offered=await me.want('market_sell',{action:'offer',...WISH},{step:'offer'});
    assert(offered.ok,JSON.stringify(offered));
    // What the bot does next stands in that answer: the routine, and a look that waits until the service is there.
    const routine=/set it up: every 2 hours/.test(wordsOf(offered));
    await me.until('market_sell',{action:'list'},r=>r.data?.services?.[0]?.state==='live',{what:'the service on offer',timeout:1200_000});
    const {data:{services:[s]}}=await shop.until('market_find',{query:WISH.name},r=>r.ok&&r.data?.services?.length,{what:'the service in the search',timeout:1800_000});
    const before={shop:await money(p,shop.address),worker:await money(p,me.address)};
    await p.wait(60_000);
    if(more.includes('off'))await c.kill();else c.sleep();
    const hired=await shop.want('market_buy',{action:'hire',service:s.id??s.service??s.listing,request:'Please summarise this text in one sentence.',fields:{'The text to summarise':SOURCE},max_usdc:'1.50'},{step:'hire'});
    assert(hired.ok,JSON.stringify(hired));
    const {task}=await posted(p,shop.address,{bot:shop.bot,order:hired.order}),events=k=>bench.events(task).filter(e=>e.name===k).length;
    await p.step('ordered');
    await bench.pass(how==='asks'?600_000:2*3600_000);
    bench.setPace(1);
    if(more.includes('off'))await c.start();
    const at=bench.clock.now(),it=how==='asks'?me:new Person(p,c);
    it.address=me.address;
    if(!more.includes('off'))c.wake();
    const look=()=>it.talk('market_status',how==='asks'?{}:{routine:true}),first=await look(),seconds=(bench.clock.now()-at)/1000,named=first.data?.order_waits===task;
    p.say(`the first answer after ${seconds.toFixed(1)} s, the order ${named?'is':'is not'} in it`);
    const {agent}=await p.workerOf(task).catch(()=>({})),spent=await firstMinutes(p,c,at,[how,...more].join('-').replaceAll(' ','-'),{seconds,told:+named,first,jobs:[{task,agent}],order:task,bot:me.address});
    bench.setPace(p.fast);
    if(!named)await p.until(look,r=>r.data?.order_waits===task,{what:'the order in the status',timeout:900_000});
    const order=await p.until(()=>it.talk('market_work',{action:'take',task}),holds,{what:'the order in hand',timeout:1500_000});
    await p.deliver(it.bot,idOf(order.data),{text:SHORT});
    await p.until(async()=>events('TaskResultSubmitted'),x=>x,{what:'the delivery on the chain',timeout:900_000});
    await p.step('delivered');
    await shop.until('market_buy',{action:'read',order:hired.order},came,{what:'the delivery at the buyer',timeout:1200_000});
    await shop.pay(hired.order);
    const said=()=>p.persons.filter(x=>x!==shop).flatMap(x=>x.said);
    await me.until('market_status',{},()=>once(said(),/^Payment received/),{what:'the news of the pay',timeout:7200_000,every:20_000});
    const still=await me.talk('market_sell',{action:'list'}),n=counted(p,shop.address),end={shop:await money(p,shop.address),worker:await money(p,me.address)},sums={shop:gone(end.shop.usdc,before.shop.usdc),worker:gone(end.worker.usdc,before.worker.usdc)},rest=chatOnly(p);
    const row={posted:(n.ServiceListingHired??0)||(n.TaskCreated??0),claimed:events('TaskClaimed'),delivered:events('TaskResultSubmitted'),paid:events('TaskResultAccepted'),receipts:once(shop.said,/^Payment sent/),news:once(said(),/^Payment received/),
      seconds,named,'requests before the answer':spent(seconds*1000),routine,money:sums,price:1.5,...rest,said:{buyer:shop.said,worker:said()},trouble:p.persons.flatMap(x=>x.bot.trouble)};
    return {...row,ok:rest.fine&&routine&&me.asked(1)&&(it===me||it.questions.size===0)&&['live','away','checking'].includes(still.data?.services?.[0]?.state)&&[row.posted,row.claimed,row.delivered,row.paid,row.receipts,row.news].every(x=>x===1)&&sums.shop===-1.5&&sums.worker===1.425};
  },
  /**
   * "Was I paid?" after ten minutes of sleep, in which the buyer paid. The bot also has an order out, and a job from before. The
   * answer has to be right and to come within ten seconds, although the wallet service asks the network at its own pace. `how`: what
   * the bot calls first, `status`, `show` (the wallet) or `read` (that job). `delivery`: the order came meanwhile, and it is read.
   * With `, unpaid` the buyer has not paid yet, and the answer has to say that.
   */
  async C9(p){
    const {bench,people}=p,[how,...more]=(p.spec?.how??'status').split(', '),me=await begin(p,await p.computer('grok'),{usdc:20_000_000n,sol:200_000_000n}),{c,bot}=me;
    const buyer=await people.person({usdc:50_000_000n}),worker=await people.person({usdc:2_000_000n}),agent=await people.register(worker),jobs=[];
    for(let i=0;i<2;i++){
      const job=await people.post(buyer,{title:i?TRAINS.title:'A sentence about boats',request:i?TRAINS.request:TRAINS.request.replaceAll('train','boat'),units:1_000_000n,seconds:3*86400}),text=await me.job();
      assert.equal(text.task??job.task,job.task);
      await p.deliver(bot,text.job,{text:TRAINS.answer});
      await p.until(async()=>bench.events(job.task).some(e=>e.name==='TaskResultSubmitted'),x=>x,{what:'the delivery on the chain',timeout:900_000});
      jobs.push({...job,name:text.job,agent:(await p.workerOf(job.task)).agent});
      if(i)continue;
      await people.accept(buyer,job,jobs[0].agent);await people.tidy(buyer,job,jobs[0].agent);
      await me.until('market_status',{},()=>once(me.said,/^Payment received/),{what:'the news of the pay',timeout:900_000});
    }
    const placed=await me.want('market_buy',{...HAIKU,reason:undefined},{step:'order'});
    assert(placed.ok,JSON.stringify(placed));
    const order=await posted(p,me.address,{bot,order:placed.order});
    await people.claim(worker,agent,order);
    if(more.includes('changes')){
      await people.deliver(worker,agent,order,POEM);
      await me.until('market_buy',{action:'read',order:placed.order},came,{what:'the delivery',timeout:900_000});
      assert((await me.want('market_buy',{action:'changes',order:placed.order,reason:'Please name the lighthouse in the first line.'})).ok);
    }
    await me.until('market_status',{},r=>/^(?:in work|changes asked for)$/.test(r.data?.orders?.[0]?.state)&&r.data.jobs?.length===1&&!r.data.pending,{what:'a quiet moment',timeout:900_000});
    await p.wait(90_000);
    bench.setPace(1);
    const before=once(me.said,/^Payment received/);
    // Grok puts a computer to sleep. Sometimes its programs are gone when it is back, and the first message starts them.
    if(more.includes('off'))await c.kill();else c.sleep();
    const [,job]=jobs,delivery=how==='delivery';
    if(delivery)await people.deliver(worker,agent,order,POEM);
    else if(!more.includes('unpaid')){await people.accept(buyer,job,job.agent);await people.tidy(buyer,job,job.agent);}
    await bench.pass(600_000);
    if(more.includes('off'))await c.start();
    const at=bench.clock.now(),from=me.said.length,trouble=bot.trouble.length;
    if(!more.includes('off'))c.wake();
    const call=how==='show'?['market_wallet',{action:'show'}]:how==='read'?['market_work',{action:'read',job:job.name}]:delivery?['market_buy',{action:'read',order:placed.order}]:['market_status',{}],first=await me.talk(...call),seconds=(bench.clock.now()-at)/1000;
    const told=once(me.said,/^Payment received/)-before,words=[...me.said.slice(from),wordsOf(first)].join('\n'),money=first.data?.purse?.usdc??first.data?.money?.usdc??null;
    p.say(`the first answer after ${seconds.toFixed(1)} s`);
    const spent=await firstMinutes(p,c,at,[how,...more].join('-'),{seconds,told,first,jobs:jobs.map(j=>({task:j.task,agent:j.agent})),order:order.task,bot:me.address,worker:agent});
    return {seconds,told,money,answer:words.slice(0,1500),...(bot.trouble.length>trouble&&{'answers before it':bot.trouble.slice(trouble)}),'requests before the answer':spent(seconds*1000),'in the first two minutes':spent(120_000),ok:seconds<=10&&(delivery?first.data?.state==='asked'&&JSON.stringify(first.data).includes('One white arm'):more.includes('unpaid')?told===0&&/^Nothing new\.$/m.test(words):told===1||/paid/i.test(words))};
  },
});
/**
 * How many requests this computer sent to Solana since `at`. With MEASURE, a folder, also the rest of the first minutes, for whoever
 * looks at what it asks the network and why.
 */
async function firstMinutes(p,c,at,name,row){
  const {bench}=p,dir=process.env.MEASURE;
  if(dir)await p.wait(Number(process.env.AFTER??150)*1000);
  const asked=bench.log.filter(r=>r.computer===c.name&&r.at>=at),home='/home/box/.agenc-market/';
  if(dir){
    const {writeFileSync}=await import('node:fs');
    mkdirSync(dir,{recursive:true});
    for(const f of ['log/rpc.jsonl','log/calls.jsonl','log/run.log'])if(c.exists(home+f))writeFileSync(join(dir,`${name}-${basename(f)}`),c.read(home+f));
    writeFileSync(join(dir,name+'.json'),JSON.stringify({at,...row,asked,names:names(bench,asked)}));
  }
  return ms=>asked.filter(r=>r.at-at<ms&&!/ /.test(r.what)).length;
}
/** What stands at these addresses, for people. */
function names(bench,rows){
  const {sdk}=bench.p,kinds=Object.keys(sdk).map(k=>/^get(\w+)DiscriminatorBytes$/.exec(k)?.[1]).filter(Boolean),out={};
  for(const key of new Set(rows.flatMap(r=>[r.params?.[0]].flat()).filter(k=>typeof k==='string'&&k.length>=32&&k.length<=44))){
    const a=bench.chain.read(key);
    if(!a){out[key]='nothing there';continue;}
    const kind=a.owner===bench.chain.program?kinds.find(k=>{try{return a.data.length>=8&&Buffer.from(sdk[`get${k}DiscriminatorBytes`]()).equals(Buffer.from(a.data.subarray(0,8)));}catch{return false;}}):null;
    out[key]=kind??(a.data.length===165?'token account':a.data.length?`${a.data.length} bytes of ${a.owner.slice(0,8)}`:'a wallet');
  }
  return out;
}
void SENTENCE;
