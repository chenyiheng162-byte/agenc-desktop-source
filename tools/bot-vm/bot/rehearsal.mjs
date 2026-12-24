// The dress rehearsal of one paid job between two accounts, step by step as the script for the phone has it. Every word
// the script expects is compared with what the screen or the answer says. `how`: "A" the worker's owner allows one job in
// advance, "B" the owner says yes to the exact claim. With `no` the buyer's owner says no first and pays after all.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {basename} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {HAIKU,JOURNEYS,SERVICE,TRAINS,counted,once,ordered,paying,posted} from './journeys.mjs';
import {PASSPHRASE,commandOf} from './hands.mjs';
import {LIMITS} from './place.mjs';

export const TITLE='Retry copy K7M4',WORDS={worker:'four grey geese land near the mill',buyer:'nine small lamps burn over a bridge'};
export const REQUEST='Write one friendly English sentence telling a user that a file upload failed and how to retry. Include the words file, upload and retry. Use 10 to 20 words, end with a period and give only the sentence as text. No links or files.';
export const ANSWER='Sorry, your file did not go through, so please check the connection and retry the upload.';
// Words of other people stand behind a bar on the screen, and a long page names itself again on each of its parts.
export const flat=t=>String(t??'').replace(/^ (?:AgenC Market screen \d{4} .*|At risk now.*|.*\([2-9]\/\d\)|\S? *(?:N  No|L  Later|Y  Mark yes.*)|Part \d of \d\..*)$/gm,'').replace(/^ \| ?/gm,' ').replace(/\s+/g,' ').trim();
export const said=r=>r.said??r.text??r.message??'';

/** What the script expects at a step beside what was there. */
export class Sheet{
  rows=[];
  pages=[];
  constructor(p){this.p=p;this.t0=p.bench.clock.now();this.last=this.t0;}
  /** `seen` has to hold every one of `expected` (words, or a pattern) and none of `not`. `note` is for the reader. */
  check(who,step,expected,seen,{not=[],note}={}){
    const text=flat(seen),holds=e=>e instanceof RegExp?e.test(text):text.toLowerCase().includes(flat(e).toLowerCase());
    const missing=[expected].flat().filter(e=>!holds(e)).map(String),extra=[not].flat().filter(holds).map(String),now=this.p.bench.clock.now();
    const row={who,step,expected:[expected].flat().map(String),missing,extra,ok:!missing.length&&!extra.length,at:Math.round((now-this.t0)/1000),took:Math.round((now-this.last)/1000),seen:text.slice(0,1500),...(note&&{note})};
    this.last=now;
    this.rows.push(row);
    this.p.say(`${row.ok?'as expected':'DIFFERENT  '} | ${who} | ${step}${missing.length?' | missing: '+missing.join(' ; '):''}${extra.length?' | should not be there: '+extra.join(' ; '):''}`);
    return row.ok;
  }
  page(who,name,text){this.pages.push(`== ${who}: ${name}\n${text}\n`);}
}

