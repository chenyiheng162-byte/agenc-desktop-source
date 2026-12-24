// The journeys of the contract, as a person and a bot live them on a bench computer. A journey says where it is with
// `p.step(name)`. There a fault may strike. At its end it says what the chain, the purses and the chat show.
import assert from 'node:assert/strict';
import {PASSPHRASE} from './hands.mjs';
import {LIMITS} from './place.mjs';
import {J12cut} from './restore.mjs';

export const HAIKU={action:'post',title:'Haiku about a lighthouse',request:'Write a haiku about a lighthouse at night. Three lines, in English.',
  deliver:'Three lines as text.',reward_usdc:'2.00',deliver_hours:24,review_hours:24,checks:['Three lines'],reason:'You asked for a poem.'};
export const POEM='Night leans on the glass.\nOne white arm counts the dark waves.\nBoats fold into sleep.';
export const TRAINS={title:'One sentence about trains',request:'Write one friendly English sentence about trains, 10 to 20 words. End with a period.',
  answer:'Trains carry sleepy people and warm bread through the quiet night until the city wakes up again.'};
export const SERVICE={name:'Short summary',summary:'A text of yours in one clear sentence.',price_usdc:'1.50',delivery_hours:1,needs:['The text to summarise'],gives:['One sentence that says what matters'],
  category:'research',reason:'You asked for a small service.'};
export const once=(list,pattern)=>list.filter(t=>pattern.test(t)).length;
/** The money of an order is back. Before that a chat can hear that it comes back by itself, as soon as the time of the order is over. */
export const CAME_BACK=/^Money back: /;

/** What somebody's wallet did on the marketplace, counted on the chain. */
export function counted(p,address,role='creator'){
  const {bench}=p,{sdk}=bench.p,n={};
  const tasks=new Set();
  for(const row of bench.chain.order)if(row.err===null)for(const e of sdk.parseAgencCoordinationEvents(row.logs)){
    if(e.eventName==='TaskCreated'&&e.data.creator===address)tasks.add(Buffer.from(e.data.taskId).toString('hex'));
  }
  for(const row of bench.chain.byKey.get(address)??[])if(row.err===null&&row.open.m.staticAccounts[0]===address)
    for(const e of sdk.parseAgencCoordinationEvents(row.logs))n[e.eventName]=(n[e.eventName]??0)+1;
  void role;
  return n;
}
/**
 * The newest job somebody posted, once its text can be read. With `bot` the chat goes on asking meanwhile: after a restart
 * nothing runs on a Grok computer before somebody uses it. Null when the order was called off and the money came back.
 */
export async function posted(p,creator,{bot,order}={}){
  const {bench}=p,{sdk}=bench.p;
  let over=false;
  const found=await p.until(async()=>{
    for(const row of [...bench.chain.order].reverse()){
      if(row.err!==null||!sdk.parseAgencCoordinationEvents(row.logs).some(e=>e.eventName==='TaskJobSpecSet'&&e.data.creator===creator))continue;
      const e=sdk.parseAgencCoordinationEvents(row.logs).find(x=>x.eventName==='TaskJobSpecSet');
      return {task:e.data.task,specHash:Buffer.from(e.data.jobSpecHash).toString('hex')};
    }
    if(bot&&order){const r=await bot.tool('market_buy',{action:'read',order});over=['refunded','failed','cancelled'].includes(r.data?.state);if(over)p.say('the order: '+JSON.stringify(r).slice(0,400));}
    return over;
  },x=>x,{what:'the posted job on the chain',timeout:1200_000,...(bot&&{every:15_000})});
  return over?null:found;
}

/** An order as the chat gives it. An answer that got lost is looked up in the list, as the tool asks for. */
export async function ordered(p,bot,wish){
  const first=await bot.tool('market_buy',wish);
  p.say('ordered: '+JSON.stringify(first).slice(0,300));
  assert(first.ok||first.error==='unknown_outcome',JSON.stringify(first));
  if(first.data?.order)return first.data.order;
  return (await bot.until('market_buy',{action:'list'},r=>r.data?.orders?.length,{what:'the order in the list'})).data.orders[0].order;
}
/** The owner says yes to paying, and once more when that did not get through, until the receipt is there. */
export async function paying(p,c,bot){
  const receipt=()=>once(bot.said,/^Payment sent/),end=p.bench.lived()+2400_000;
  let yes=0,again=0,s;
  while(!receipt()){
    s=await bot.tool('market_status');
    if(receipt())break;
    if(s.data?.asks?.some(a=>a.kind==='pay')){await p.decide(c,'Pay');if(++yes===1)await p.step('paid');continue;}
    // "It did not go through. Nothing was sent." The bot asks for it again, as it was told to.
    const failed=once(bot.said,/did not go through/);
    if(failed>again){
      again=failed;
      const {orders}=(await bot.tool('market_buy',{action:'list'})).data,order=orders.find(o=>o.state==='delivered');
      if(order)p.say('asks again: '+JSON.stringify(await bot.tool('market_buy',{action:'pay',order:order.order})).slice(0,200));
      continue;
    }
    if(p.bench.lived()>end)throw Error(`No receipt after ${yes} yes of the owner, and nobody asks again. Said: ${JSON.stringify(bot.said.slice(-4))}. Last answer: ${s.text}`);
    await p.wait(5000);
  }
  return yes;
}

