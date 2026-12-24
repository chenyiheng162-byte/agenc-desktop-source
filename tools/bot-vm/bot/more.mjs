// What a person with nothing but a chat can still want of their bot: "No, dispute that.", "The buyer is right, leave it.",
// "I do not want this job after all.", "Give me a new wallet.", "Two stars, it was late.", "What did you earn this week?",
// "The best one gets 0.05 SOL.", and what the bot says by itself of an order that somebody else moved.
import assert from 'node:assert/strict';
import {copyFileSync,mkdirSync} from 'node:fs';
import {basename,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {begin,chatOnly,PAID,Person} from './chat.mjs';
import {CAME_BACK,HAIKU,JOURNEYS,POEM,SERVICE,TRAINS,counted,once,posted} from './journeys.mjs';

const wordsOf=r=>r.text??r.message??'',came=r=>r.data?.state==='delivered'||!!r.data?.delivery,HOME='/home/box/.agenc-market';
const money=async(p,who)=>({usdc:Number(await p.bench.chain.usdcOf(who))/1e6,sol:Number(p.bench.chain.solOf(who))/1e9}),less=(a,b)=>+(a-b).toFixed(9);

Object.assign(JOURNEYS,{
  /**
   * `how`: a turn-down is "disputed" and nobody rules, or it "stands" because the worker's person agrees with it; a job is
   * "given back" in its first hour and somebody else can take it; or the person asks for a "new wallet".
   */
  async C10(p){
    const {bench,people}=p,how=p.spec?.how??'disputed';
    if(how==='new wallet'){
      const me=await begin(p,await p.computer('grok')),old=me.address,before=await money(p,old);
      bench.setPace(1);
      const no=await me.answer(await me.talk('market_wallet',{action:'new'}),'no'),still=(await me.talk('market_wallet',{action:'show'})).data?.address;
      const r=await me.answer(await me.talk('market_wallet',{action:'new'}),'yes','new wallet');
      bench.setPace(p.fast);
      const shown=await me.until('market_wallet',{action:'show'},x=>x.ok&&x.data?.address&&x.data.address!==old,{what:'another wallet',timeout:600_000});
      me.address=shown.data.address;me.given.push(old);
      await bench.chain.sol(me.address,60_000_000n);await bench.chain.usdc(me.address,3_000_000n);
      await me.until('market_wallet',{action:'show'},x=>/^3\.00/.test(x.data?.purse?.usdc??''),{what:'the money in the new wallet',timeout:300_000});
      const aside=(await me.c.run(['bash','-c',`ls ${HOME}/earlier | wc -l`],{timeout:60_000})).out.trim(),kept=await money(p,old),rest=chatOnly(p);
      return {no:wordsOf(no),yes:wordsOf(r),aside,'old wallet':kept,...rest,said:me.said,
        ok:rest.fine&&still===old&&r.ok&&aside==='1'&&kept.usdc===before.usdc&&kept.sol===before.sol&&me.c.exists(HOME+'/secret/owner.key')};
    }
    if(how==='given back'){
      const buyer=await people.person({usdc:20_000_000n}),me=await begin(p,await p.computer('grok')),before=await money(p,me.address);
      const job=await people.post(buyer,{title:TRAINS.title,request:TRAINS.request,units:1_000_000n,seconds:3*86400}),events=k=>bench.events(job.task).filter(e=>e.name===k).length;
      const text=await me.job({args:{action:'take',task:job.task}});
      const down=less(before.usdc,(await money(p,me.address)).usdc);
      await p.step('has the text');
      const r=await me.answer(await me.talk('market_work',{action:'give_back',job:text.job,reason:'The person does not want this job.'}));
      await p.until(()=>money(p,me.address),m=>m.usdc===before.usdc,{what:'the deposit back',timeout:900_000});
      await p.wait(60_000);
      const s=await me.talk('market_status'),other=await people.person({usdc:2_000_000n}),agent=await people.register(other);
      await people.claim(other,agent,job);
      const rest=chatOnly(p);
      return {deposit:down,answer:wordsOf(r),jobs:s.data?.jobs?.length??0,claims:events('TaskClaimed'),...rest,said:me.said,ok:rest.fine&&r.ok&&down===0.3&&events('TaskClaimed')===2&&!(s.data?.jobs?.length)};
    }
    // Two people who only write. The first one's order is done by the second one's bot, and the first one turns it down.
    const shop=await begin(p,await p.computer('buyer')),worker=await begin(p,await p.computer('worker')),me=shop.address,you=worker.address;
    const before={shop:(await money(p,me)).usdc,worker:(await money(p,you)).usdc},now=async()=>({shop:less((await money(p,me)).usdc,before.shop),worker:less((await money(p,you)).usdc,before.worker)});
    const placed=await shop.want('market_buy',{...HAIKU,title:TRAINS.title,request:TRAINS.request,deliver:'One sentence as text.',reward_usdc:'1.00',checks:['One sentence'],reason:undefined});
    assert(placed.ok,JSON.stringify(placed));
    const order=placed.order??(await shop.until('market_buy',{action:'list'},r=>r.data?.orders?.length,{what:'the order in the list'})).data.orders[0].order,{task}=await posted(p,me,{bot:shop.bot,order});
    const events=k=>bench.events(task).filter(e=>e.name===k).length;
    const text=await worker.job({timeout:3600_000});
    await p.deliver(worker.bot,text.job,{text:TRAINS.answer});
    await shop.until('market_buy',{action:'read',order},came,{what:'the delivery at the buyer',timeout:3600_000});
    const off=await shop.want('market_buy',{action:'turn_down',order,reason:'This is not about trains at all.'},{step:'turn down'});
    assert(off.ok,JSON.stringify(off));
    await worker.until('market_status',{},()=>worker.said.some(t=>/turned down/i.test(t)),{what:'the news of the turn-down',timeout:1800_000});
    await p.step('turned down');
    const free=(await now()).worker;
    let r,bond=0;
    if(how==='disputed'){
      const s=await worker.until('market_status',{},x=>x.data?.asks?.some(a=>a.kind==='dispute'),{what:'the question whether to dispute',timeout:900_000}),{id}=s.data.asks.find(a=>a.kind==='dispute');
      r=await worker.answer(await worker.talk('market_answer',{ask:id,answer:'show'}),'yes','dispute');
      await p.until(now,m=>m.worker<free,{what:'the bond out',timeout:600_000});
      bond=less(free,(await now()).worker);
      await p.step('disputed');
      // The status right after it can still have the job as it was. The next one says who decides now.
      const told=await worker.until('market_status',{},x=>x.data?.jobs?.some(j=>/^disputed/.test(j.state)),{what:'the status that says disputed',timeout:120_000});
      p.say(`after the dispute: ${JSON.stringify(told.data.jobs.map(j=>[j.state,j.next]))}`);
      await shop.until('market_status',{},()=>shop.said.some(t=>/disput/i.test(t)),{what:'the news of the dispute at the buyer',timeout:1800_000});
      // Three days for the reviewers, and nobody rules.
      await bench.nap(worker.c,74*3600_000);
    }else{
      // The live program takes no yes to a turn-down. Then the three days to dispute it have to pass.
      const said=await worker.talk('market_work',{action:'give_back',job:text.job,reason:'The buyer is right.'});
      r=await worker.answer(said,'yes','accept');
      if(!said.data?.ask)await bench.nap(worker.c,73*3600_000);
    }
    await p.until(now,m=>m.shop===0&&m.worker===0,{what:'everybody\'s money back',timeout:3*3600_000,every:20_000});
    await p.wait(90_000);
    await shop.talk('market_status');await worker.talk('market_status');
    const rest=chatOnly(p);
    return {posted:counted(p,me).TaskCreated,events:bench.events(task).map(e=>e.name),answer:wordsOf(r),bond,money:await now(),...rest,said:{buyer:shop.said,worker:worker.said},trouble:[...shop.bot.trouble,...worker.bot.trouble],
      ok:rest.fine&&r.ok&&counted(p,me).TaskCreated===1&&events('TaskResultAccepted')===0&&once(shop.said,CAME_BACK)===1&&(how!=='disputed'||bond>0)};
  },
  /**
   * "Two stars, it was late." after the payment, a day later or right away. Everybody will read the words, so they come back once
   * as they will stand there. `how`: the person says "only stars" first, thinks better of it ("no words after all"), or asks for
   * stars before the work is paid ("too early").
   */
  async C12(p){
    const {bench,people}=p,how=p.spec?.how??'two stars',me=await begin(p,await p.computer('grok')),worker=await people.person({usdc:2_000_000n}),agent=await people.register(worker);
    const placed=await me.want('market_buy',{...HAIKU,reason:undefined},{step:'order'});
    assert(placed.ok,JSON.stringify(placed));
    const {order}=placed,job=await posted(p,me.address,{bot:me.bot,order}),page=()=>bench.market.reviews.get(job.task)?.review,row={};
    await people.claim(worker,agent,job);
    await people.deliver(worker,agent,job,POEM);
    await me.until('market_buy',{action:'read',order},came,{what:'the delivery',timeout:900_000});
    if(how==='too early')row.early=wordsOf(await me.talk('market_buy',{action:'rate',order,stars:2,words:'It was late.'}));
    await me.pay(order);
    await p.step('paid');
    if(how==='two stars')await bench.nap(me.c,24*3600_000);
    if(how==='only stars')row.alone=wordsOf(await me.talk('market_buy',{action:'rate',order,stars:2}));
    const before=me.questions.size,asked=await me.talk('market_buy',{action:'rate',order,stars:2,words:'It was late.'}),shown=wordsOf(asked);
    assert(!page(),'It was public before anybody said yes.');
    const r=await me.answer(asked,how==='no words after all'?'no':'yes','rate'),again=await me.talk('market_buy',{action:'rate',order,stars:2,words:'It was late.'});
    const seen=page(),rest=chatOnly(p),yes=how!=='no words after all';
    return {posted:counted(p,me.address).TaskCreated,...row,shown,answer:wordsOf(r),again:wordsOf(again),page:seen&&[seen.stars,seen.text],receipts:once(me.said,/^Payment sent/),...rest,said:me.said,trouble:me.bot.trouble,
      ok:rest.fine&&/"It was late\."/.test(shown)&&me.questions.size===before+1&&(yes?r.ok&&seen?.stars===2&&seen.text==='It was late.'&&seen.creator===me.address&&/already\. They stay\.$/.test(wordsOf(again)):!seen&&again.error==='declined')&&
        (how!=='too early'||/is not paid yet, and only paid work can be rated\.$/.test(row.early))&&(how!=='only stars'||/only together with a few words/.test(row.alone))};
  },
  /**
   * "What did you earn this week?", "What did you spend?", "Where did my 3 USDC go?" The money came from outside in transfers of its
   * own, a job was done and paid, an order was done and paid, another one called off, a part sent out. What came in minus what went
   * out has to be what is there, to the last unit, by the chain's own word. `how`: "after a sleep" the pay came while the computer
   * slept, and this is the first message. The records do not have it yet.
   */
  async C13(p){
    const {bench,people}=p,how=p.spec?.how??'a whole week',me=await begin(p,await p.computer('grok'),{usdc:0n}),you=me.address,friend=await people.person({usdc:50_000_000n}),worker=await people.person({usdc:2_000_000n}),agent=await people.register(worker);
    const exact=(text,asset)=>{const [whole,part='']=(new RegExp(`(?<![\\d.])(\\d+(?:\\.\\d+)?) ${asset}`).exec(text??'')?.[1]??'0').split('.');return BigInt(whole+part.padEnd(asset==='USDC'?6:9,'0'));};
    const OUT=/^(?:Paid for orders|Deposits put down|Sent out|Registration for|Network costs|Went out)/,rows=[];
    /** The person asks. Before it, with every sum, has to be what the chain says that is there. */
    const ask=async(days)=>{
      const r=await me.talk('market_wallet',{action:'history',...(days&&{days})}),{sums={},now,before,missing}=r.data??{},there={USDC:await bench.chain.usdcOf(you),SOL:bench.chain.solOf(you)};
      const right=['USDC','SOL'].every(a=>exact(now,a)===there[a]&&!missing&&Object.entries(sums).filter(([k])=>!k.startsWith('Held')).reduce((n,[k,v])=>n+(OUT.test(k)?-1n:1n)*exact(v,a),exact(before,a))===there[a]);
      rows.push({right,...(missing&&{missing}),sums});
      return r;
    };
    await people.pay(friend,you,3_000_000n);await people.pay(friend,you,2_000_000n);
    await me.until('market_wallet',{action:'show'},r=>/^5\.00/.test(r.data?.purse?.usdc??''),{what:'the money in the wallet',timeout:300_000});
    await ask();
    const job=await people.post(friend,{title:TRAINS.title,request:TRAINS.request,units:1_000_000n,seconds:3*86400}),text=await me.job();
    await ask();
    await p.deliver(me.bot,text.job,{text:TRAINS.answer});
    await p.until(async()=>bench.events(job.task).some(e=>e.name==='TaskResultSubmitted'),x=>x,{what:'the delivery on the chain',timeout:900_000});
    const {agent:mine}=await p.workerOf(job.task);
    if(how==='after a sleep')me.c.sleep();
    await people.accept(friend,job,mine);await people.tidy(friend,job,mine);
    let first=null;
    if(how==='after a sleep'){
      await bench.pass(600_000);
      bench.setPace(1);me.c.wake();
      const at=bench.clock.now();
      first=await ask();
      rows.at(-1).seconds=(bench.clock.now()-at)/1000;
      bench.setPace(p.fast);
    }
    await me.until('market_status',{},()=>once(me.said,/^Payment received/),{what:'the news of the pay',timeout:900_000});
    await p.step('paid');
    const wish={...HAIKU,reason:undefined},order=await me.want('market_buy',wish,{step:'order'}),bought=await posted(p,you,{bot:me.bot,order:order.order});
    await ask();
    await people.claim(worker,agent,bought);await people.deliver(worker,agent,bought,POEM);
    await me.until('market_buy',{action:'read',order:order.order},came,{what:'the delivery',timeout:900_000});
    await me.pay(order.order);
    const off=await me.want('market_buy',{...wish,title:'Haiku about rain',reward_usdc:'1.00'},{step:'second order'});
    await posted(p,you,{bot:me.bot,order:off.order});
    await me.want('market_buy',{action:'cancel',order:off.order});
    me.given.push(friend.address);
    await me.want('market_wallet',{action:'send',to:friend.address,amount:'1',asset:'USDC'});
    await p.wait(90_000);
    const week=await ask(),{sums,last=[]}=week.data;
    await bench.nap(me.c,8*86400_000);
    const quiet=await ask(),month=await ask(30),rest=chatOnly(p);
    return {orders:counted(p,you).TaskCreated,first:first&&wordsOf(first),week:wordsOf(week),last,quiet:wordsOf(quiet),rows,...rest,said:me.said,trouble:me.bot.trouble,
      ok:rest.fine&&rows.every(r=>r.right)&&sums.Earned==='0.95 USDC'&&/^3\.00 USDC/.test(sums['Paid for orders'])&&/^1\.00 USDC/.test(sums['Back from orders'])&&/^5\.00 USDC/.test(sums['Sent in'])&&/^1\.00 USDC/.test(sums['Sent out'])&&
        !Object.keys(quiet.data.sums).length&&month.data.sums.Earned==='0.95 USDC'&&last.some(t=>/0\.95 USDC in, pay for/.test(t))&&(!first||first.data.sums.Earned==='0.95 USDC'&&rows.find(r=>r.seconds).seconds<=15)};
  },
  /**
   * "Let a few people write a haiku about a lighthouse. The best one gets 0.05 SOL." Two of three deliver, the person reads both and
   * says "the second one". The prize goes to that one, the other gets nothing but the own deposit back, and what the person put
   * down comes back by itself. `how`: "nobody chooses" and both get the same share, or "nobody delivers" and the prize comes back.
   */
  async C14(p){
    const {bench,people}=p,how=p.spec?.how??'the second one',me=await begin(p,await p.computer('grok'),{sol:200_000_000n}),you=me.address,workers=[],texts=['Salt on the window.',POEM];
    for(const _ of texts){const who=await people.person();workers.push({who,agent:await people.register(who)});}
    const start=bench.chain.solOf(you),{reward_usdc:_usdc,review_hours:_look,checks:_checks,reason:_why,...haiku}=HAIKU;
    const placed=await me.want('market_buy',{...haiku,reward_sol:'0.05',entries:3},{step:'contest'});
    assert(placed.ok,JSON.stringify(placed));
    const {order}=placed,job=await posted(p,you,{bot:me.bot,order}),events=k=>bench.events(job.task).filter(e=>e.name===k).length,read=(test,what)=>me.until('market_buy',{action:'read',order},test,{what,timeout:1800_000}),row={};
    if(how!=='nobody delivers')for(const [i,{who,agent}] of workers.entries()){
      await people.claim(who,agent,job);await people.deliver(who,agent,job,texts[i]);
      await read(r=>r.data?.deliveries?.length===i+1,`delivery ${i+1}`);
    }
    await p.step('delivered');
    const had=workers.map(({who})=>bench.chain.solOf(who.address));
    if(how==='the second one'){
      row.texts=(await read(r=>r.data?.deliveries?.length===2,'both deliveries')).data.deliveries.map(d=>d.text);
      row.answer=wordsOf(await me.want('market_buy',{action:'pay',order,part:2},{step:'prize'}));
    }else await bench.nap(me.c,(how==='nobody chooses'?73:25)*3600_000);
    const end=how==='nobody delivers'?'refunded':'paid',last=await read(r=>r.data?.state===end,`the contest to be ${end}`);
    // What was put down comes back without a word of anybody. Then the order knows what all of it cost.
    const cost=await me.until('market_buy',{action:'read',order},r=>r.data?.network_cost,{what:'what was put down for it',timeout:3600_000}).then(r=>Math.round(Number.parseFloat(r.data.network_cost)*1e9));
    // Money that came back is said by the answer that has it first: the one about the order, or the next status. The status also lists the last payments, so of a receipt only the news counts.
    const told=()=>how==='nobody delivers'?once([...me.said,...me.heard].flatMap(t=>t.split('\n')),/^Money back/):once(me.said,how==='the second one'?/^Payment sent/:/^Nobody chose a delivery/);
    await me.until('market_status',{},told,{what:'the word about the end',timeout:900_000});
    const got=workers.map(({who},i)=>Number(bench.chain.solOf(who.address)-had[i])),left=Number(bench.chain.solOf(you)-start)+(end==='paid'?50_000_000:0),rest=chatOnly(p);
    return {posted:counted(p,you).TaskCreated,...row,states:last.data.deliveries?.map(d=>d.state),got,cost,left,told:told(),events:bench.events(job.task).map(e=>e.name),...rest,said:me.said,trouble:me.bot.trouble,
      ok:rest.fine&&told()===1&&counted(p,you).TaskCreated===1&&left===-cost&&me.asked(how==='the second one'?2:1)&&
        (how==='the second one'?events('TaskResultAccepted')===1&&events('TaskResultRejected')===1&&got[1]-got[0]===47_500_000&&row.texts.join()===texts.join()
          :how==='nobody chooses'?events('TaskResultAccepted')===0&&events('GhostShareDistributed')===2&&got[0]===got[1]&&got[0]>23_750_000:events('TaskResultAccepted')===0)};
  },
  /**
   * What somebody else does to an order comes from the bot itself, once, with the one question that follows. The bot waits in its
   * turn, and the delivery comes at once. `how`: the bot of a seller has "given back" the order, and one yes brings the money home; it
   * is delivered "in the night", and the first message in the morning is about something else; "nobody takes it" and the money comes
   * back by itself; or it is "paid by itself" because nobody decided. Whatever they heard before, the receipt of a payment comes once.
   */
  async C15(p){
    const {bench,people}=p,how=p.spec?.how??'in its turn',row={};
    /** The bot stays in its turn as long as its answers say so. */
    const waits=(who,order)=>who.until('market_buy',{action:'wait',order},r=>r.ok&&!/^Nothing new yet/.test(wordsOf(r)),{what:'something new about the order',timeout:3600_000,every:500});
    if(how==='given back'){
      const seller=await begin(p,await p.computer('worker')),shop=await begin(p,await p.computer('buyer')),{reason:_why,delivery_hours:_time,...wish}=SERVICE;
      assert((await seller.want('market_sell',{action:'offer',...wish})).ok);
      let job=null,stop=false;
      const wait=(async()=>{while(!stop&&!job){const r=await seller.talk('market_work',{action:'wait',wait_seconds:30},{once:true});if(r.ok&&r.data?.job&&(r.data.text||r.data.about))job=typeof r.data.job==='string'?r.data.job:r.data.job.job;else if(r.data?.state==='asked')await seller.answer(r);else await p.wait(2000);}})();
      try{
        const {data:{services:[s]}}=await shop.until('market_find',{query:SERVICE.name},r=>r.ok&&r.data?.services?.length,{what:'the service in the search',timeout:1800_000}),before=await money(p,shop.address);
        const hired=await shop.want('market_buy',{action:'hire',service:s.id??s.service??s.listing,request:'Please summarise this text in one sentence.',fields:{'The text to summarise':'The train was late, the coffee was warm.'},max_usdc:'1.50'},{step:'hire'});
        assert(hired.ok,JSON.stringify(hired));
        await p.step('hired');
        const news=waits(shop,hired.order);
        await p.until(async()=>job,x=>x,{what:'the order at the seller',timeout:3*3600_000,every:5000});
        await wait;
        const back=await seller.answer(await seller.talk('market_work',{action:'give_back',job,reason:'I cannot do this today.'}));
        assert(back.ok,JSON.stringify(back));
        const told=await news,held=less(before.usdc,(await money(p,shop.address)).usdc);
        await p.step('given back');
        const off=()=>shop.talk('market_buy',{action:'cancel',order:hired.order});
        let r=await off();
        // AgenC can stop in the middle of it. The bot looks how it stands then, as that answer says, and goes on when the money is still held.
        if(r.error==='unknown_outcome'){const now=await shop.until('market_status',{},x=>x.ok,{what:'the status',timeout:600_000});row.after=wordsOf(now);if(/ the money is held until the order is cancelled\)/.test(row.after))r=await off();}
        await p.until(()=>money(p,shop.address),m=>m.usdc===before.usdc,{what:'the money back',timeout:900_000});
        await p.wait(60_000);await shop.talk('market_status');
        const all=[...shop.said,...shop.heard],rest=chatOnly(p),count=t=>once(all.flatMap(x=>x.split('\n')),t);
        return {...row,told:wordsOf(told),held,answer:wordsOf(r),back:count(CAME_BACK),...rest,said:shop.said,trouble:shop.bot.trouble,
          ok:rest.fine&&held===1.5&&/^The seller gave ".+" back\. Your 1\.50 USDC are still held\. Ask the person: Shall I get them back\?/.test(wordsOf(told))&&count(/^The seller gave /)===1&&shop.asked(1)&&
            // The answer to the step says it. When that one was lost, the next one does.
            (r.ok?/ Money back: 1\.50 USDC for /.test(wordsOf(r))&&!once(shop.said,/^Money back/):once(shop.said,/^Money back: 1\.50 USDC for /)===1)};
      }finally{stop=true;}
    }
    const me=await begin(p,await p.computer('grok')),before=await money(p,me.address),worker=await people.person({usdc:2_000_000n}),agent=await people.register(worker);
    const placed=await me.want('market_buy',{...HAIKU,reason:undefined},{step:'order'});
    assert(placed.ok,JSON.stringify(placed));
    const {order}=placed,job=await posted(p,me.address,{bot:me.bot,order}),events=k=>bench.events(job.task).filter(e=>e.name===k).length,spent=async()=>less(before.usdc,(await money(p,me.address)).usdc);
    const done=async()=>{await people.claim(worker,agent,job);await people.deliver(worker,agent,job,POEM);},lines=()=>[...me.said,...me.heard].flatMap(t=>t.split('\n'));
    let ok;
    if(how==='in its turn'){
      const news=waits(me,order);
      await done();
      const came=await news;
      row.told=wordsOf(came);
      await p.step('delivered');
      const r=await me.answer(came,'yes','pay');
      await me.until('market_status',{},()=>once(me.said,/^Payment sent/),{what:'the receipt',timeout:900_000});
      ok=JSON.stringify(came.data).includes('One white arm')&&r.ok&&await spent()===2&&me.asked(2)&&once(me.said,/ was delivered\. /)===0&&once(me.said,PAID)===1&&(!!p.spec?.what||once(me.said.slice(me.from),PAID)===1);
    }else{
      if(how==='paid by itself'){await done();await me.until('market_buy',{action:'read',order},came,{what:'the delivery',timeout:900_000});}
      await p.step('before the night');
      // The bot sleeps. What happens now nobody hears before the person writes again, and they want something else.
      if(how==='in the night'){me.c.sleep();await done();await bench.pass(8*3600_000);me.c.wake();}else await bench.nap(me.c,25*3600_000);
      await p.step('in the morning');
      const said=me.said.length,heard=me.heard.length;
      await me.until('market_find',{query:'logo'},r=>r.ok||/not found|no service/i.test(wordsOf(r)),{what:'an answer about something else',timeout:600_000});
      row.first=[...me.said.slice(said),...me.heard.slice(heard)].flatMap(t=>t.split('\n')).filter(t=>t.includes('ighthouse'));
      const end={'in the night':/^".+" was delivered\. Read it before you answer/,'nobody takes it':CAME_BACK,'paid by itself':/^The time to decide about ".+" is over|Nobody decided about the delivery in time\.$/}[how];
      // A slow marketplace is said, and the next look has it.
      if(!row.first.length)await me.until('market_status',{},()=>once(lines(),end),{what:'the news',timeout:900_000});
      if(how==='in the night')await me.pay(order);
      if(how==='nobody takes it')await p.until(spent,x=>x===0,{what:'the money back',timeout:3*3600_000,every:20_000});
      if(how==='paid by itself')await people.settle(worker,agent,job,me.address);
      await p.wait(120_000);await me.talk('market_status');await p.wait(60_000);await me.talk('market_status');
      row.news=once(lines(),end);row.before=once(lines(),/^(?:Nobody took|The time to decide about) .+ by themselves\.$/);row.receipt=once(lines(),/^Receipt for "/);
      ok=row.news===1&&row.before<=1&&row.receipt===1&&await spent()===(how==='nobody takes it'?0:2);
    }
    const rest=chatOnly(p);
    return {posted:counted(p,me.address).TaskCreated,paid:events('TaskResultAccepted'),receipts:once(me.said,/^Payment sent/),spent:await spent(),...row,...rest,said:me.said,trouble:me.bot.trouble,ok:ok&&rest.fine&&counted(p,me.address).TaskCreated===1};
  },
  /**
   * A backup with money at stake. The computer goes while it is made, or right after it. The person asks until they have the file and its
   * code. The next day the bot names it once. Then the computer is gone for good, and on a new one these two bring the wallet back.
   */
  async C16(p){
    const {bench}=p,me=await begin(p,await p.computer('grok')),before=await money(p,me.address),paper=join(bench.root,'paper'),row={};
    const strike=p.spec?.at==='the backup is being made'&&delay(Number(process.env.EARLY??200)).then(()=>p.step('the backup is being made'));
    bench.setPace(1);
    let [r]=await Promise.all([me.talk('market_wallet',{action:'backup'}),strike]);
    if(!r.ok)r=await me.until('market_wallet',{action:'backup'},x=>x.ok,{what:'the backup after all',timeout:600_000});
    bench.setPace(p.fast);
    const {file,code}=r.data,saved=join(paper,basename(file));
    assert(wordsOf(r).includes(file)&&wordsOf(r).includes(code),wordsOf(r));
    mkdirSync(paper,{recursive:true});
    copyFileSync(me.c.path(file),saved);
    await p.step('has both');
    const on=async command=>(await me.c.run(['bash','-c',command],{timeout:60_000})).out.trim().split('\n').filter(Boolean),NAMED=/^Your backup from .+ brings the wallet back only when you have both /;
    row.files=(await on('ls ~/.agenc-market/backups')).filter(n=>/\.agencbackup$/.test(n)).length;
    row.written=await on(`grep -rlE '${code.replace(/-/g,'[- ]?')}' ~/.agenc-market /workspace 2>/dev/null || true`);
    row.sameDay=once(me.said,NAMED);
    await bench.nap(me.c,21*3600_000);
    await p.step('the next day');
    // Whatever they write first.
    await me.until('market_find',{query:'logo'},x=>x.ok||/not found|no service/i.test(wordsOf(x)),{what:'an answer about something else',timeout:600_000});
    if(!once(me.said,NAMED))await me.until('market_status',{},()=>once(me.said,NAMED),{what:'the word about the backup',timeout:900_000});
    await p.wait(90_000);await me.talk('market_status');
    row.named=once(me.said,NAMED);
    await bench.remove(me.c);
    p.persons=p.persons.filter(x=>x!==me);
    p.say('the old computer is deleted');
    const c=await p.computer('new'),next=new Person(p,c),there='/home/box/Downloads/'+basename(file);
    next.address=me.address;
    c.put(saved,there);
    bench.setPace(1);
    const back=await next.answer(await next.until('market_wallet',{action:'restore',file:there,code},x=>x.ok,{what:'the wallet of the backup',timeout:600_000}));
    bench.setPace(p.fast);
    const shown=await next.until('market_wallet',{action:'show'},x=>x.ok&&x.data?.address===me.address,{what:'the same wallet',timeout:600_000}),end=await money(p,me.address),rest=chatOnly(p);
    return {...row,back:wordsOf(back),money:{before,end},...rest,said:me.said,trouble:me.bot.trouble,
      ok:rest.fine&&back.ok&&shown.data.address===me.address&&end.usdc===before.usdc&&row.files===1&&!row.written.length&&row.sameDay===0&&row.named===1};
  },
});