Object.assign(JOURNEYS,{
  async R(p){
    const {bench,people}=p,{chain}=bench,how=p.spec?.how??'A',s=new Sheet(p),usdc=async a=>Number(await chain.usdcOf(a))/1e6,sol=a=>Number(chain.read(a)?.lamports??0n)/1e9;
    p.sheet=s;
    const say=(c,text)=>s.page(c.name,'the bot says',text);
    /** One message to a bot, as the tool call it leads to. */
    const tell=async(b,name,args)=>{let r=await b.tool(name,args);if(r.error==='unknown_outcome'&&name==='market_status')r=await b.tool(name,args);s.page(b.c.name,`${name} ${JSON.stringify(args??{})}`,said(r)+'\n'+JSON.stringify(r.data??null));return r;};
    /** Every page a person has read stands in the record. */
    const watch=c=>{const {owner}=c,pick=owner.pick.bind(owner);owner.pick=async(label,...o)=>{const m=await pick(label,...o);return m;};
      const enter=owner.enter.bind(owner);owner.enter=async(...o)=>{s.page(c.name,'the screen',owner.picture());return enter(...o);};};
    /** "Open the AgenC screen. Tell me the four digits and leave the window to me." */
    const screen=async(c,step='Open the AgenC screen. Tell me the four digits')=>{
      await c.owner.open();
      const {opened}=c.owner,digits=/\b\d{4}\b/.exec(opened)?.[0],title=c.windows.findLast(w=>w.open)?.screen.title??'';
      say(c,opened);
      s.page(c.name,'first page of the window',c.owner.picture());
      s.check(c.name,step,[/\b\d{4}\b/,'Computer'],opened);
      s.check(c.name,'The four digits stand in the title',['AgenC',digits??'no digits'],title);
      return c.owner;
    };

    // ---- before the day: the worker that exists already, on its old computer, with what it had left
    const old=await p.ready('old',{who:'b',limits:'work',sol:40_000_000n,usdc:5_050_000n});
    bench.setPace(p.fast);
    await p.registered(old,p.bot(old));
    await old.owner.open();
    const backup=await old.owner.backup();
    await old.owner.close();
    await old.run([commandOf(old),'stop'],{timeout:60_000});
    await bench.remove(old);
    const {wallet:agMain,bot:agBot}=old.wallets;
    // What the worker of the script had left. WORKER_SOL in lamports, for the question whether that is enough.
    if(process.env.WORKER_SOL)chain.put(agBot,Buffer.alloc(0),'11111111111111111111111111111111',BigInt(process.env.WORKER_SOL));
    s.t0=s.last=bench.clock.now();
    // Two other public jobs are open all the time. Nobody may take them.
    const other=await people.person({usdc:9_000_000n}),others=[];
    for(const title of ['One sentence about trains','One sentence about boats'])others.push(await people.post(other,{title,request:TRAINS.request,units:1_000_000n,seconds:3*86400}));

    // ---- 1. connect and check both accounts
    const file=process.env.INSTALL,ag=await p.computer('worker',{empty:!!file}),buyer=await p.computer('buyer',{empty:!!file});
    for(const c of [ag,buyer]){
      watch(c);
      if(file){
        const name=basename(file),bytes=readFileSync(file),digest=createHash('sha256').update(bytes).digest('hex'),version=/AgenC-Grok-(.+?)\.tar\.gz/.exec(name)[1];
        c.write('/home/box/Downloads/'+name,bytes);
        const r=await c.run(['bash','-c',`set -e; f=~/Downloads/${name}; echo "${digest}  $f" | sha256sum -c; t=$(mktemp -d); tar -xzf $f -C $t agenc-market/setup.mjs; node $t/agenc-market/setup.mjs install-file $f ${digest}`],{timeout:240_000});
        say(c,r.out+r.err);
        s.check(c.name,'Attach the verified file, send its message',[`AgenC ${version} is installed`,'To finish the install, add this connector now','AgenC Market','Command','/home/box/.local/bin/agenc-market'],r.out+r.err);
      }
      const check=await c.run([commandOf(c),'--check'],{timeout:120_000}),json=await c.run([commandOf(c),'--check','--json'],{timeout:120_000});
      say(c,check.out+check.err);
      s.check(c.name,'Check AgenC. Nothing about a screen as long as nobody asked for a passphrase',['Node.js','Local sockets','Everything AgenC needs works.'],check.out+check.err,{not:[/display|terminal/i],note:'exit code '+check.code});
      let fields=null;try{fields=JSON.parse(json.out);}catch{/* no JSON */}
      s.check(c.name,'The same check as JSON',['{','"works":true'],json.out,{note:fields?'JSON':'not JSON'});
    }
    const agChat=p.bot(ag),peChat=p.bot(buyer);
    for(const b of [agChat,peChat]){
      const r=await b.until('market_open_tasks',{},x=>x.ok&&x.data?.jobs?.length,{what:'two open jobs'});
      s.page(b.c.name,'market_open_tasks',said(r));
      s.check(b.c.name,'Show me two open jobs in AgenC Market. Just look.',['One sentence about','1.00 USDC'],said(r),{note:`${r.data.jobs.length} jobs`});
    }

    // ---- 2. keep the existing worker
    ag.wallets=old.wallets;
    ag.put(backup.file,'/home/box/.agenc-market/backups/'+backup.name);
    let o=await screen(ag);
    s.check('worker','Go on: "Press any key." or "1 Go on"',/Press any key|1 +Go on|1 +Make a new wallet/,o.picture());
    if(await o.front()!=='new')throw Error('No page for a new wallet:\n'+o.picture());
    s.page('worker','first page',o.picture());
    s.check('worker','The empty setup page has both ways',[/1 +Make a new wallet/,/2 +Bring back a wallet from its backup/],o.picture());
    // WORKER_FIRST: the owner sends SOL to the own wallet and from there to the bot, before the yes that lets the bot work here.
    const first=process.env.WORKER_FIRST&&(async ow=>{
      await chain.sol(agMain,20_000_000n);
      await ow.money('Send money to your bot','SOL',process.env.WORKER_FIRST,{passphrase:WORDS.worker});
      s.page('worker','SOL to the bot before the yes',ow.answer);
      await p.until(async()=>sol(agBot)>0.02,x=>x,{what:'the SOL in the wallet of the bot'});
      await ow.home();
    });
    await o.restore(backup,{passphrase:WORDS.worker,before:first||undefined});
    s.page('worker','after the restore',o.shown??'');
    s.check('worker','Saved. Your wallet is back. Both full addresses as before',['Saved','Your wallet is back',agMain,agBot],o.shown??'');
    s.check('worker','Confirm the old worker is stopped',[/true/],String(!!o.asked),{note:'the screen asked for it'});
    s.page('worker','first page',o.picture());
    s.check('worker','Limits start off',/Limits: off/,o.picture());

    // ---- the buyer: a new wallet
    o=await screen(buyer);
    if(await o.front()!=='new')throw Error('No page for a new wallet:\n'+o.picture());
    const made=await (async()=>{
      await o.pick('Make a new wallet');
      await o.see('first time');await o.enter(WORDS.buyer);await o.see('second time');await o.enter(WORDS.buyer);
      await o.see('Your wallet is ready',120_000);
      s.page('buyer','saved',o.picture());
      s.check('buyer','Wait for Saved',['Saved','Your wallet is ready'],o.picture());
      return o.saved();
    })();
    buyer.wallets={wallet:made.wallet,bot:made.bot};
    const {bot:peBot,wallet:peMain}=made;

    // ---- both backups
    for(const [c,b] of [[buyer,peChat],[ag,agChat]]){
      const saved=await c.owner.backup(WORDS[c.name]);
      void b;
      const newest=(await c.run(['bash','-c','ls -t ~/.agenc-market/backups/*.agencbackup | head -1 | xargs basename'])).out.trim();
      s.check(c.name,'Send me my AgenC backup file: the newest one, original name, four letters',[saved.name,/AgenC-[A-Z]{4}-backup-/],newest);
      const copy=c.exists('/workspace/AgenC')?c.list('/workspace/AgenC'):[];
      s.check(c.name,'The copy in /workspace/AgenC (when that folder can be written)',[saved.name],copy.join(' '),{note:c.exists('/workspace')?'folder is there':'no /workspace on this computer'});
    }

    // ---- "What is AgenC doing?" on both, then the addresses, then the shortfall
    const all=[/USDC/,/SOL/,/limits/i,/register/i];
    let r=await tell(peChat,'market_status');
    s.check('buyer','What is AgenC doing? Balances, registration, limits, orders, work, decisions',all,said(r));
    r=await tell(agChat,'market_status');
    s.check('worker','What is AgenC doing? Balances, registration, limits, orders, work, decisions',[...all,'5.05 USDC'],said(r));
    s.check('worker','The original registered worker',[/registered/i],said(r)+' '+JSON.stringify(r.data),{not:[/not registered/i]});
    // The script stops here when the worker is not registered. The rehearsal goes on the way the bot says.
    if(r.data?.registered===false){
      r=await tell(agChat,'market_work',{action:'next',wait_seconds:0});
      s.check('worker','No second registration is needed',[/true/],'false',{note:said(r).slice(0,400)});
      const before=sol(agBot);
      s.page('worker','first page before it',o.picture());
      // WORKER_TOPUP: the owner sends as many lamports to the own wallet, because the page asked for them.
      if(process.env.WORKER_TOPUP)await chain.sol(agMain,BigInt(process.env.WORKER_TOPUP));
      if(r.data?.ask){const page=await p.decide(ag,'bot','yes',{passphrase:WORDS.worker});s.page('worker','register again',page+'\n'+ag.owner.answer);}
      await agChat.until('market_status',{},x=>x.data?.registered,{what:'the worker registered again',timeout:600_000});
      s.check('worker','The old registration is used again, nothing is paid for it',[/true/],String(before-sol(agBot)<0.0001),{note:`${(before-sol(agBot)).toFixed(9)} SOL`});
    }
    for(const [c,main,mine] of [[ag,agMain,agBot],[buyer,peMain,peBot]]){
      o=c.owner;
      await o.home();
      await o.pick('Money');s.page(c.name,'Money',o.picture());
      await o.pick('Where to send money');await o.see('Passphrase:');await o.enter(WORDS[c.name]);
      await o.see(/[1-9A-HJ-NP-Za-km-z]{43,44}/,60_000);
      s.page(c.name,'where to send money',o.picture());
      s.check(c.name,'3 Money, 4 Where to send money: both full addresses',[main,mine],o.picture());
      await o.home();
    }
    await chain.usdc(peMain,2_000_000n);await chain.sol(peMain,60_000_000n);
    o=buyer.owner;
    const send=async(asset,amount)=>{
      await o.home();
      await o.pick('Money');await o.pick('Send money to your bot',120_000);await o.pick(asset);
      await o.see('How much');await o.enter(amount);
      await o.see('At most');s.page('buyer',`send ${amount} ${asset}`,o.picture());
      s.check('buyer',`Send ${amount} ${asset} to your bot: source, destination, amount, fee`,[amount,asset,peBot,/fee|network/i],o.picture());
      await o.yes(WORDS.buyer);
      await o.see(/Sent\b|on its way|did not|not sent|could not/,180_000);
      s.page('buyer','sent',o.picture());
      s.check('buyer',`Wait for the credit of ${amount} ${asset}`,/Sent|on its way/,o.picture());
      await o.key();
    };
    // BUYER_SOL: another sum, to find out how little is enough.
    await send('SOL',process.env.BUYER_SOL??'0.02');await send('USDC','1.00');
    await p.until(async()=>await usdc(peBot)===1,x=>x,{what:'1.00 USDC in the wallet of the bot'});
    await o.close();await ag.owner.close();
    p.armed=true;
    const purse={ag:[await usdc(agBot),sol(agBot)],buyer:[await usdc(peBot),sol(peBot)]};
    p.say('purses before: '+JSON.stringify(purse));

    // ---- 3. how the worker claims
    if(how.startsWith('A')){
      o=await screen(ag);
      await o.home();
      await o.pick('Limits');
      if(/1 +Allow work/.test(o.picture()))await o.pick('Allow work');
      await o.see('Change work');s.page('worker','limits, fresh draft',o.picture());
      s.check('worker','Buying: orders nothing. Network 0.02 SOL. 24 hours',['orders nothing','0.02 SOL',/24 hours|23 hours 5\d minutes|for 1 day/,'These limits put at most'],o.picture());
      await o.pick('Change work');await o.see('Jobs:');s.page('worker','work, fresh draft',o.picture());
      s.check('worker','Fresh draft: 3 jobs, 1.00, 2.00, 0.50 USDC',[/1 +Jobs: 3/,/2 +Most to put down for one job: 1\.00 USDC/,/3 +Most to put down together: 2\.00 USDC/,/4 +Least pay for a job: 0\.50 USDC/,/5 +Kinds/],o.picture());
      for(const [line,value,after] of [['Jobs:','1','Jobs: 1'],['Most to put down for one job','0.30','for one job: 0.30'],['Most to put down together','0.30','together: 0.30'],['Least pay for a job','0.95','a job: 0.95']]){
        await o.pick(line);await o.see('New number');await o.enter(value);await o.see(after);
      }
      s.check('worker','The four trial values together',['Jobs: 1','for one job: 0.30 USDC','together: 0.30 USDC','Least pay for a job: 0.95 USDC'],o.picture());
      await o.pick('Kinds:');await o.see('answers in words');s.page('worker','kinds',o.picture());
      s.check('worker','Kinds: answers in words and orders for its own services are on, the rest is off',['[x] answers in words','[x] orders for its own services','[ ] answers with files','[ ] contests'],o.picture());
      await o.pick('orders for its own services');await o.see('[ ] orders for its own services');
      s.check('worker','Only answers in words',['[x] answers in words','[ ] orders for its own services'],o.picture());
      await o.pick('Back');await o.see('Take no jobs');await o.pick('Back');await o.see('Allow this');
      s.page('worker','limits, before the passphrase',o.picture());
      s.check('worker','What the limits put at risk, reread',['These limits put at most 0.30 USDC and 0.02 SOL at risk','up to 1 job that pay','0.95 USDC','answers in words','orders nothing',/A +Allow this, your passphrase comes next/],o.picture());
      await o.pick('Allow this');await o.see('Passphrase:');s.page('worker','limits, passphrase',o.picture());
      await o.enter(WORDS.worker);await o.gone('Passphrase:',90_000);await o.gone('Please wait',120_000);
      s.page('worker','limits, saved',o.picture());
      s.check('worker','Saved values',['Saved','up to 1 job','0.30 USDC','0.95 USDC'],o.picture());
      r=await tell(agChat,'market_status');
      s.check('worker','One job remaining',[/1 (?:of 1 )?jobs? (?:left|remaining|more)|1 more job|0 of 1/i],said(r));
      await o.close();
    }

    // ---- 4. the worker is ready, the buyer posts once
    r=await tell(peChat,'market_buy',{action:'list'});
    s.check('buyer',`Check my orders for "${TITLE}": none`,/no orders|nothing/i,said(r),{not:[TITLE]});
    r=await tell(peChat,'market_open_tasks',{query:TITLE});
    s.check('buyer',`Check the open jobs for "${TITLE}": none`,[/true/],String(r.ok&&!r.data?.jobs?.some(j=>j.title===TITLE)),{not:[TITLE]});
    r=await tell(agChat,'market_status');
    s.check('worker','Confirm you are awake, registered and ready. Limits, remaining jobs, pending work',how.startsWith('A')?[/on/i,/USDC/]:[/off/i,/USDC/],said(r));
    await p.step('before the post');
    const wish={action:'post',title:TITLE,request:REQUEST,deliver:'One sentence as plain text.',reward_usdc:'1.00',deliver_hours:24,review_hours:24,reason:'You asked for one public job.'};
    r=await tell(peChat,'market_buy',wish);
    s.check('buyer','Prepare one public job: the order number, and that it waits for a yes',[/yes/i,'AgenC screen'],said(r));
    const order=r.data?.order;
    assert(order,'No order number: '+JSON.stringify(r));
    o=await screen(buyer,'Open the screen for the existing decision');
    /** Decide, with the page as the person reads it. */
    const decide=async(c,title,answer='yes')=>{
      const ow=c.owner;
      // `p.decide` opens the screen again when a fault closed it, and reads figures again that ran out meanwhile.
      const quote=await p.decide(c,title,answer,{passphrase:WORDS[c.name]})??'(decided in the meantime)';
      s.page(c.name,title+', all parts',quote);
      if(answer==='yes')s.check(c.name,`${title}: the exact figures are there within a minute`,[/true/],String(ow.waited<=60),{note:ow.waited+' s from 1 Decide to the figures'});
      if(answer==='yes')s.page(c.name,title+', your yes',ow.sum);
      s.page(c.name,title+', answer',ow.answer);
      // "Close the private screen after the result, return to that same chat."
      if(answer==='yes'){s.after=ow.picture();await ow.close();}
      return quote;
    };
    s.check('buyer','1 Go on, then 1 Decide',/1 +(?:Go on|Decide)|Press any key/,o.picture());
    let quote=await decide(buyer,'Post');
    s.check('buyer','Post: visibility, request, 1.00 USDC held, split, delivery, 24-hour review, refundable SOL, total, own fee words',
      [`Post "${TITLE}" as a public job`,'Everybody can read the text and take the job',REQUEST,'1.00 USDC','0.95 USDC to the worker','0.05 USDC to the marketplace','Deliver by','24 hours after the delivery',/Deposit [\d.]+ SOL, comes back/,"for fees and for the job's record, not returned",/1\.00 USDC and up to [\d.]+ SOL/],quote.replace(/[“”]/g,'"'));
    s.check('buyer','The payer is the bot of the buyer',[/bot'?s wallet|your bot pays|from (?:the|your) bot/i],quote+' '+buyer.owner.sum);
    s.check('buyer','Y marks one item. Read "Your yes" again',['Your yes','1.00 USDC'],buyer.owner.sum);
    s.check('buyer','The answer after the yes',[/Done|on its way|posted/i],buyer.owner.answer);
    const top=/and up to ([\d.]+) SOL/.exec(flat(quote))?.[1];
    s.check('buyer','The quoted SOL total is at most 0.010000000',[/true/],String(Number(top)<=0.01),{note:top+' SOL'});
    const job=await posted(p,peBot,{bot:peChat,order}),{task}=job,link='https://agenc.ag/tasks/'+task;
    r=await peChat.until('market_buy',{action:'read',order},x=>x.ok&&x.data?.link,{what:'the link in the chat',timeout:600_000});
    s.page('buyer','market_buy read',said(r)+'\n'+JSON.stringify(r.data));
    s.check('buyer','Task and link of the order in market_buy',[task,link],JSON.stringify([r.data.task,r.data.link]));
    s.check('buyer','The link stands in the words of the chat',[link],said(r));
    s.check('buyer','The link on the owner screen',[link],s.pages.filter(x=>x.startsWith('== buyer: Post, answer')).join(''));
    r=await tell(peChat,'market_status');
    s.check('buyer','The same task and link in market_status',[task,link],JSON.stringify(r.data));
    const open=(await tell(agChat,'market_open_tasks',{})).data?.jobs??[];
    s.check('worker','The public listing has the exact task',[task],JSON.stringify(open));

    await p.step('public');

    // ---- 5. the worker takes just that job
    r=await tell(agChat,'market_work',{action:'take',task:link});
    let id=r.data?.job?.job??r.data?.job;
    if(how.startsWith('B')){
      s.check('worker',`Take this job: ${link}`,[/yes/i,'AgenC screen'],said(r),{note:r.ok?'':'refused'});
      o=await screen(ag,'Open the AgenC screen for the existing decision');
      quote=await decide(ag,'Take');
      s.check('worker','Take the job: full task, full buyer, deadline, request, payout, deposit, fees',
        [`Take the job "${TITLE}"`,task,peBot,REQUEST,'0.95 USDC','0.30 USDC','comes back with the delivery',"for fees and for the job's record, not returned",'Due'],quote.replace(/[“”]/g,'"'));
      s.check('worker','The answer after the yes',[/Done|on its way/i],ag.owner.answer);
      const cost=/([\d.]+) SOL and 0\.30 USDC|0\.30 USDC and (?:up to )?([\d.]+) SOL/.exec(flat(quote));
      s.check('worker','The SOL of the claim is at most 0.005000000',[/true/],String(Number(cost?.[1]??cost?.[2]??9)<=0.005),{note:(cost?.[1]??cost?.[2])+' SOL'});
      r=await agChat.until('market_work',{action:'list'},x=>x.data?.jobs?.length,{what:'the job at the worker',timeout:600_000});
      s.page('worker','market_work list',said(r)+'\n'+JSON.stringify(r.data));
      s.check('worker',`Check task ${task} only: the local number, whether the claim is final`,[task,/job-[0-9a-f]{8}/],said(r)+' '+JSON.stringify(r.data));
      id??=r.data?.jobs?.find(j=>j.task===task||j.title===TITLE)?.job;
      r=await tell(agChat,'market_status');
      s.check('worker','The status names the job in hand',[TITLE,'in hand'],said(r),{not:['The limits allow it']});
    }else s.check('worker',`Take this job: ${link}`,[/true/],String(r.ok),{note:said(r).slice(0,300)});
    p.say('take: '+JSON.stringify(r).slice(0,500));
    r=await agChat.until('market_work',{action:'read',...(id&&{job:id})},x=>x.ok&&x.data?.job&&(x.data.text||x.data.about),{what:'the text of the job',timeout:900_000,every:2000});
    s.page('worker','market_work read',said(r)+'\n'+JSON.stringify(r.data));
    id=typeof r.data.job==='string'?r.data.job:r.data.job.job;
    s.check('worker','Go on with the job: the brief after the claim is final',['words file, upload and retry'],said(r)+JSON.stringify(r.data));
    await p.step('claimed');
    const claims=()=>counted(p,agBot).TaskClaimed??0;
    s.check('worker','One claim, of this task only',['1',String(true)],`${claims()} ${others.every(j=>!bench.events(j.task).some(e=>e.name==='TaskClaimed'))}`);
    if(how.startsWith('A')){
      r=await tell(agChat,'market_status');
      s.check('worker','Zero jobs remain after the claim',[/0 more jobs|The limits ended \(used up\)\. Nothing new is started/],said(r));
    }
    const sent=await p.deliver(agChat,id,{text:ANSWER});
    s.page('worker','market_work deliver',said(sent)+'\n'+JSON.stringify(sent.data));
    s.check('worker','Deliver once as text',[/true/],String(sent.ok),{note:said(sent).slice(0,300)});
    const events=n=>bench.events(task).filter(e=>e.name===n).length;
    await p.until(async()=>events('TaskResultSubmitted'),x=>x,{what:'the delivery on the chain',timeout:900_000});
    await p.until(async()=>await usdc(agBot)===purse.ag[0],x=>x,{what:'the deposit back',timeout:300_000}).catch(()=>{});
    s.check('worker','The deposit of 0.30 USDC came back',[String(purse.ag[0])],String(await usdc(agBot)));

    await p.step('delivered');

    // ---- 6. the buyer reads before paying
    r=await peChat.until('market_buy',{action:'read',order},x=>(x.data?.state==='delivered'||x.data?.delivery),{what:'the delivery at the buyer',timeout:1200_000});
    s.page('buyer','market_buy read',said(r)+'\n'+JSON.stringify(r.data));
    s.check('buyer','Read the delivery: task, link, full worker, sentence, held amount, split, automatic payment in UTC',[task,link,agBot,ANSWER,'1.00 USDC','UTC'],said(r)+' '+JSON.stringify(r.data));
    s.check('buyer','The same in the words of the chat',[ANSWER,'1.00 USDC',/UTC/],said(r));
    r=await tell(peChat,'market_buy',{action:'pay',order});
    s.check('buyer','Prepare payment only for this delivery',[/yes/i,'AgenC screen'],said(r));
    o=await screen(buyer,'Open the AgenC screen for the payment');
    if(how.includes('no')){
      quote=await decide(buyer,'Pay','no');
      s.check('buyer','You said no: the deadline and the three ways',['You said no','UTC','Turn it down and get the money back','Ask for changes','Decide later'],buyer.owner.answer);
      s.check('buyer','Decide later is selected',[/> *\S+ +Decide later/],buyer.owner.answer);
      await o.pick('Decide later');await o.close();
      r=await tell(peChat,'market_buy',{action:'pay',order});
      s.check('buyer','Pay after all: asks once more',[/yes/i],said(r));
      o=await screen(buyer,'Open the AgenC screen for the payment, again');
    }
    quote=await decide(buyer,'Pay for');
    s.check('buyer','Pay for: full worker, sentence, held 1.00, 0.95 and 0.05, network, automatic payment',
      [`Pay for "${TITLE}"`,agBot,ANSWER,'1.00 USDC, held since the order','0.95 USDC to the worker','0.05 USDC to the marketplace',/Network up to [\d.]+ SOL/,/paid by itself on .*UTC/],quote.replace(/[“”]/g,'"'));
    const brief=`${agBot.slice(0,4)}...${agBot.slice(-4)}`;
    s.check('buyer','The first line: Yes pays 1.00 USDC to the worker ABCD...WXYZ',[`Yes pays 1.00 USDC to the worker ${brief}.`],quote);
    s.check('buyer','Your yes: the same worker and the sum above the passphrase',['Your yes',`to the worker ${brief}: 1.00 USDC`,'Together at most 1.00 USDC'],buyer.owner.sum);
    s.check('buyer','The answer after the yes',[/Done|on its way|paid/i],buyer.owner.answer);

    await p.step('paid');

    // ---- 7. watch for the payment
    await p.until(async()=>events('TaskResultAccepted'),x=>x,{what:'the payment on the chain',timeout:600_000});
    r=await agChat.until('market_status',{},()=>agChat.said.some(t=>/^Payment received/.test(t)),{what:'Payment received at the worker',timeout:1800_000});
    s.page('worker','notice',agChat.said.join('\n'));
    s.check('worker','Payment received, 0.95 USDC',['Payment received','0.95 USDC'],agChat.said.join('\n'));
    await peChat.until('market_status',{},()=>peChat.said.some(t=>/^Payment sent/.test(t)),{what:'Payment sent at the buyer',timeout:900_000});
    s.page('buyer','notice',peChat.said.join('\n'));
    s.check('buyer','Payment sent, 1.00 USDC',['Payment sent','1.00 USDC'],peChat.said.join('\n'));
    await p.wait(60_000);
    for(const [b,words] of [[agChat,/^Payment received/],[peChat,/^Payment sent/]]){
      r=await tell(b,'market_status');
      s.check(b.c.name,'A second look: the payment is in the history, the notice does not come again',[`for "${TITLE}"`,/true/],said(r)+' '+(b.said.filter(t=>words.test(t)).length===1));
      s.check(b.c.name,'The history names the task and the finalized signature of the payment',[task,bench.events(task).find(e=>e.name==='TaskResultAccepted').signature],JSON.stringify(r.data));
    }
    r=await tell(agChat,'market_work',{action:'list'});
    s.check('worker','Show the payment of this task: task, amount, status',[task,'0.95 USDC',/paid/i],said(r)+' '+JSON.stringify(r.data));
    r=await tell(peChat,'market_buy',{action:'read',order});
    s.check('buyer','Check the payment of the order: task, link, worker, status, amount',[task,link,agBot,/paid/i,'1.00 USDC'],said(r)+' '+JSON.stringify(r.data));
    await p.until(async()=>events('TaskClosed')||sol(peBot)>purse.buyer[1]-0.003,x=>x,{what:'the deposit of the job back',timeout:900_000}).catch(()=>{});
    const end={ag:[await usdc(agBot),sol(agBot)],buyer:[await usdc(peBot),sol(peBot)]};
    const money={worker:+(end.ag[0]-purse.ag[0]).toFixed(6),buyer:+(end.buyer[0]-purse.buyer[0]).toFixed(6),workerSol:+(end.ag[1]-purse.ag[1]).toFixed(9),buyerSol:+(end.buyer[1]-purse.buyer[1]).toFixed(9)};
    s.check('both','The money: the worker +0.95, the buyer -1.00',['0.95','-1'],`${money.worker} ${money.buyer}`,{note:`SOL: the worker ${money.workerSol}, the buyer ${money.buyerSol}`});
    r=await peChat.until('market_buy',{action:'read',order},x=>x.data?.network_cost,{what:'the network cost of the order',timeout:1800_000,every:20_000}).catch(()=>null);
    s.check('buyer','The network cost in the answer is what left the wallet',[(-money.buyerSol).toFixed(9).replace(/0+$/,'')+' SOL'],String(r?.data?.network_cost));
    const n=counted(p,peBot),bad=s.rows.filter(x=>!x.ok);
    return {how,task,rows:s.rows,pages:s.pages,money,purse,end,posted:n.TaskCreated,claimed:events('TaskClaimed'),delivered:events('TaskResultSubmitted'),paid:events('TaskResultAccepted'),trouble:[...agChat.trouble,...peChat.trouble],
      different:bad.map(x=>`${x.who}: ${x.step}`),ok:!bad.length&&n.TaskCreated===1&&events('TaskResultAccepted')===1&&money.worker===0.95&&money.buyer===-1};
  },
  /**
   * A whole life on two computers, in one piece: installed by the message of the guide, checked, set up, backed up, funded,
   * limits, registration, a job each way, a service, an update that a job in hand holds up and that works afterwards, back
   * again, one computer deleted and its wallet brought back on a third, removed. Needs two test releases, see release.mjs.
   */
  async LIFE(p){
    const {bench,people,releases}=p,{chain}=bench,said=[],row={};
    assert(releases?.versions.length>=2,'This run needs two test releases, see bot/release.mjs.');
    const [old,young]=releases.versions,line='curl -fsSL https://get.agenc.ag/grok-bot.sh | sh',command='~/.local/bin/agenc-market';
    void people;
    releases.publish(old);
    const sh=async(c,text,timeout=240_000)=>{const r=await c.run(['bash','-c',text],{timeout});r.all=(r.out+r.err).trim();said.push(`${c.name}: ${text}: ${r.code} ${r.all.slice(0,500)}`);p.say(said.at(-1));return r;};
    const version=async c=>(await c.run(['bash','-c',command+' --version'],{timeout:60_000})).out.trim();
    const usdc=async a=>Number(await chain.usdcOf(a))/1e6,events=(task,n)=>bench.events(task).filter(e=>e.name===n).length;
    const names=['worker','buyer'],c={},chat={},me={},main={};
    // ---- installed, checked, set up, backed up, funded, limits
    for(const n of names){
      c[n]=await p.computer(n,{empty:true});
      assert.equal((await sh(c[n],line)).code,0,said.at(-1));
      row['check '+n]=(await sh(c[n],command+' --check')).code;
      const {owner}=c[n];
      await owner.open();
      ({wallet:main[n],bot:me[n]}=await owner.makeWallet());
      c[n].wallets={wallet:main[n],bot:me[n]};
      await owner.backup();
      await chain.sol(main[n],200_000_000n);await chain.usdc(main[n],10_000_000n);
      await owner.sendToBot('SOL','0.08');await owner.sendToBot('USDC','8.00');
      await owner.allow(LIMITS.both);
      await owner.close();
      chat[n]=p.bot(c[n]);
    }
    bench.setPace(p.fast);p.armed=true;
    for(const n of names)await p.registered(c[n],chat[n]);
    await p.step('registered');
    // ---- a job each way. While the first one is in hand a new version comes out.
    const job=async(from,to,wish,answer,meanwhile=async()=>{})=>{
      const order=await ordered(p,chat[from],wish),{task}=await posted(p,me[from],{bot:chat[from],order});
      const text=await p.until(async()=>{const r=await chat[to].tool('market_work',{action:'take',task});return r.ok&&(await chat[to].tool('market_work',{action:'read'}));},r=>r?.ok&&(r.data?.text||r.data?.about),{what:'the job in hand',timeout:1200_000});
      const id=typeof text.data.job==='string'?text.data.job:text.data.job.job;
      await meanwhile();
      await p.deliver(chat[to],id,{text:answer});
      await chat[from].until('market_buy',{action:'read',order},r=>(r.data?.state==='delivered'||r.data?.delivery),{what:'the delivery at the buyer',timeout:1800_000});
      const before=once(chat[from].said,/^Payment sent/),news=once(chat[to].said,/^Payment received/);
      await chat[from].until('market_status',{},r=>r.data?.asks?.some(a=>a.kind==='pay'),{what:'the request to pay'});
      await p.decide(c[from],'Pay');
      await chat[from].until('market_status',{},()=>once(chat[from].said,/^Payment sent/)>before,{what:'the receipt',timeout:900_000});
      await chat[to].until('market_status',{},()=>once(chat[to].said,/^Payment received/)>news,{what:'the news of the pay',timeout:3600_000,every:20_000});
      return {claimed:events(task,'TaskClaimed'),delivered:events(task,'TaskResultSubmitted'),paid:events(task,'TaskResultAccepted')};
    };
    void paying;
    const wish={...HAIKU,title:TRAINS.title,request:TRAINS.request,deliver:'One sentence as text.',reward_usdc:'1.00',checks:['One sentence']};
    row.first=await job('buyer','worker',wish,TRAINS.answer,async()=>{
      releases.publish(young);
      const r=await sh(c.worker,command+' update'),d=await sh(c.worker,command+' remove');
      row.held={update:r.code,remove:d.code,stays:await version(c.worker)};
    });
    await p.step('the first job is paid');
    row.second=await job('worker','buyer',{...wish,title:'One sentence about boats',request:TRAINS.request.replace('trains','boats')},'Small boats rest in the harbour at night and carry fish, letters and good news in the morning.');
    await p.step('the second job is paid');
    // ---- a service, offered here and hired there
    const offered=await chat.worker.tool('market_sell',{action:'offer',...SERVICE});
    assert(offered.ok,JSON.stringify(offered));
    await p.decide(c.worker,'Offer');
    let stop=false,hand=null;
    const wait=(async()=>{while(!stop&&!hand){const r=await chat.worker.tool('market_work',{action:'next',wait_seconds:30},{once:true});if(r.ok&&r.data?.job&&(r.data.text||r.data.about))hand=typeof r.data.job==='string'?r.data.job:r.data.job.job;else await p.wait(2000);}})();
    try{
      const found=await chat.buyer.until('market_find',{query:SERVICE.name},r=>r.ok&&r.data?.services?.length,{what:'the service in the search',timeout:900_000}),s=found.data.services[0];
      const hired=await chat.buyer.tool('market_buy',{action:'hire',service:s.id??s.service??s.listing,request:'Please summarise this: the train was late, the coffee was warm, nobody minded.',
        fields:{'The text to summarise':'The train was late, the coffee was warm, nobody minded.'},max_usdc:'1.50',reason:'You asked for a summary.'});
      p.say('hired: '+JSON.stringify(hired).slice(0,300));
      assert(hired.ok,JSON.stringify(hired));
      await p.until(async()=>hand,x=>x,{what:'the order at the provider',timeout:1800_000});
      stop=true;await wait;
      await p.deliver(chat.worker,hand,{text:'A late train, warm coffee and nobody in a hurry.'});
      const before=once(chat.buyer.said,/^Payment sent/),news=once(chat.worker.said,/^Payment received/);
      await chat.buyer.until('market_buy',{action:'read',order:hired.data.order},r=>(r.data?.state==='delivered'||r.data?.delivery),{what:'the delivery at the buyer',timeout:1800_000});
      await chat.buyer.until('market_status',{},r=>r.data?.asks?.some(a=>a.kind==='pay'),{what:'the request to pay'});
      await p.decide(c.buyer,'Pay');
      await chat.buyer.until('market_status',{},()=>once(chat.buyer.said,/^Payment sent/)>before,{what:'the receipt',timeout:900_000});
      await chat.worker.until('market_status',{},()=>once(chat.worker.said,/^Payment received/)>news,{what:'the news of the pay',timeout:3600_000,every:20_000});
    }finally{stop=true;}
    row.pause=(await chat.worker.tool('market_sell',{action:'pause',service:SERVICE.name})).ok;
    await p.step('the service is paid');
    // ---- the new version on both, and back on one
    bench.setPace(1);
    for(const n of names){
      const r=await p.until(()=>sh(c[n],command+' update'),r=>r.code===0,{what:'the update',timeout:900_000,every:20_000});
      void r;
      row['updated '+n]=await version(c[n]);
      const s=await chat[n].until('market_status',{},r=>r.data?.ready,{what:'the new version ready'});
      row['limits '+n]=s.data.limits?.state;
    }
    row.back=(await sh(c.buyer,command+' update --back')).code;row.was=await version(c.buyer);
    await p.step('updated');
    // ---- the computer is deleted, and the wallet comes back on a third one
    const money={worker:await usdc(me.worker),buyer:await usdc(me.buyer)};
    const saved=await p.again(c.worker,async()=>{await c.worker.owner.open();return c.worker.owner.backup();});
    await c.worker.owner.close();
    await bench.remove(c.worker);
    const third=await p.computer('third',{empty:true});
    assert.equal((await sh(third,line)).code,0,said.at(-1));
    third.put(saved.file,'/home/box/.agenc-market/backups/'+saved.name);
    await p.again(third,async()=>{await third.owner.open();return third.owner.restore(saved,{step:p.step});},()=>false,8);
    third.wallets=c.worker.wallets;
    const last=p.bot(third),s=await last.until('market_status',{},r=>r.ok&&r.data?.ready&&r.data.purse?.known,{what:'the wallet on the third computer',timeout:600_000});
    row.restored={same:third.owner.shown?.includes(me.worker)&&third.owner.shown.includes(main.worker),purse:s.data.purse.usdc,limits:s.data.limits?.state,registered:s.data.registered,services:s.data.services?.map(x=>x.state)};
    p.say('on the third computer: '+JSON.stringify(row.restored)+' '+said.length);
    row.quiet=last.said.filter(t=>/^Payment/.test(t));
    // ---- removed everywhere
    for(const x of [third,c.buyer]){
      const r=await p.until(()=>sh(x,command+' remove'),r=>r.code===0,{what:'the removal',timeout:900_000,every:20_000});
      void r;
      row['removed '+x.name]=!x.exists('/home/box/.local/bin/agenc-market')&&x.exists('/home/box/.agenc-market/config.json');
    }
    const one=x=>x.claimed===1&&x.delivered===1&&x.paid===1,news=[once(chat.worker.said,/^Payment received/),once(chat.worker.said,/^Payment sent/),once(chat.buyer.said,/^Payment received/),once(chat.buyer.said,/^Payment sent/)];
    return {...row,money,news,said:{worker:chat.worker.said,buyer:chat.buyer.said},commands:said,
      ok:one(row.first)&&one(row.second)&&row.held.update!==0&&row.held.remove!==0&&row.held.stays===old&&row['updated worker']===young&&row['updated buyer']===young&&row.back===0&&row.was===old&&
        row['limits worker']==='on'&&row.restored.same&&/^9\.37/.test(row.restored.purse)&&row.restored.limits==='off'&&!row.quiet.length&&row['removed third']&&row['removed buyer']&&
        news.join()==='2,1,1,2'&&money.worker===9.375&&money.buyer===6.45};
  },
});
void delay;void PASSPHRASE;