export const JOURNEYS={
  'J12-cut':J12cut,
  /**
   * Set up on the owner's screen, whatever happens at any prompt: there is one wallet at the end, its owner has seen it,
   * and nobody is asked to set up a second one.
   */
  async J1(p){
    const c=await p.computer('grok'),{owner}=c;
    let made=null,rounds=0;
    await p.again(c,async()=>{
      rounds++;
      await owner.open();
      await p.step('first page');
      const page=await owner.front();
      if(page==='new')made=await owner.makeWallet(undefined,{step:p.step});
      else if(page==='check'){p.say('the screen wants to see the passphrase once more');await owner.pick('Type the passphrase');await owner.see('Passphrase:');await owner.enter(PASSPHRASE);made=await owner.saved();}
      else if(page==='ready')made=await owner.saved();
      await p.step('saved');
      await owner.home();
    },()=>false,8);
    // Opened again: the wallet is there, no second setup.
    await owner.close().catch(()=>{});
    await owner.open();
    const again=await owner.front();
    const bot=p.bot(c),s=await bot.until('market_status',{},r=>r.data?.ready,{what:'a wallet that is ready'}),config=JSON.parse(c.read('/home/box/.agenc-market/config.json'));
    const wallets=c.list('/home/box/.agenc-market').filter(n=>/^(?:old|wallet)/.test(n));
    // The words of the first page have the address of the wallet that is there, or none was seen because the window was gone.
    return {rounds,ready:s.data.ready,second:again,wallets,seen:made?made.wallet===config.owner&&made.bot===config.bot:null,
      ok:s.data.setup&&s.data.ready&&again==='home'&&(made===null||(made.wallet===config.owner&&made.bot===config.bot))};
  },
  /** A job is posted inside the limits, done by somebody else, paid after the owner's yes, one receipt. */
  async J7(p){
    // `how`: "pays alone", when the limits allow the bot to pay for a delivery without asking.
    const alone=p.spec?.how==='pays alone',c=await p.ready('grok',{limits:alone?'alone':'buy'}),bot=p.bot(c),{people}=p,me=c.wallets.bot;
    const worker=await people.person({usdc:2_000_000n}),agent=await people.register(worker);
    await p.step('before the order');
    const order=await ordered(p,bot,HAIKU);
    const before=8_000_000n;
    await p.step('ordered');
    if(p.spec?.what==='replaced older'&&p.spec.at==='land TaskCreated'){
      // The records are older than the order, and it is not public yet. It has to be found, and the person can call it off.
      const {data}=await bot.until('market_buy',{action:'list'},r=>r.ok&&r.data?.orders?.length,{what:'the order that the older folder does not know',timeout:1200_000,every:15_000});
      p.say('found: '+JSON.stringify(data.orders).slice(0,400));
      const seen=await bot.tool('market_status');
      p.say('status: '+(seen.text??seen.message));
      const r=await bot.tool('market_buy',{action:'cancel',order:data.orders[0].order});
      p.say('cancel: '+JSON.stringify(r).slice(0,300));
      await p.until(async()=>Number(await p.bench.chain.usdcOf(me)-before)/1e6,x=>x===0,{what:'the money back',timeout:900_000});
      await p.wait(60_000);await bot.tool('market_status');
      const n=counted(p,me),purse=Number(await p.bench.chain.usdcOf(me))/1e6;
      return {posted:n.TaskCreated??0,paid:0,refunded:true,purse,limits:seen.data?.limits?.state,held:seen.data?.purse?.heldUsdc,said:bot.said,ok:n.TaskCreated===1&&purse===8&&seen.data?.purse?.heldUsdc==='2.00 USDC'&&seen.data?.limits?.state!=='on'};
    }
    const job=await posted(p,me,{bot,order});
    if(!job){
      // It could not be made public in time. Then the price has to be back, and the chat has to know.
      await p.until(async()=>Number(await p.bench.chain.usdcOf(me)-before)/1e6,x=>x===0,{what:'the money back',timeout:900_000});
      await bot.until('market_status',{},()=>bot.said.length,{what:'a word about it',timeout:900_000});
      const n=counted(p,me),purse=Number(await p.bench.chain.usdcOf(me))/1e6;
      return {posted:n.TaskCreated??0,paid:0,refunded:true,purse,said:bot.said,ok:(n.TaskCreated??0)<=1&&purse===8&&bot.said.length===1};
    }
    await p.step('open');
    await people.claim(worker,agent,job);
    await p.step('taken');
    await people.deliver(worker,agent,job,POEM);
    await p.step('delivered');
    await bot.until('market_buy',{action:'read',order},r=>(r.data?.state==='delivered'||r.data?.delivery),{what:'the delivery',timeout:900_000});
    let yes=0;
    if(alone){
      const r=await bot.tool('market_buy',{action:'pay',order});
      p.say('pays: '+JSON.stringify(r).slice(0,300));
      await bot.until('market_status',{},()=>once(bot.said,/^Payment sent/),{what:'the receipt',timeout:900_000});
    }else yes=await paying(p,c,bot);
    // Nothing is said a second time, also not to another chat.
    const other=p.bot(c);
    await other.tool('market_status');await p.wait(60_000);await other.tool('market_status');await bot.tool('market_status');
    const all=[...bot.said,...other.said],n=counted(p,me);
    return {posted:n.TaskCreated??0,paid:n.TaskResultAccepted??0,...(yes>1&&{yes}),receipts:once(all,/^Payment sent/),delivered_said:once(all,/was delivered\. Read it/),
      worker:Number(await p.bench.chain.usdcOf(worker.address))/1e6,said:all,
      ok:n.TaskCreated===1&&n.TaskResultAccepted===1&&once(all,/^Payment sent/)===1&&once(all,/was delivered\. Read it/)<=1};
  },
  /** Limits, registration, a job of somebody else: taken once, read only after the claim, delivered once, paid, told once. */
  async J3(p){
    const c=await p.ready('grok',{limits:'work'}),bot=p.bot(c),{people,bench}=p,me=c.wallets.bot;
    const buyer=await people.person({usdc:5_000_000n});
    await p.registered(c,bot);
    await p.step('registered');
    const before=await bench.chain.usdcOf(me);
    // `how`: the buyer pays and tidies up at once, as an AgenC wallet does; pays and leaves; or never comes back, and
    // the review time runs out while the bot's computer sleeps. Or: somebody is faster, the limits end in the middle.
    const how=p.spec?.how??'pays and tidies';
    const post=()=>people.post(buyer,{title:TRAINS.title,request:TRAINS.request,units:1_000_000n,seconds:3*86400});
    // The limits last a day. This job is taken in their last minutes and handed in after them.
    const left=how==='limits end'?(await bot.tool('market_status')).data.limits.limits.until-bench.clock.now():null;
    if(left)await bench.pass(left-7*60_000);
    let job=await post();
    await p.step('a job is open');
    let lost=0;
    if(how==='somebody is faster'){
      const rival=await people.person({usdc:2_000_000n}),agent=await people.register(rival),first=job;
      p.fast_rival=p.before('TaskClaimed',async()=>{await people.claim(rival,agent,first);lost++;p.say('somebody else has the first job');job=await post();});
    }
    const text=await p.nextJob(bot);
    await p.step('has the text');
    if(how==='limits end'){
      await bench.pass(9*60_000);
      const {data}=await bot.until('market_status',{},r=>r.data?.limits?.state==='ended',{what:'the end of the limits'});
      p.say('the limits are over: '+JSON.stringify(data.limits).slice(0,200));
    }
    await p.deliver(bot,text.job,{text:TRAINS.answer});
    await p.step('handed in');
    await p.until(async()=>bench.events(job.task).some(e=>e.name==='TaskResultSubmitted'),x=>x,{what:'the delivery on the chain',timeout:900_000});
    await p.step('delivered');
    const {agent}=await p.workerOf(job.task);
    if(how==='never comes back')await bench.nap(c,86400_000+1800_000);
    else await people.accept(buyer,job,agent);
    if(!['never comes back','pays and leaves'].includes(how))await people.tidy(buyer,job,agent);
    await p.step('paid');
    await bot.until('market_status',{},()=>once(bot.said,/^\+|Payment received|was paid/),{what:'the news of the pay',timeout:900_000});
    const other=p.bot(c);
    await other.tool('market_status');await p.wait(60_000);await other.tool('market_status');await bot.tool('market_status');
    const all=[...bot.said,...other.said],e=bench.events(job.task).map(x=>x.name),n=k=>e.filter(x=>x===k).length;
    const gain=Number(await bench.chain.usdcOf(me)-before)/1e6,news=once(all,/0\.95 USDC/);
    const mine=counted(p,me);
    return {claimed:mine.TaskClaimed??0,delivered:n('TaskResultSubmitted'),paid:n('TaskResultAccepted'),gain,news,said:all,trouble:bot.trouble,...(bot.later&&{later:bot.later}),...(lost&&{lost}),
      ok:(mine.TaskClaimed??0)===1&&n('TaskClaimed')===1&&n('TaskResultSubmitted')===1&&n('TaskResultAccepted')===1&&gain===0.95&&news===1};
  },
  /** Two computers: the bot on one posts a job, the bot on the other does it, the owner pays, both read of the pay once. */
  async J15(p){
    const {bench}=p;
    const [shop,worker]=[await p.ready('buyer',{who:'a',limits:'buy'}),await p.ready('worker',{who:'b',limits:'work'})];
    const buyer=p.bot(shop),bot=p.bot(worker),me=shop.wallets.bot,you=worker.wallets.bot;
    await p.registered(worker,bot);
    const before={shop:await bench.chain.usdcOf(me),worker:await bench.chain.usdcOf(you)};
    let task=null,again=0;
    const events=n=>task?bench.events(task).filter(e=>e.name===n).length:0;
    const buying=async()=>{
      await p.step('before the order');
      const wish={...HAIKU,title:TRAINS.title,request:TRAINS.request,deliver:'One sentence as text.',reward_usdc:'1.00',checks:['One sentence']};
      let order=await ordered(p,buyer,wish),job;
      await p.step('ordered');
      // An order that could not be made public in time was called off and its money is back. The person orders again.
      while(!(job=await posted(p,me,{bot:buyer,order}))){
        assert(++again<3,'The order was called off twice.');
        await p.until(async()=>Number(await bench.chain.usdcOf(me)-before.shop),x=>x===0,{what:'the money back',timeout:900_000});
        order=await ordered(p,buyer,wish);
      }
      ({task}=job);
      await p.step('open');
      await buyer.until('market_buy',{action:'read',order},r=>(r.data?.state==='delivered'||r.data?.delivery),{what:'the delivery at the buyer',timeout:3600_000});
      await p.step('buyer has read it');
      await paying(p,shop,buyer);
    };
    const working=async()=>{
      await p.until(async()=>task&&events('TaskJobSpecSet'),x=>x,{what:'a job on the marketplace',timeout:3600_000});
      const text=await p.nextJob(bot,3600_000);
      await p.step('has the text');
      await p.deliver(bot,text.job,{text:TRAINS.answer});
      await p.step('handed in');
      await p.until(async()=>events('TaskResultSubmitted'),x=>x,{what:'the delivery on the chain',timeout:1800_000});
      await bot.until('market_status',{},()=>once(bot.said,/^Payment received/),{what:'the news of the pay at the worker',timeout:6*3600_000,every:20_000});
    };
    await Promise.all([buying(),working()]);
    const [fresh,other]=[p.bot(shop),p.bot(worker)];
    await p.wait(90_000);
    for(const b of [fresh,buyer,other,bot])await b.tool('market_status');
    const said={buyer:[...buyer.said,...fresh.said],worker:[...bot.said,...other.said]},n=counted(p,me);
    const money={shop:Number(await bench.chain.usdcOf(me)-before.shop)/1e6,worker:Number(await bench.chain.usdcOf(you)-before.worker)/1e6};
    // An order that was called off counts apart: its money came back before the next one went out.
    const row={posted:(n.TaskCreated??0)-again,...(again&&{'called off':again}),claimed:events('TaskClaimed'),delivered:events('TaskResultSubmitted'),paid:events('TaskResultAccepted'),
      receipts:once(said.buyer,/^Payment sent/),news:once(said.worker,/^Payment received/),money,said,trouble:[...buyer.trouble,...bot.trouble]};
    return {...row,ok:[row.posted,row.claimed,row.delivered,row.paid,row.receipts,row.news].every(x=>x===1)&&money.shop===-1&&money.worker===0.95};
  },
  /**
   * A service: offered after a yes, found and hired from another computer, done, paid, paused, taken off for good.
   * The provider's bot keeps asking for work, only then its service is on offer.
   */
  async J8(p){
    const {bench}=p,shop=await p.ready('buyer',{who:'a',limits:p.spec?.limits??'buy'}),worker=await p.ready('worker',{who:'b',limits:'work'});
    const buyer=p.bot(shop),bot=p.bot(worker),me=shop.wallets.bot,you=worker.wallets.bot;
    await p.registered(worker,bot);
    const offered=await bot.tool('market_sell',{action:'offer',...SERVICE});
    p.say('offered: '+JSON.stringify(offered).slice(0,300));
    assert(offered.ok,JSON.stringify(offered));
    await p.decide(worker,'Offer');
    await p.step('offered');
    // The provider waits for orders all the time, as its bot was told to.
    let order=null,stop=false,waiting=0;
    const wait=(async()=>{while(!stop&&!order){const r=await bot.tool('market_work',{action:'next',wait_seconds:30},{once:true});waiting++;
      if(r.ok&&r.data?.job&&(r.data.text||r.data.about))order={...r.data,job:typeof r.data.job==='string'?r.data.job:r.data.job.job};else await p.wait(2000);}})();
    const found=await buyer.until('market_find',{query:SERVICE.name},r=>r.ok&&r.data?.services?.length,{what:'the service in the search',timeout:900_000});
    const service=found.data.services[0];
    p.say('found: '+JSON.stringify(service).slice(0,400));
    await p.step('found');
    const before={shop:await bench.chain.usdcOf(me),worker:await bench.chain.usdcOf(you)};
    const hire=async service=>{
      const r=await buyer.tool('market_buy',{action:'hire',service:service.id??service.service??service.listing,request:'Please summarise this: the train was late, the coffee was warm, nobody minded.',
        fields:{'The text to summarise':'The train was late, the coffee was warm, nobody minded.'},max_usdc:'1.50',reason:'You asked for a summary.'});
      p.say('hired: '+JSON.stringify(r).slice(0,400));
      assert(r.ok||r.error==='unknown_outcome',JSON.stringify(r));
      return r;
    };
    let hired=await hire(service);
    await p.step('hired');
    let task=null,refused=0,job;
    const events=n=>task?bench.events(task).filter(e=>e.name===n).length:0;
    // The service can go off offer in the moment of the order. Then the chat hears it, and orders again once it is back.
    while(!(job=await posted(p,me,{bot:buyer,order:hired.data?.order}))){
      assert(++refused<3,'The service was never ordered.');
      const again=await buyer.until('market_find',{query:SERVICE.name},r=>r.ok&&r.data?.services?.length,{what:'the service in the search again',timeout:1800_000});
      hired=await hire(again.data.services[0]);
    }
    ({task}=job);
    // The service promises its work within an hour. A provider that slept longer finds nothing any more, and the buyer has the money back.
    const id=hired.data?.order??(await buyer.tool('market_buy',{action:'list'})).data.orders[0].order;
    const came=await p.until(async()=>order??((await buyer.tool('market_buy',{action:'read',order:id})).data?.state==='refunded'&&'too late'),x=>x,{what:'the order at the provider',timeout:3*3600_000,every:15_000});
    if(came==='too late'){
      stop=true;await wait;
      await p.wait(60_000);await buyer.tool('market_status');
      const n=counted(p,me),back=Number(await bench.chain.usdcOf(me)-before.shop)/1e6,told=once(buyer.said,CAME_BACK);
      return {posted:n.ServiceListingHired??0,claimed:events('TaskClaimed'),refunded:true,money:{shop:back},told,said:{buyer:buyer.said,worker:bot.said},price:1.5,ok:back===0&&told===1&&events('TaskClaimed')===0};
    }
    await wait;
    await p.step('order at the provider');
    await p.deliver(bot,order.job,{text:'A late train, warm coffee and nobody in a hurry.'});
    await p.until(async()=>events('TaskResultSubmitted'),x=>x,{what:'the delivery on the chain',timeout:900_000});
    await p.step('delivered');
    await buyer.until('market_buy',{action:'read',order:id},r=>(r.data?.state==='delivered'||r.data?.delivery),{what:'the delivery at the buyer',timeout:1200_000});
    await buyer.until('market_status',{},r=>r.data?.asks?.some(a=>a.kind==='pay'),{what:'the request to pay'});
    await p.decide(shop,'Pay');
    await p.step('paid');
    await buyer.until('market_status',{},()=>once(buyer.said,/^Payment sent/),{what:'the receipt',timeout:900_000});
    await bot.until('market_status',{},()=>once(bot.said,/^Payment received/),{what:'the news of the pay',timeout:7200_000,every:20_000});
    // Off offer: at once and without a yes. For good: with one.
    const paused=await bot.tool('market_sell',{action:'pause',service:SERVICE.name});
    const gone=await buyer.until('market_find',{query:SERVICE.name},r=>r.ok&&!r.data?.services?.length,{what:'the search without it',timeout:900_000});
    const retire=await bot.tool('market_sell',{action:'retire',service:SERVICE.name,reason:'The season is over.'});
    p.say('retire: '+JSON.stringify(retire).slice(0,200));
    await p.decide(worker,'Take the service');
    const last=await bot.until('market_sell',{action:'list'},r=>r.ok&&!r.data?.services?.length,{what:'the empty list of services',timeout:600_000});
    void gone;void last;
    const n=counted(p,me),money={shop:Number(await bench.chain.usdcOf(me)-before.shop)/1e6,worker:Number(await bench.chain.usdcOf(you)-before.worker)/1e6};
    const row={posted:(n.ServiceListingHired??0)||(n.TaskCreated??0),...(refused&&{refused}),claimed:events('TaskClaimed'),delivered:events('TaskResultSubmitted'),paid:events('TaskResultAccepted'),paused:paused.ok,
      receipts:once(buyer.said,/^Payment sent/),news:once(bot.said,/^Payment received/),money,said:{buyer:buyer.said,worker:bot.said},events:n,trouble:[...buyer.trouble,...bot.trouble]};
    return {...row,price:1.5,ok:[row.posted,row.claimed,row.delivered,row.paid,row.receipts,row.news].every(x=>x===1)&&money.shop===-1.5};
  },
  /**
   * Two buyers at one service, one after the other, on three computers, while a job that pays twice as much is open for
   * anybody. The provider's bot does the two orders and takes nothing else, and each buyer pays once. A fault strikes at
   * the second order. `how` "slow marketplace": the provider's computer waits three seconds for each look at the marketplace.
   */
  async J16(p){
    const {bench,people}=p,{chain}=bench,{sdk}=bench.p;
    const worker=await p.ready('worker',{who:'b',limits:'work'}),shops=[await p.ready('buyer',{who:'a',limits:'buy'}),await p.ready('buyer2',{who:'c',limits:'buy'})];
    const bot=p.bot(worker),you=worker.wallets.bot;
    await p.registered(worker,bot);
    const poster=await people.person({usdc:10_000_000n}),open=await people.post(poster,{title:'One bird of the coast',request:'Name one bird of the coast in one word.',units:3_000_000n,seconds:3*86400});
    const offered=await bot.tool('market_sell',{action:'offer',...SERVICE});
    assert(offered.ok,JSON.stringify(offered));
    p.armed=false;
    await p.decide(worker,'Offer');
    if(p.spec?.how==='slow marketplace')bench.fault({computer:'worker',times:1e9,when:r=>r.rpc?/^get(Program|Multiple|Account)/.test(r.rpc):/listings|tasks/.test(r.url),before:()=>p.wait(3000)});
    const start=await chain.usdcOf(you),rows=[],wrong=[];
    /** Every job this provider ever took. */
    const claims=()=>(chain.byKey.get(you)??[]).filter(r=>r.err===null&&r.open.m.staticAccounts[0]===you).flatMap(r=>sdk.parseAgencCoordinationEvents(r.logs)).filter(e=>e.eventName==='TaskClaimed').map(e=>e.data.task);
    for(const [i,shop] of shops.entries()){
      const buyer=p.bot(shop),me=shop.wallets.bot,before=await chain.usdcOf(me),text=['A late train, warm coffee and nobody in a hurry.','Rain on the roof, and the soup was ready in time.'][i];
      const source=['The train was late, the coffee was warm, nobody minded.','It rained all day on the roof, but the soup was ready when they came home.'][i];
      if(i===1){await p.step('between the buyers');p.armed=true;}
      let order=null;
      const wait=(async()=>{while(!order){
        const r=await bot.tool('market_work',{action:'wait',wait_seconds:30},{once:true});
        if(r.ok&&r.data?.job&&(r.data.text||r.data.about))order={...r.data,job:typeof r.data.job==='string'?r.data.job:r.data.job.job};
        else{if(/action next/i.test(r.text??r.message??''))wrong.push(r.text??r.message);await p.wait(2000);}
      }})();
      const found=await buyer.until('market_find',{query:SERVICE.name},r=>r.ok&&r.data?.services?.length,{what:'the service in the search',timeout:1800_000});
      const service=found.data.services[0];
      const hired=await buyer.tool('market_buy',{action:'hire',service:service.id??service.service??service.listing,request:'Please summarise the text in one sentence.',fields:{'The text to summarise':source},max_usdc:'1.50',reason:'You asked for a summary.'});
      p.say(`buyer ${i+1} hired: `+JSON.stringify(hired).slice(0,300));
      assert(hired.ok||hired.error==='unknown_outcome',JSON.stringify(hired));
      const {task}=await posted(p,me),events=n=>bench.events(task).filter(e=>e.name===n).length;
      await p.until(async()=>order,x=>x,{what:'the order at the provider',timeout:2400_000});
      await wait;
      if(order.task!==task)wrong.push(`buyer ${i+1} ordered ${task}, the bot has ${order.task}`);
      await p.deliver(bot,order.job,{text});
      await p.until(async()=>events('TaskResultSubmitted'),x=>x,{what:'the delivery on the chain',timeout:900_000});
      const id=hired.data?.order??(await buyer.tool('market_buy',{action:'list'})).data.orders[0].order;
      const read=await buyer.until('market_buy',{action:'read',order:id},r=>(r.data?.state==='delivered'||r.data?.delivery),{what:'the delivery at the buyer',timeout:1200_000});
      if(!JSON.stringify(read.data).includes(text))wrong.push(`buyer ${i+1} reads something else`);
      await paying(p,shop,buyer);
      await bot.until('market_status',{},()=>once(bot.said,/^Payment received/)>i,{what:'the news of the pay',timeout:7200_000,every:20_000});
      rows.push({task,posted:(counted(p,me).ServiceListingHired??0)||(counted(p,me).TaskCreated??0),claimed:events('TaskClaimed'),delivered:events('TaskResultSubmitted'),paid:events('TaskResultAccepted'),
        receipts:once(buyer.said,/^Payment sent/),shop:Number(await chain.usdcOf(me)-before)/1e6});
    }
    await p.wait(60_000);
    await bot.tool('market_status');
    // For the table: the count of the two orders that is furthest from one.
    const all=k=>rows.map(r=>r[k]).sort((a,b)=>Math.abs(b-1)-Math.abs(a-1))[0],taken=claims(),money={shop:Math.min(...rows.map(r=>r.shop)),worker:Number(await chain.usdcOf(you)-start)/1e6};
    // Whoever wants other work still gets it: the job for anybody was there and fitted all the time.
    const other=await p.nextJob(bot,900_000);
    const row={posted:all('posted'),claimed:all('claimed'),delivered:all('delivered'),paid:all('paid'),receipts:all('receipts'),news:once(bot.said,/^Payment received/)/2,money,orders:rows,taken:taken.length,wrong,said:{worker:bot.said},trouble:bot.trouble.slice(0,12)};
    return {...row,price:1.5,ok:[row.posted,row.claimed,row.delivered,row.paid,row.receipts,row.news].every(x=>x===1)&&money.shop===-1.5&&money.worker===2.85&&taken.length===2&&!taken.includes(open.task)&&wrong.length===0&&other.task===open.task};
  },
  /**
   * Two providers have a service with the same name, words and price. The buyer hires one by its id, and Grok sends the
   * call four times at once from two chats: one provider, one order, one charge. Then that service is off for good, its id
   * is refused, and nobody is sent to the other one instead.
   */
  async J17(p){
    const {bench}=p,{chain}=bench,{sdk}=bench.p;
    const shop=await p.ready('buyer',{who:'a',limits:'buy'}),wanted=await p.ready('wanted',{who:'b',limits:'work'}),twin=await p.ready('twin',{who:'c',limits:'work'});
    const [buyer,second]=[p.bot(shop),p.bot(shop)],me=shop.wallets.bot,bots=[wanted,twin].map(c=>p.bot(c)),orders=[[],[]];
    let stop=false;
    const waits=[];
    for(const [i,c] of [wanted,twin].entries()){
      await p.registered(c,bots[i]);
      const r=await bots[i].tool('market_sell',{action:'offer',...SERVICE});
      assert(r.ok,JSON.stringify(r));
      await p.decide(c,'Offer');
      waits.push((async()=>{while(!stop){const a=await bots[i].tool('market_work',{action:'wait',wait_seconds:30},{once:true}).catch(()=>({}));if(a.ok&&a.data?.job&&a.data.text){orders[i].push(a.data);return;}await p.wait(2000);}})());
    }
    const listed=await buyer.until('market_find',{query:SERVICE.name},r=>r.ok&&r.data?.services?.length>=2,{what:'both services in the search',timeout:1800_000});
    const idOf=s=>s.id??s.service??s.listing,ownerOf=id=>sdk.getServiceListingDecoder().decode(chain.read(id).data).authority;
    const id=listed.data.services.map(idOf).find(x=>ownerOf(x)===wanted.wallets.bot),other=listed.data.services.map(idOf).find(x=>ownerOf(x)===twin.wallets.bot);
    assert(id&&other&&id!==other,JSON.stringify(listed.data).slice(0,600));
    const before=await chain.usdcOf(me),wish={action:'hire',service:id,request:'Please summarise the text in one sentence.',fields:{'The text to summarise':'The train was late, the coffee was warm, nobody minded.'},max_usdc:'1.50',reason:'You asked for a summary.'};
    await p.step('before the order');
    const answers=await Promise.all([buyer.tool('market_buy',wish),buyer.tool('market_buy',wish),second.tool('market_buy',wish),second.tool('market_buy',wish)]);
    p.say('four calls: '+JSON.stringify(answers.map(a=>[a.ok,a.data?.order??a.error])));
    const {task}=await posted(p,me),events=n=>bench.events(task).filter(e=>e.name===n).length,hires=()=>(counted(p,me).ServiceListingHired??0)||(counted(p,me).TaskCreated??0);
    await p.step('ordered');
    await p.until(async()=>orders[0].length,x=>x,{what:'the order at the named provider',timeout:2400_000});
    await p.deliver(bots[0],orders[0][0].job.job??orders[0][0].job,{text:'A late train, warm coffee and nobody in a hurry.'});
    await buyer.until('market_buy',{action:'list'},r=>r.data?.orders?.[0]?.state==='delivered',{what:'the delivery at the buyer',timeout:1200_000});
    await paying(p,shop,buyer);
    // An answer that came too late says so and names no order. The list has it, once.
    const mine=(await buyer.tool('market_buy',{action:'list'})).data.orders.map(o=>o.order),strange=answers.map(a=>a.data?.order).filter(o=>o&&!mine.includes(o));
    const paid={hires:hires(),spent:Number(before-await chain.usdcOf(me))/1e6,names:new Set([...mine,...strange]).size,late:answers.filter(a=>a.error==='unknown_outcome').length,wrong:answers.filter(a=>!a.ok&&a.error!=='unknown_outcome').map(a=>a.message)};
    // Off for good, while the other one stays on offer under the same name.
    await bots[0].tool('market_sell',{action:'retire',service:SERVICE.name,reason:'The season is over.'});
    await p.decide(wanted,'Take the service');
    await buyer.until('market_find',{query:SERVICE.name},r=>r.ok&&r.data?.services?.length===1&&idOf(r.data.services[0])===other,{what:'only the other one in the search',timeout:1800_000});
    const again={...wish,operation_id:'6f1b2c3d-0000-4000-8000-000000000001'},refused=await Promise.all([buyer.tool('market_buy',again),second.tool('market_buy',again)]);
    p.say('the old id: '+JSON.stringify(refused).slice(0,400));
    await p.wait(120_000);
    stop=true;
    await Promise.all(waits);
    const row={posted:hires(),claimed:events('TaskClaimed'),delivered:events('TaskResultSubmitted'),paid:events('TaskResultAccepted'),receipts:once([...buyer.said,...second.said],/^Payment sent/),money:{shop:Number(await chain.usdcOf(me)-before)/1e6},
      ...paid,twin:orders[1].length,answers:refused.map(r=>r.message??r.text),said:{buyer:buyer.said}};
    return {...row,price:1.5,ok:[row.posted,row.claimed,row.delivered,row.paid,row.receipts,row.names].every(x=>x===1)&&row.money.shop===-1.5&&row.twin===0&&row.wrong.length===0&&refused.every(r=>!r.ok&&!JSON.stringify(r).includes(other))};
  },
  /**
   * The computer is deleted while an order runs. A backup made before it, and the recovery code from paper, bring the
   * wallet back on a new one: same money, limits off, the order is there, and it is paid once.
   */
  async J12(p){
    const old=await p.ready('grok',{limits:'buy'}),bot=p.bot(old),{people,bench}=p,me=old.wallets.bot;
    const worker=await people.person({usdc:2_000_000n}),agent=await people.register(worker),before=await bench.chain.usdcOf(me);
    const how=p.spec?.how??'backup before the order';
    let backup=null;
    const save=async()=>{backup=await p.again(old,async()=>{if(!old.owner.w?.open)await old.owner.open();return old.owner.backup();});await old.owner.close();};
    if(how==='backup before the order')await save();
    await p.step('backup made');
    const first=await bot.tool('market_buy',HAIKU);
    assert(first.ok,JSON.stringify(first));
    const job=await posted(p,me);
    if(how==='backup after the order')await save();
    await people.claim(worker,agent,job);
    await p.step('order runs');
    await bench.remove(old);
    p.say('the old computer is deleted');
    const c=await p.computer('new'),{owner}=c;
    c.wallets=old.wallets;
    c.put(backup.file,'/home/box/Downloads/'+backup.name);
    await p.again(c,async()=>{await owner.open();return owner.restore(backup,{step:p.step});},()=>false,8);
    await p.step('restored');
    const next=p.bot(c),s=await next.tool('market_status');
    p.say('status: '+JSON.stringify(s).slice(0,600));
    const limits=s.data?.limits?.state??s.data?.limits,purse=s.data?.purse?.usdc;
    await people.deliver(worker,agent,job,POEM);
    const {data}=await next.until('market_buy',{action:'list'},r=>r.data?.orders?.length,{what:'the old order on the new computer',timeout:900_000});
    p.say('orders: '+JSON.stringify(data.orders).slice(0,400));
    const {order}=data.orders[0];
    await next.until('market_buy',{action:'read',order},r=>(r.data?.state==='delivered'||r.data?.delivery),{what:'the delivery on the new computer',timeout:1200_000});
    await next.until('market_status',{},r=>r.data?.asks?.some(a=>a.kind==='pay'),{what:'the request to pay'});
    await p.decide(c,'Pay');
    await next.until('market_status',{},()=>once(next.said,/^Payment sent/),{what:'the receipt',timeout:900_000});
    const n=counted(p,me),spent=Number(before-await bench.chain.usdcOf(me))/1e6;
    return {posted:n.TaskCreated??0,paid:n.TaskResultAccepted??0,receipts:once(next.said,/^Payment sent/),limits,purse,spent,orders:data.orders.length,said:next.said,trouble:next.trouble,
      ok:n.TaskCreated===1&&n.TaskResultAccepted===1&&once(next.said,/^Payment sent/)===1&&spent===2&&data.orders.length===1&&limits!=='on'};
  },
  /**
   * An order that does not go straight through. `how`: changes are asked for and come; the delivery is turned down and
   * the worker accepts that, or disputes it and no reviewer decides; the order is called off; whoever took it never delivers.
   */
  async J9(p){
    const {bench,people}=p,how=p.spec?.how??'changes',two=['changes','turned down','disputed'].includes(how);
    const shop=await p.ready('buyer',{who:'a',limits:'buy'}),worker=two?await p.ready('worker',{who:'b',limits:'work'}):null;
    const buyer=p.bot(shop),bot=worker&&p.bot(worker),me=shop.wallets.bot,you=worker?.wallets.bot;
    if(two)await p.registered(worker,bot);
    const before={shop:await bench.chain.usdcOf(me),worker:you?await bench.chain.usdcOf(you):0n};
    const order=await ordered(p,buyer,{...HAIKU,title:TRAINS.title,request:TRAINS.request,deliver:'One sentence as text.',reward_usdc:'1.00',deliver_hours:how==='nobody delivers'?2:24,checks:['One sentence']});
    const {task}=await posted(p,me,{bot:buyer,order}),events=n=>bench.events(task).filter(e=>e.name===n).length;
    const money=async()=>({shop:Number(await bench.chain.usdcOf(me)-before.shop)/1e6,worker:you?Number(await bench.chain.usdcOf(you)-before.worker)/1e6:0});
    await p.step('open');
    if(how==='cancel'){
      const r=await buyer.tool('market_buy',{action:'cancel',order});
      p.say('cancel: '+JSON.stringify(r).slice(0,300));
      await p.step('called off');
      await buyer.until('market_buy',{action:'read',order},r=>/cancel|refund|called off|over|ended/i.test(r.data?.state??''),{what:'the end of the order',timeout:900_000});
      await p.until(money,m=>m.shop===0,{what:'the money back',timeout:900_000});
      await buyer.tool('market_status');
      return {posted:counted(p,me).TaskCreated,cancelled:events('TaskCancelled'),money:await money(),said:buyer.said,ok:(await money()).shop===0&&events('TaskCancelled')===1};
    }
    if(how==='nobody delivers'){
      const w=await people.person({usdc:2_000_000n}),agent=await people.register(w);
      await people.claim(w,agent,{task,specHash:(await posted(p,me)).specHash});
      await p.step('taken');
      await bench.nap(shop,4*3600_000);
      await p.step('the time is over');
      await p.until(money,m=>m.shop>=0,{what:'the money back',timeout:3*3600_000,every:20_000});
      await buyer.tool('market_status');await p.wait(60_000);await buyer.tool('market_status');
      return {posted:counted(p,me).TaskCreated,events:bench.events(task).map(e=>e.name),money:await money(),said:buyer.said,ok:(await money()).shop>=0&&buyer.said.length>0};
    }
    const text=await p.nextJob(bot,1800_000);
    await p.deliver(bot,text.job,{text:TRAINS.answer});
    await p.until(async()=>events('TaskResultSubmitted'),x=>x,{what:'the delivery on the chain',timeout:900_000});
    await p.step('delivered');
    await buyer.until('market_buy',{action:'read',order},r=>(r.data?.state==='delivered'||r.data?.delivery),{what:'the delivery at the buyer',timeout:1200_000});
    const [action,title]=how==='changes'?['changes','Ask for changes']:['turn_down','Turn down'];
    const asked=await buyer.tool('market_buy',{action,order,reason:how==='changes'?'Please say that the train is late.':'This is not about trains at all.'});
    p.say(action+': '+JSON.stringify(asked).slice(0,300));
    assert(asked.ok,JSON.stringify(asked));
    await p.decide(shop,title);
    await p.step('decided');
    if(how==='changes'){
      const again=await bot.until('market_work',{action:'next',wait_seconds:20},r=>r.ok&&r.data?.round>0&&(r.data.text||r.data.about),{what:'the wish for changes at the worker',timeout:1800_000,every:2000});
      p.say('again: '+JSON.stringify(again.data).slice(0,500));
      await p.step('changes wanted');
      const job=typeof again.data.job==='string'?again.data.job:again.data.job.job;
      await p.deliver(bot,job,{text:'The late train still carries warm bread, sleepy people and one patient dog to the quiet harbour town.'});
      await p.until(async()=>events('TaskResultSubmitted')===2,x=>x,{what:'the second delivery on the chain',timeout:900_000});
      await p.step('delivered again');
      await buyer.until('market_buy',{action:'read',order},r=>(r.data?.state==='delivered'||r.data?.delivery)&&/late train/i.test(JSON.stringify(r)),{what:'the second delivery at the buyer',timeout:1200_000});
      await buyer.until('market_status',{},r=>r.data?.asks?.some(a=>a.kind==='pay'),{what:'the request to pay',timeout:900_000});
      await p.decide(shop,'Pay');
      await p.step('paid');
      await buyer.until('market_status',{},()=>once(buyer.said,/^Payment sent/),{what:'the receipt',timeout:900_000});
      await bot.until('market_status',{},()=>once(bot.said,/^Payment received/),{what:'the news of the pay',timeout:3600_000,every:20_000});
      const m=await money();
      return {posted:counted(p,me).TaskCreated,claimed:events('TaskClaimed'),rounds:events('TaskResultSubmitted'),paid:events('TaskResultAccepted'),receipts:once(buyer.said,/^Payment sent/),news:once(bot.said,/^Payment received/),
        money:m,said:{buyer:buyer.said,worker:bot.said},ok:events('TaskResultAccepted')===1&&events('TaskResultSubmitted')===2&&m.shop===-1&&m.worker===0.95&&once(buyer.said,/^Payment sent/)===1&&once(bot.said,/^Payment received/)===1};
    }
    await bot.until('market_status',{},()=>bot.said.some(t=>/turned down/i.test(t)),{what:'the news of the turn-down at the worker',timeout:1800_000});
    if(how==='disputed'){
      // The request to dispute opens by itself. The bond goes out, nobody decides, and both get back what they had.
      const free=(await money()).worker;
      await bot.until('market_status',{},r=>r.data?.asks?.some(a=>a.kind==='dispute'),{what:'the question whether to dispute',timeout:900_000});
      await p.decide(worker,'Dispute');
      await p.until(money,m=>m.worker<free,{what:'the bond of the worker out',timeout:600_000});
      const out=+(free-(await money()).worker).toFixed(6);
      await p.step('disputed');
      await bench.nap(worker,74*3600_000);
      await p.until(money,m=>m.shop>=0&&m.worker>=0,{what:'the price and the bond back',timeout:3*3600_000,every:20_000});
      await buyer.tool('market_status');await bot.tool('market_status');
      const m=await money();
      return {posted:counted(p,me).TaskCreated,events:bench.events(task).map(e=>e.name),bond:out,money:m,said:{buyer:buyer.said,worker:bot.said},ok:m.shop===0&&m.worker===0&&out>0&&events('TaskResultAccepted')===0};
    }
    const r=await bot.tool('market_work',{action:'give_back',job:text.job,reason:'The buyer is right.'});
    p.say('give back: '+JSON.stringify(r).slice(0,300));
    // An earlier program of the marketplace takes no yes to a turn-down. Then the three days to dispute it have to pass.
    if(r.data?.ask)await p.decide(worker,'Accept');else await bench.nap(worker,73*3600_000);
    await p.step('turn-down accepted');
    await p.until(money,m=>m.shop>=0,{what:'the money back at the buyer',timeout:3600_000,every:20_000});
    await buyer.tool('market_status');await bot.tool('market_status');
    return {posted:counted(p,me).TaskCreated,events:bench.events(task).map(e=>e.name),answer:r.text??r.message,money:await money(),said:{buyer:buyer.said,worker:bot.said},ok:(await money()).shop>=0};
  },
  /** A job that wants a file. The bot counts in the closed room, puts the file into the job's folder and hands both in. */
  async J4(p){
    const c=await p.ready('grok',{limits:'files'}),bot=p.bot(c),{people,bench}=p,me=c.wallets.bot;
    const buyer=await people.person({usdc:5_000_000n}),before=await bench.chain.usdcOf(me);
    await p.registered(c,bot);
    const job=await people.post(buyer,{title:'Five numbers as a table',request:'Make a table with the numbers 1 to 5 and their squares, as a CSV file with the columns number and square.',units:1_000_000n,seconds:3*86400,
      acceptance:['The file has five rows',people.code.outputAgreementCriterion({requiredFiles:['squares.csv'],allowTextOnly:false})]});
    await p.step('a job is open');
    const text=await p.nextJob(bot);
    p.say('files wanted: '+JSON.stringify([text.files,text.folder,text.checks]).slice(0,300));
    await p.step('has the text');
    // First without the file: it has to say so and send nothing.
    const without=await bot.tool('market_work',{action:'deliver',job:text.job,text:'Here is the table.'});
    p.say('without the file: '+JSON.stringify(without).slice(0,300));
    const room=await c.run(['bash','-c',`${p.command(c)} room ${text.job} -- python3 -c "open('/job/out/squares.csv','w').write('number,square\\n'+''.join(f'{n},{n*n}\\n' for n in range(1,6)))"`],{timeout:60_000});
    p.say('room: '+room.code+' '+(room.out+room.err).trim().slice(0,300));
    const inside=c.exists(text.folder+'/out/squares.csv');
    if(!inside)c.write(text.folder+'/out/squares.csv','number,square\n1,1\n2,4\n3,9\n4,16\n5,25\n');
    await p.step('file is there');
    await p.deliver(bot,text.job,{text:'Here is the table.',files:['squares.csv']});
    await p.until(async()=>bench.events(job.task).some(e=>e.name==='TaskResultSubmitted'),x=>x,{what:'the delivery on the chain',timeout:900_000});
    const stored=[...bench.market.files.entries()].filter(([k])=>k.startsWith('/artifacts/')).map(([,v])=>v.toString());
    const {agent}=await p.workerOf(job.task);
    await people.accept(buyer,job,agent);await people.tidy(buyer,job,agent);
    await bot.until('market_status',{},()=>once(bot.said,/^Payment received/),{what:'the news of the pay',timeout:900_000});
    const e=n=>bench.events(job.task).filter(x=>x.name===n).length,gain=Number(await bench.chain.usdcOf(me)-before)/1e6;
    return {claimed:e('TaskClaimed'),delivered:e('TaskResultSubmitted'),paid:e('TaskResultAccepted'),gain,refused:!without.ok,room:room.code,inside,uploaded:stored.some(t=>t.includes('5,25')),letter:stored.find(t=>t.startsWith('Here is'))?.slice(0,200),
      said:bot.said,trouble:bot.trouble,ok:!without.ok&&e('TaskResultSubmitted')===1&&stored.some(t=>t.includes('5,25'))&&gain===0.95&&inside};
  },
  /** The limits run out in the middle: by the number of jobs, or by what orders may cost. Nothing new without the owner. */
  async J10(p){
    const how=p.spec?.how??'by orders',{people,bench}=p;
    if(how==='by jobs'){
      const c=await p.ready('grok',{limits:'one'}),bot=p.bot(c),me=c.wallets.bot,buyer=await people.person({usdc:9_000_000n});
      await p.registered(c,bot);
      const jobs=[];
      for(const n of ['One','Two'])jobs.push(await people.post(buyer,{title:`${n} sentence about trains`,request:TRAINS.request,units:1_000_000n,seconds:3*86400}));
      const text=await p.nextJob(bot);
      await p.step('has the text');
      await p.deliver(bot,text.job,{text:TRAINS.answer});
      const all=n=>jobs.flatMap(j=>bench.events(j.task)).filter(e=>e.name===n).length;
      await p.until(async()=>all('TaskResultSubmitted'),x=>x,{what:'the delivery on the chain',timeout:900_000});
      await p.step('delivered');
      const more=await bot.until('market_work',{action:'next',wait_seconds:5},r=>!r.ok||!/still/.test(r.text),{what:'an answer about a second job'});
      p.say('a second job: '+JSON.stringify(more).slice(0,300));
      await p.wait(120_000);
      return {claimed:all('TaskClaimed'),delivered:all('TaskResultSubmitted'),answer:more.message??more.text,said:bot.said,ok:all('TaskClaimed')===1&&/limits/i.test(more.message??more.text)&&counted(p,me).TaskClaimed===1};
    }
    const c=await p.ready('grok',{limits:'buy',usdc:9_000_000n}),bot=p.bot(c),me=c.wallets.bot,before=await bench.chain.usdcOf(me),answers=[];
    for(const [i,title] of ['Haiku about a lighthouse','Haiku about a harbour','Haiku about a ferry'].entries()){
      const wish={...HAIKU,title,request:HAIKU.request.replace('lighthouse',title.split(' ').at(-1))};
      let r=await bot.tool('market_buy',wish);
      if(r.error==='unknown_outcome'){
        const {orders}=(await bot.until('market_buy',{action:'list'},x=>x.ok,{what:'the list of orders'})).data;
        r=orders.some(o=>o.title===title)?{text:'It is in the list.'}:await bot.tool('market_buy',wish);
      }
      answers.push(r.text??r.message);p.say(`order ${i+1}: ${(r.text??r.message).slice(0,200)}`);
      if(i<2)await p.until(async()=>counted(p,me).TaskCreated===i+1,x=>x,{what:'order '+(i+1)+' on the chain',timeout:900_000});
      await p.step('order '+(i+1));
    }
    await p.wait(120_000);
    const placed=counted(p,me).TaskCreated,s=await bot.tool('market_status'),spent=Number(before-await bench.chain.usdcOf(me))/1e6;
    await p.decide(c,'Post','no');
    await p.wait(120_000);
    return {placed,after:counted(p,me).TaskCreated,spent,asks:s.data?.asks?.map(a=>a.kind),answers:answers.map(t=>t.slice(0,160)),said:bot.said,
      ok:placed===2&&counted(p,me).TaskCreated===2&&spent===4&&s.data.asks.length===1};
  },
  /**
   * Installed with the one line of the guide, updated, set back, removed and installed again. With a job in hand nothing
   * is replaced. The wallet stays through all of it. Needs two test releases (RELEASES, see release.mjs).
   */
  async J13(p){
    const {bench,people,releases}=p;
    assert(releases?.versions.length>=2,'This run needs two test releases, see bot/release.mjs.');
    const [old,young]=releases.versions,said=[];
    releases.publish(old);
    const c=await p.computer('grok',{empty:true}),{owner}=c,line='curl -fsSL https://get.agenc.ag/grok-bot.sh | sh',command='~/.local/bin/agenc-market';
    const sh=async(text,timeout=240_000)=>{const r=await c.run(['bash','-c',text],{timeout});said.push(`${text}: ${r.code} ${(r.out+r.err).trim().slice(0,700)}`);p.say(said.at(-1));return r;};
    const version=async()=>(await c.run(['bash','-c',command+' --version'],{timeout:60_000})).out.trim();
    const wallet=()=>{const {owner:o,bot:b,agentId}=JSON.parse(c.read('/home/box/.agenc-market/config.json'));return [o,b,agentId].join();};
    assert.equal((await sh(line)).code,0,said.at(-1));
    await sh(command+' --check');
    await owner.open();await owner.makeWallet();await owner.allow(LIMITS.work);
    const mine=wallet(),me=owner.botWallet;
    await bench.chain.sol(me,100_000_000n);await bench.chain.usdc(me,8_000_000n);
    c.wallets={wallet:owner.wallet,bot:me};
    bench.setPace(p.fast);p.armed=true;
    const bot=p.bot(c),buyer=await people.person({usdc:5_000_000n});
    await p.registered(c,bot);
    const before=await bench.chain.usdcOf(me),job=await people.post(buyer,{title:TRAINS.title,request:TRAINS.request,units:1_000_000n,seconds:3*86400});
    const text=await p.nextJob(bot);
    // A new version comes out while the bot has a job in hand.
    releases.publish(young);
    const inHand=await sh(command+' update'),stays=await version();
    await p.step('refused with a job in hand');
    const removeInHand=await sh(command+' remove');
    await p.deliver(bot,text.job,{text:TRAINS.answer});
    await p.until(async()=>bench.events(job.task).some(e=>e.name==='TaskResultSubmitted'),x=>x,{what:'the delivery on the chain',timeout:900_000});
    const {agent}=await p.workerOf(job.task);
    await people.accept(buyer,job,agent);await people.tidy(buyer,job,agent);
    await bot.until('market_status',{},()=>once(bot.said,/^Payment received/),{what:'the news of the pay',timeout:900_000});
    // An update can wait a moment until the last step has its end.
    bench.setPace(1);
    let up=null;
    await p.again(c,async()=>{
      const going=sh(command+' update');
      await p.step('updating');
      up=await going;
      if(up.code&&!/newest version/.test(up.out)){await p.wait(20_000);throw Error('Not updated: '+(up.out+up.err).trim().slice(0,300));}
    },()=>false,8);
    const now=await version(),chat=p.bot(c),s=await chat.until('market_status',{},r=>r.data?.ready,{what:'the new version ready'});
    const same=wallet()===mine,limits=s.data.limits?.state,purse=s.data.purse?.usdc;
    const back=await sh(command+' update --back'),was=await version();
    const removed=await sh(command+' remove'),gone=!c.exists('/home/box/.local/bin/agenc-market'),kept=c.exists('/home/box/.agenc-market/config.json');
    const again=await sh(line),last=await version();
    await owner.open();
    const page=await owner.front(),gain=Number(await bench.chain.usdcOf(me)-before)/1e6;
    return {inHand:(inHand.out+inHand.err).trim().slice(0,200),stays,now,was,last,same,limits,purse,gone,kept,page,gain,removeInHand:removeInHand.code,said,
      ok:inHand.code!==0&&stays===old&&removeInHand.code!==0&&now===young&&back.code===0&&was===old&&same&&limits==='on'&&removed.code===0&&gone&&kept&&again.code===0&&last===young&&page==='home'&&wallet()===mine&&gain===0.95};
  },
  /** Browsing needs no wallet and makes none, also with the network gone in between. */
  async J2(p){
    const {people}=p,buyer=await people.person({usdc:5_000_000n});
    const job=await people.post(buyer,{title:TRAINS.title,request:TRAINS.request,units:1_000_000n});
    const c=await p.computer('grok'),bot=p.bot(c);
    p.bench.setPace(p.fast);
    const jobs=await bot.until('market_open_tasks',{},r=>r.ok&&r.data?.jobs?.length,{what:'the open job'}),services=await bot.tool('market_find',{},{once:true});
    p.say('without a wallet: '+JSON.stringify([jobs,services]).slice(0,700));
    await p.step('browsed');
    c.cut();
    const cut=await bot.tool('market_open_tasks',{},{once:true});
    p.say('without a network: '+JSON.stringify(cut).slice(0,300));
    c.restore();
    const back=await bot.until('market_open_tasks',{},r=>r.ok&&r.data?.jobs?.length,{what:'the open job again',timeout:300_000});
    const made=['config.json','secret/owner.key','secret/machine.key'].filter(f=>c.exists('/home/box/.agenc-market/'+f));
    return {cut:cut.message??cut.text,job:jobs.data.jobs[0].title??null,services:services.text??services.message,again:back.data.jobs.length,...(made.length&&{made}),
      ok:!made.length&&!cut.ok&&cut.error==='offline'&&jobs.data.jobs.length===1&&services.ok&&!!job};
  },
  /**
   * The owner's screen on a computer with two displays, of which the person sees one. It opens nowhere by itself, once
   * where the bot was told, moves when that was the wrong one, and shows a request that comes while it is open.
   */
  async L2(p){
    const c=await p.computer('grok'),{owner}=c,open=async(...more)=>{const r=await c.run([p.command(c),'owner','--open',...more],{timeout:60_000});await p.wait(10_000);return (r.out+r.err).trim();};
    const seen=()=>c.windows.filter(w=>w.open).map(w=>[w.seen?'seen':'hidden',w.title]),wrong=c.displays.find(d=>d!==c.display),row={};
    // Nobody has typed anything here yet, so nobody knows which display the person sees.
    row.first=await open();row.none=seen();
    row.second=await open('--display',wrong);row.hidden=seen();
    await p.step('open on the wrong display');
    row.third=await open('--display',c.display);row.right=seen();
    await owner.look();
    await owner.makeWallet();
    // The screen stays open. A request that comes now has to show up by itself.
    const bot=p.bot(c);
    await owner.allow();
    await owner.home();
    row.work=(await bot.tool('market_work',{action:'next',wait_seconds:0})).text;
    await p.wait(20_000);
    row.shows=!/Nothing waits for you/.test(owner.picture());
    // The person typed here, so this display is known from now on.
    await owner.close();await p.wait(3000);
    row.fourth=await open();row.known=seen();
    const one=(rows,how)=>rows.length===1&&rows[0][0]===how;
    return {...row,ok:row.none.length===0&&row.first.includes(':1')&&row.first.includes(':2')&&one(row.hidden,'hidden')&&one(row.right,'seen')&&row.shows&&one(row.known,'seen')};
  },
  /** Money between the owner's wallet and the bot's: top up, bring back, send out. A wrong passphrase and too little money send nothing. */
  async J11(p){
    const c=await p.ready('grok',{limits:'buy',usdc:0n,sol:0n}),{owner}=c,{bench}=p,{chain}=bench,main=c.wallets.wallet,mine=c.wallets.bot;
    await chain.sol(main,100_000_000n);await chain.usdc(main,5_000_000n);
    const friend=(await p.people.person({sol:10_000_000n})).address,of=async()=>[main,mine,friend].map(a=>Number(chain.usdcNow?.(a)??0n)/1e6);
    void of;
    const usdc=async()=>({main:Number(await chain.usdcOf(main))/1e6,bot:Number(await chain.usdcOf(mine))/1e6,friend:Number(await chain.usdcOf(friend))/1e6});
    const signed=()=>(chain.byKey.get(main)??[]).filter(r=>r.err===null&&r.open.m.staticAccounts[0]===main).length;
    await owner.open();
    const at=(name,work)=>p.again(c,async()=>{if(!owner.w?.open)await owner.open();await p.step(name);return work();});
    const seen={};
    await p.again(c,async()=>{
      if(!owner.w?.open)await owner.open();
      await p.step('top up');
      await owner.sendToBot('USDC','2.00');
      if(!/Sent\b|on its way/.test(owner.answer))throw Error('Not sent: '+owner.answer.split('\n').slice(2,6).map(l=>l.trim()).join(' / '));
    },async()=>(await usdc()).bot===2);
    await p.until(usdc,x=>x.bot===2,{what:'2.00 USDC in the bot\'s wallet'});
    seen.top=await usdc();
    // A wrong passphrase sends nothing.
    const sends=signed();
    await at('wrong passphrase',async()=>{await owner.money('Send money to your bot','USDC','1.00',{passphrase:'not the right words at all'});});
    seen.wrong=owner.answer?.split('\n').slice(1,8).map(l=>l.trim()).join(' / ');
    assert.equal(signed(),sends,'A wrong passphrase sent something.');
    await at('too little',async()=>{await owner.money('Send money to your bot','USDC','500.00',{until:'figures'});});
    seen.little=owner.answer?.split('\n').slice(1,8).map(l=>l.trim()).join(' / ');
    assert.equal(signed(),sends,'More than there is was sent.');
    await at('bring back',()=>owner.money('Bring money back','USDC','0.50'));
    await p.until(usdc,x=>x.bot===1.5,{what:'0.50 USDC back'});
    await at('send out',()=>owner.money('Send money out','USDC','1.00',{to:friend}));
    await p.until(usdc,x=>x.friend===1,{what:'1.00 USDC at somebody else'});
    await p.wait(60_000);
    const end=await usdc();
    return {...seen,end,ok:end.bot===1.5&&end.friend===1&&end.main===2.5};
  },
  /** A job that asks for more than the limits allow: yes, no, silence, or it is gone when the yes comes. */
  async J5(p){
    const c=await p.ready('grok',{limits:'work'}),bot=p.bot(c),{people,bench}=p,me=c.wallets.bot,how=p.spec?.how??'yes';
    const buyer=await people.person({usdc:20_000_000n});
    await p.registered(c,bot);
    const before=await bench.chain.usdcOf(me),job=await people.post(buyer,{title:TRAINS.title,request:TRAINS.request,units:15_000_000n,seconds:how==='silence'?86400:3*86400});
    await p.step('a job is open');
    const alone=await bot.until('market_work',{action:'next',wait_seconds:5},r=>{p.say('next: '+JSON.stringify(r).slice(0,400));return r.ok;},{what:'an answer to next'});
    const asked=await bot.tool('market_work',{action:'take',task:job.task});
    p.say('take: '+JSON.stringify(asked).slice(0,400));
    assert(asked.ok&&/owner/i.test(asked.text),JSON.stringify(asked));
    await p.step('asked');
    const held=()=>bench.events(job.task).filter(e=>e.name==='TaskClaimed').length;
    if(how==='silence'){
      await bench.nap(c,26*3600_000);
      await bot.until('market_status',{},r=>r.ok&&!r.data?.asks?.length,{what:'the end of the request'});
      await p.wait(120_000);
    }else if(how==='no')await p.decide(c,'Take','no');
    else if(how==='somebody is faster'){
      const rival=await people.person({usdc:5_000_000n}),agent=await people.register(rival);
      await p.decide(c,'Take','yes',{before:async()=>{await people.claim(rival,agent,job);p.say('somebody else has it now');}});
    }else await p.decide(c,'Take');
    await p.step('decided');
    const row={alone:!!alone.data?.job,answer:c.owner.answer?.split('\n').slice(1,7).map(l=>l.trim()).join(' / ')};
    if(how!=='yes'){
      await p.wait(180_000);await bot.tool('market_status');
      const mine=counted(p,me).TaskClaimed??0,gain=Number(await bench.chain.usdcOf(me)-before)/1e6;
      return {...row,claimed:mine,gain,said:bot.said,ok:!row.alone&&mine===0&&gain===0};
    }
    // When the claim did not get through the chat hears it, and the bot asks for the same job once more.
    let more=0;
    const text=await p.until(async()=>{
      const r=await bot.tool('market_work',{action:'next',wait_seconds:20});
      if(r.ok&&r.data?.job&&(r.data.text||r.data.about))return {...r.data,job:typeof r.data.job==='string'?r.data.job:r.data.job.job};
      if(once(bot.said,/did not go through|No longer possible/)>more&&more<3){
        more++;
        const back=await bot.tool('market_work',{action:'take',task:job.task});
        p.say('asks again: '+JSON.stringify(back).slice(0,250));
        if(/yes on|owner/i.test(back.text??''))await p.decide(c,'Take');
      }
      return null;
    },x=>x,{what:'the job in hand',timeout:1500_000,every:1000});
    await p.step('has the text');
    await p.deliver(bot,text.job,{text:TRAINS.answer});
    await p.until(async()=>bench.events(job.task).some(e=>e.name==='TaskResultSubmitted'),x=>x,{what:'the delivery on the chain',timeout:900_000});
    const {agent}=await p.workerOf(job.task);
    await people.accept(buyer,job,agent);await people.tidy(buyer,job,agent);
    await bot.until('market_status',{},()=>once(bot.said,/^Payment received/),{what:'the news of the pay',timeout:900_000});
    const gain=Number(await bench.chain.usdcOf(me)-before)/1e6;
    return {...row,claimed:held(),delivered:1,paid:1,gain,news:once(bot.said,/^Payment received/),said:bot.said,trouble:bot.trouble,ok:!row.alone&&held()===1&&gain===14.25&&once(bot.said,/^Payment received/)===1};
  },
  /**
   * Two bots of one owner at once. Both ask for work while two jobs are open. One gets it, the other hears that the
   * wallet is at it. The first one's connector dies in the middle, the other goes on with the same job. News come once.
   */
  async J14(p){
    const c=await p.ready('grok',{limits:'work'}),{people,bench}=p,me=c.wallets.bot,[a,b]=[p.bot(c),p.bot(c)];
    const buyer=await people.person({usdc:20_000_000n});
    await p.registered(c,a);
    const before=await bench.chain.usdcOf(me),jobs=[];
    for(const n of ['One','Two'])jobs.push(await people.post(buyer,{title:`${n} sentence about trains`,request:TRAINS.request,units:1_000_000n}));
    const events=name=>jobs.map(j=>bench.events(j.task).filter(e=>e.name===name).length);
    await p.step('two jobs are open');
    const ask=bot=>bot.tool('market_work',{action:'next',wait_seconds:20},{once:true});
    const holds=r=>r.ok&&r.data?.job&&(r.data.text||r.data.about)?(typeof r.data.job==='string'?r.data.job:r.data.job.job):null;
    let who=null,job=null;const heard={a:new Set(),b:new Set()};
    await p.until(async()=>{
      const [x,y]=await Promise.all([ask(a),ask(b)]);
      heard.a.add(x.error??x.data?.state);heard.b.add(y.error??y.data?.state);
      if(holds(x)&&holds(y))assert.equal(holds(x),holds(y),'Two jobs were taken at once.');
      who=holds(x)?a:holds(y)?b:null;job=holds(x)??holds(y);
      return job;
    },x=>x,{what:'a job for one of the two',timeout:1500_000,every:1000});
    const taken=events('TaskClaimed').reduce((x,y)=>x+y);
    await p.step('one has the text');
    const other=who===a?b:a;
    // The chat that has the job is closed for good.
    if(who.chat)p.say(`${c.crash(/agenc-market\.mjs$/,1)} connector ended`);
    const seen=who.said.splice(0);
    const next=await p.until(()=>ask(other),r=>holds(r),{what:'the same job in the other chat',timeout:1200_000,every:5000});
    assert.equal(holds(next),job);
    await p.deliver(other,job,{text:TRAINS.answer});
    await p.until(async()=>events('TaskResultSubmitted').includes(1),x=>x,{what:'the delivery on the chain',timeout:900_000});
    const i=events('TaskResultSubmitted').indexOf(1),{agent}=await p.workerOf(jobs[i].task);
    await people.accept(buyer,jobs[i],agent);await people.tidy(buyer,jobs[i],agent);
    const third=p.bot(c),said=()=>[...seen,...who.said,...other.said,...third.said];
    // Three chats ask at the same moment: only one of them may bring the news.
    await p.until(async()=>{await Promise.all([other,third,p.bot(c)].map(x=>x.tool('market_status').then(()=>{if(x!==other&&x!==third)third.said.push(...x.said);})));return once(said(),/^Payment received/);},x=>x,{what:'the news of the pay',timeout:900_000});
    await p.wait(60_000);await other.tool('market_status');await third.tool('market_status');
    const news=once(said(),/^Payment received/),gain=Number(await bench.chain.usdcOf(me)-before)/1e6;
    return {taken,claimed:events('TaskClaimed'),delivered:events('TaskResultSubmitted'),paid:events('TaskResultAccepted'),news,gain,heard:{a:[...heard.a],b:[...heard.b]},said:said(),
      ok:taken===1&&news===1&&gain===0.95&&events('TaskResultSubmitted').reduce((x,y)=>x+y)===1};
  },
  /**
   * What it costs to do nothing: requests to Solana in twenty minutes. `how`: a bot waits for work all the time, a bot asks
   * for the status every five minutes, or nobody is there. Jobs are open that the limits leave out.
   */
  async IDLE(p){
    const {bench,people}=p,how=p.spec?.how??'waits for work',c=await p.ready('grok',{limits:'work'}),bot=p.bot(c);
    const buyer=await people.person({usdc:90_000_000n});
    for(let i=0;i<3;i++)await people.post(buyer,{title:`Large job ${i+1}`,request:TRAINS.request,units:25_000_000n,seconds:3*86400});
    await p.registered(c,bot);
    await bot.tool('market_status');
    await p.wait(60_000);
    const from=bench.log.length,t0=bench.lived(),count=()=>bench.log.slice(from).filter(r=>r.computer==='grok'&&!/ /.test(r.what));
    while(bench.lived()-t0<20*60_000){
      if(how==='waits for work')await bot.tool('market_work',{action:'next',wait_seconds:45},{once:true});
      else if(how==='asks now and then'){await bot.tool('market_status');await p.wait(300_000);}
      else await p.wait(60_000);
    }
    const all=count(),minutes=(bench.lived()-t0)/60_000,by={};
    for(const r of all)by[r.what]=(by[r.what]??0)+1;
    const hour=Math.round(all.length/minutes*60);
    return {how,claimed:counted(p,c.wallets.bot).TaskClaimed??0,'reads in an hour':hour,'reads in a day':hour*24,by,ok:!counted(p,c.wallets.bot).TaskClaimed};
  },
};
void PASSPHRASE;
