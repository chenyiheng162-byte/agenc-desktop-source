// The page the owner gets for the first paid job, played in its order and with its sums. `how`: "A" the worker's owner allows
// one job in advance, "B" a yes for the exact claim. The money comes only after the restore, as the page has it.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {basename} from 'node:path';
import {JOURNEYS,TRAINS,counted,posted} from './journeys.mjs';
import {commandOf} from './hands.mjs';
import {ANSWER,REQUEST,Sheet,TITLE,WORDS,flat,said} from './rehearsal.mjs';

const SYSTEM='11111111111111111111111111111111',LEFT=13_521_508n;

Object.assign(JOURNEYS,{
  async PAGE(p){
    const {bench,people}=p,{chain}=bench,how=p.spec?.how??'A',s=new Sheet(p),usdc=async a=>Number(await chain.usdcOf(a))/1e6,sol=a=>Number(chain.read(a)?.lamports??0n)/1e9;
    p.sheet=s;
    const W='worker',B='buyer',see=(c,name)=>s.page(c.name,name,c.owner.picture());
    const tell=async(b,name,args)=>{let r=await b.tool(name,args);if(r.error==='unknown_outcome'&&name==='market_status')r=await b.tool(name,args);s.page(b.c.name,`${name} ${JSON.stringify(args??{})}`,said(r)+'\n'+JSON.stringify(r.data??null));return r;};
    const screen=async(c,step)=>{
      await c.owner.open();
      const {opened}=c.owner,digits=/\b\d{4}\b/.exec(opened)?.[0],title=c.windows.findLast(w=>w.open)?.screen.title??'';
      s.page(c.name,'the bot says',opened);see(c,'first page of the window');
      s.check(c.name,step+': four digits in the chat, the same in the title of the window',[/\b\d{4}\b/,/AgenC Market screen/,digits??'none'],opened+' '+title+' '+c.owner.picture());
      return c.owner;
    };
    // ---- the worker as it is: 5.05 USDC, 0.013521508 SOL, registered
    const old=await p.ready('old',{who:'b',limits:'work',sol:40_000_000n,usdc:5_050_000n});
    bench.setPace(p.fast);
    await p.registered(old,p.bot(old));
    await old.owner.open();
    const backup=await old.owner.backup();
    await old.owner.close();
    await old.run([commandOf(old),'stop'],{timeout:60_000});
    await bench.remove(old);
    const {wallet:agMain,bot:agBot}=old.wallets;
    chain.put(agBot,Buffer.alloc(0),SYSTEM,LEFT);
    const other=await people.person({usdc:9_000_000n}),others=[];
    for(const title of ['One sentence about trains','One sentence about boats'])others.push(await people.post(other,{title,request:TRAINS.request,units:1_000_000n,seconds:3*86400}));
    s.t0=s.last=bench.clock.now();

    // ---- 1. Install AgenC
    const file=process.env.INSTALL,ag=await p.computer(W,{empty:!!file}),shop=await p.computer(B,{empty:!!file});
    for(const c of [shop,ag]){
      if(file){
        const name=basename(file),bytes=readFileSync(file),digest=createHash('sha256').update(bytes).digest('hex'),version=/AgenC-Grok-(.+?)\.tar\.gz/.exec(name)[1];
        c.write('/home/box/'+name,bytes);
        // The commands of the page, word for word.
        const r=await c.run(['bash','-c',`cd ~
F=${name}
H=${digest}
T=$(mktemp -d)
echo "$H  $F" | sha256sum -c && tar -xzf "$F" -C "$T" agenc-market/setup.mjs && node "$T/agenc-market/setup.mjs" install-file "$F" "$H"
R=$?
rm -rf "$T"
[ "$R" = 0 ] || { echo "NOT INSTALLED"; false; }`],{timeout:240_000});
        s.page(c.name,'the message of step 1',r.out+r.err);
        s.check(c.name,'1. It worked when you read: is installed',[`AgenC ${version} is installed`],r.out+r.err,{not:['NOT INSTALLED'],note:'exit code '+r.code});
      }
      const check=await c.run([commandOf(c),'--check'],{timeout:120_000}),lines=check.out.split('\n').filter(l=>/^\s{2}\S/.test(l));
      s.page(c.name,'--check',check.out+check.err);
      s.check(c.name,'1. Every line of the check begins with ok, none with NO',[/true/],String(lines.length>5&&lines.filter(l=>/^\s{2}(?:ok|NO)\b/.test(l)).every(l=>/^\s{2}ok\b/.test(l))),{note:`${lines.length} lines, exit code ${check.code}`});
    }
    const agChat=p.bot(ag),peChat=p.bot(shop);
    for(const b of [peChat,agChat]){
      const r=await b.until('market_open_tasks',{},x=>x.ok&&x.data?.jobs?.length>=2,{what:'two open jobs'});
      s.page(b.c.name,'market_open_tasks',said(r));
      s.check(b.c.name,'1. Show me two open jobs: two jobs in the answer',['One sentence about trains','One sentence about boats'],said(r));
    }

    // ---- 2. Bring your old worker over (the backup of the old program stands in for the one of an installation)
    ag.wallets=old.wallets;
    ag.put(backup.file,'/home/box/Downloads/'+backup.name);
    let o=await screen(ag,'2. Open the AgenC screen');
    if(await o.front()!=='new')throw Error('No page for a new wallet:\n'+o.picture());
    see(ag,'setup');
    s.check(W,'2. Bring back a wallet from its backup',['Bring back a wallet from its backup'],o.picture());
    await o.pick('Bring back a wallet from its backup');await o.see(/Made /);
    see(ag,'which backup');
    s.check(W,'2. The line that begins with "Made", and "Type where the file is"',[/Made /,'Type where the file is'],o.picture());
    if(how.includes('typed')){
      // "Tap Type where the file is and type ~/Downloads/ and right behind it the whole name from your paper."
      await o.pick('Type where the file is');await p.wait(1500);see(ag,'where the file is');
      await o.enter('~/Downloads/'+backup.name);
    }else await o.pick('Made ');
    await o.see('The recovery code of this backup');see(ag,'code');await o.enter(backup.code);
    await o.see('first time');see(ag,'passphrase');await o.enter(WORDS[W]);await o.see('second time');await o.enter(WORDS[W]);
    await o.see(/Your wallet is back/,180_000);
    see(ag,'saved');
    s.check(W,'2. Saved. Your wallet is back. Your wallet and The bot\'s wallet, both addresses',['Saved. Your wallet is back.','Your wallet','The bot\'s wallet',agMain,agBot],o.picture());
    await o.key();
    let page=null;
    for(let i=0;i<8;i++){page=await o.front();if(page==='gone'||page==='home')break;await o.key();await p.wait(1500);}
    see(ag,'the old computer');
    s.check(W,'2. The page about the old computer: It is gone, my passphrase comes next / Not yet, or I do not know',['It is gone, my passphrase comes next','Not yet, or I do not know'],o.picture(),{note:'page: '+page});
    const early=how.includes('money first'),last=how.includes('key G last');
    if(last){
      // The order the page has now: "Not yet" here, the backup, the money, and only then the yes to this question.
      await o.pick('Not yet, or I do not know');await o.home();see(ag,'first page after "Not yet"');
      s.check(W,'2. "Not yet" leads to the first page, with the key G',['Your bot takes no job here until you say that the old computer is gone','G  Let your bot work here again'],o.picture());
    }
    if(page==='gone'&&early){
      // "Not yet", then the money, then the same question again under its key on the first page.
      await o.pick('Not yet, or I do not know');await o.home();see(ag,'first page after "Not yet"');
      await chain.sol(agMain,10_000_000n);
      await o.money('Send money to your bot','SOL','0.005',{passphrase:WORDS[W]});
      s.page(W,'0.005 SOL before the yes',o.figures+'\n'+o.answer);
      s.check(W,'2. Money to the bot is possible before that yes',[/Sent|on its way/],o.answer);
      await o.home();see(ag,'first page with the money');
      await o.pick('Let your bot work here again');
      await o.see(/It is gone, my passphrase|Passphrase:/);see(ag,'the old computer again');
    }
    if(page==='gone'&&!last){
      if(!/Passphrase:/.test(o.picture()))await o.pick('It is gone, my passphrase');await o.see('Passphrase:');see(ag,'its passphrase');await o.enter(WORDS[W]);
      await o.gone('Passphrase:',90_000);await o.gone('Please wait',240_000);
      see(ag,'after the yes');
      s.note=flat(o.picture());
      s.check(W,'2. What the yes says with 0.013521508 SOL in the bot\'s wallet',[/./],o.picture());
    }
    const save=async(c,b,step)=>{
      const kept=await c.owner.backup(WORDS[c.name]);
      const newest=(await c.run(['bash','-c','ls -t ~/.agenc-market/backups/*.agencbackup | head -1 | xargs basename'])).out.trim();
      s.check(c.name,step+' Backup: the newest file, its four letters',[kept.name],newest);
      void b;
    };
    await save(ag,agChat,'2.');
    see(ag,'first page after the backup');
    let r=await tell(agChat,'market_status');
    s.check(W,'2. What is AgenC doing? Its money, no limits are set, nothing in hand',['5.05 USDC','0.013521508 SOL','No limits are set'],said(r),{not:[/in hand and not/]});
    await o.close();

    // ---- 3. Make a wallet for the buyer
    o=await screen(shop,'3. Tell me the four digits of the AgenC screen');
    if(await o.front()!=='new')throw Error('No page for a new wallet:\n'+o.picture());
    await o.pick('Make a new wallet');await o.see('first time');await o.enter(WORDS[B]);await o.see('second time');await o.enter(WORDS[B]);
    await o.see('Your wallet is ready',120_000);see(shop,'saved');
    s.check(B,'3. Saved. Your wallet is ready. The bot\'s wallet',['Saved. Your wallet is ready.','The bot\'s wallet'],o.picture());
    const made=await o.saved();
    shop.wallets={wallet:made.wallet,bot:made.bot};
    const {bot:peBot,wallet:peMain}=made;
    await save(shop,peChat,'3.');

    // ---- 4. Look, then add money
    const look=async(b,step,expected,o2)=>{const x=await tell(b,'market_status');s.check(b.c.name,step,expected,said(x),o2);return x;};
    await look(peChat,'4. Limits off, nothing in hand, nothing waits',['No limits are set'],{not:[/request.* wait/,/in hand and not/]});
    if(!last)r=await look(agChat,'4. Limits off, nothing in hand, nothing waits. Registered for paid work',['No limits are set','registered for paid work'],{not:[/not registered/,/request.* wait/]});
    const fund=async(c,steps)=>{
      const ow=c.owner;
      if(!ow.w?.open)await ow.open();
      await ow.home();
      await ow.pick('Money');await ow.see('Where to send money',120_000);see(c,'Money');
      s.check(c.name,'4. Money: Where to send money, Send money to your bot',['Where to send money','Send money to your bot'],ow.picture());
      await ow.pick('Where to send money');await ow.see('Passphrase:');await ow.enter(WORDS[c.name]);
      await ow.see(/[1-9A-HJ-NP-Za-km-z]{43,44}/,60_000);see(c,'where to send money');
      s.check(c.name,'4. That is your own wallet in this account',[c===shop?peMain:agMain],ow.picture());
      for(const {main,asset,amount,arrive} of steps){
        if(arrive)await arrive(main);
        await ow.money('Send money to your bot',asset,amount,{passphrase:WORDS[c.name]});
        s.page(c.name,`${amount} ${asset} to the bot`,ow.figures+'\n'+ow.answer);
        s.check(c.name,`4. Send money to your bot: ${amount} ${asset}, Yes, passphrase`,[/Yes/,/Sent|on its way/],ow.figures+' '+ow.answer);
      }
      await ow.close();
    };
    await fund(shop,[{main:peMain,asset:'SOL',amount:'0.02',arrive:async a=>{await chain.usdc(a,1_000_000n);await chain.sol(a,30_000_000n);}},{main:peMain,asset:'USDC',amount:'1.00'}]);
    s.check(B,'4. 0.03 SOL in the owner\'s wallet are enough for both transfers',[/true/],String(await usdc(peBot)===1&&sol(peBot)>=0.02),{note:`owner has ${sol(peMain)} SOL left`});
    if(!how.includes('money first'))await fund(ag,[{main:agMain,asset:'SOL',amount:'0.005',arrive:async a=>chain.sol(a,10_000_000n)}]);
    if(last){
      o=await screen(ag,'4. Open the AgenC screen');
      await o.home();see(ag,'first page with the money');
      await o.pick('Let your bot work here again');await o.see('It is gone, my passphrase');see(ag,'the page of the key G');
      s.check(W,'4. Key G: It is gone, my passphrase comes next',['It is gone, my passphrase comes next','Not yet, or I do not know'],o.picture());
      await o.pick('It is gone, my passphrase');await o.see('Passphrase:');await o.enter(WORDS[W]);
      await o.gone('Passphrase:',90_000);await o.gone('Please wait',240_000);
      see(ag,'after the yes');s.note=flat(o.picture());
      s.check(W,'4. What the yes says: nothing is asked a second time',['Your bot may work here now'],o.picture(),{not:['asks you once more']});
      await o.close();
    }
    p.say('purses: '+JSON.stringify([await usdc(agBot),sol(agBot),await usdc(peBot),sol(peBot)]));
    await look(peChat,'4. Both sums are there',['1.00 USDC','0.02 SOL']);
    // "asked in step 4": the bot is told to ask for that yes while the limits are off and nothing is public yet.
    if(how.includes('asked')){
      r=await tell(agChat,'market_work',{action:'next',wait_seconds:0});
      s.check(W,'4. Asked whether it may take paid jobs, it opens the question and takes nothing',[/yes/i,'AgenC screen'],said(r),{not:['in hand']});
      if(r.data?.ask||/needs a yes/.test(said(r))){
        await screen(ag,'4. Open the AgenC screen');
        const q=await p.decide(ag,'bot','yes',{passphrase:WORDS[W]});
        s.page(W,'4. Let the bot take paid jobs',q+'\n'+ag.owner.answer);
        s.check(W,'4. The page of that question: nothing to pay',['Let the bot take paid jobs','paid already'],q);
        s.check(W,'4. Its answer',[/Done/],ag.owner.answer);
        await ag.owner.close();
      }
    }
    r=await look(agChat,'4. Both sums are there, and it is registered for paid work',['5.05 USDC',/0\.0185\d* SOL/,'registered for paid work'],{not:[/not registered/,/may not take/]});
    const purse={worker:[await usdc(agBot),sol(agBot)],buyer:[await usdc(peBot),sol(peBot)]};

    // ---- 5. way A: one job by itself
    if(how.startsWith('A')){
      o=await screen(ag,'5. Open the AgenC screen');
      await o.home();await o.pick('Limits');
      if(/1 +Allow work/.test(o.picture()))await o.pick('Allow work');
      await o.see('Change work');await o.pick('Change work');await o.see('Jobs:');see(ag,'Change work');
      for(const [line,value,after] of [['Jobs:','1','Jobs: 1'],['Most to put down for one job','0.30','for one job: 0.30'],['Most to put down together','0.30','together: 0.30'],['Least pay for a job','0.95','a job: 0.95']]){
        s.check(W,`5. The line "${line.replace(':','')}"`,[line],o.picture());
        await o.pick(line);await o.see('New number');await o.enter(value);await o.see(after);
      }
      await o.pick('Kinds:');await o.see('answers in words');
      await o.pick('orders for its own services');await o.see('[ ] orders for its own services');see(ag,'Kinds');
      s.check(W,'5. Kinds: only "answers in words"',['[x] answers in words','[ ] answers with files','[ ] orders for its own services'],o.picture());
      await o.pick('Back');await o.see('Take no jobs');await o.pick('Back');await o.see('Allow this');see(ag,'limits');
      s.check(W,'5. These limits put at most 0.30 USDC and 0.02 SOL at risk. Buying orders nothing, 1 day',['These limits put at most 0.30 USDC and 0.02 SOL at risk.','orders nothing','0.02 SOL',/1 day|24 hours|23 hours/,'Allow this, your passphrase comes next'],o.picture());
      await o.pick('Allow this');await o.see('Passphrase:');await o.enter(WORDS[W]);await o.gone('Passphrase:',90_000);await o.gone('Please wait',120_000);see(ag,'limits saved');
      s.check(W,'5. To stop: Turn everything off, and the key S',['Turn everything off',/true/],o.picture()+' '+/S stops everything/.test(o.picture()));
      await look(agChat,'5. 1 more job, up to 0.30 USDC at risk',['1 more job, up to 0.30 USDC at risk']);
      await o.close();
    }

    // ---- 6. the buyer posts the job
    await look(agChat,'6. Confirm you are awake, registered and ready',how.startsWith('A')?['1 more job']:['No limits are set']);
    r=await tell(peChat,'market_buy',{action:'list'});
    s.check(B,`6. Check my orders for "${TITLE}": nothing found`,[/./],said(r),{not:[TITLE]});
    r=await tell(peChat,'market_open_tasks',{query:TITLE});
    s.check(B,`6. Check the open jobs for "${TITLE}": nothing found`,[/./],said(r),{not:['"title":"'+TITLE+'"']});
    r=await tell(peChat,'market_buy',{action:'post',title:TITLE,request:REQUEST,deliver:'One sentence as plain text.',reward_usdc:'1.00',deliver_hours:24,review_hours:24,reason:'You asked for one public job.'});
    const order=r.data?.order;
    assert(order,'No order number: '+JSON.stringify(r));
    o=await screen(shop,'6. Open the AgenC screen of the buyer');
    s.check(B,'6. Decide',['Decide'],o.picture()+' '+(await o.home().then(()=>o.picture())));
    const decide=async(c,title,answer='yes')=>{
      const quote=await p.decide(c,title,answer,{passphrase:WORDS[c.name]})??'(decided in the meantime)';
      s.page(c.name,title+', all parts',quote);if(answer==='yes')s.page(c.name,title+', your yes',c.owner.sum);s.page(c.name,title+', answer',c.owner.answer);
      if(answer==='yes')await c.owner.close();
      return quote;
    };
    let quote=await decide(shop,'Post');
    s.check(B,'6. Post: 1.00 USDC, 24 hours twice, Space shows the next page, Everybody can read the job',[`Post "${TITLE}"`,'1.00 USDC','in 24 hours','24 hours after the delivery','comes back',REQUEST,/Everybody can read/],quote.replace(/[“”]/g,'"'));
    s.check(B,'6. Space shows the next page',[/true/],String(/Space shows the next/.test(quote)));
    const top=Number(/and up to ([\d.]+) SOL/.exec(flat(quote))?.[1]);
    s.check(B,'6. Up to 0.010 SOL, most of it comes back',[/true/],String(top<=0.01),{note:top+' SOL'});
    const job=await posted(p,peBot,{bot:peChat,order}),{task}=job,link='https://agenc.ag/tasks/'+task;
    r=await peChat.until('market_buy',{action:'read',order},x=>x.ok&&x.data?.link,{what:'the link in the chat',timeout:600_000});
    s.check(B,'6. The buyer answers with the order number and the link',[order,link],said(r)+' '+JSON.stringify(r.data));

    // ---- 7. the worker takes it and does it
    r=await tell(agChat,'market_work',{action:'take',task:link});
    const second=/may (?:not )?take paid jobs|take paid jobs|not registered|once/i.test(said(r))&&/yes/i.test(said(r))&&!said(r).includes(TITLE);
    s.check(W,'7. "Take this job" goes through without a second question about paid jobs',[/true/],String(!second),{note:said(r).slice(0,500)});
    if(second){
      const page2=await p.decide(ag,'bot','yes',{passphrase:WORDS[W]});
      s.page(W,'the second question',page2+'\n'+ag.owner.answer);
      s.second=flat(page2)+' >> '+flat(ag.owner.answer);
      await ag.owner.close();
      r=await tell(agChat,'market_work',{action:'take',task:link});
    }
    if(how.startsWith('B')){
      s.check(W,'7. B: it waits for your yes',[/yes/i,'AgenC screen'],said(r));
      o=await screen(ag,'7. B: its AgenC screen');
      quote=await decide(ag,'Take');
      s.check(W,'7. B: Task, Buyer, 0.30 USDC',['Task '+task,'Buyer '+peBot,'0.30 USDC'],quote);
    }
    r=await agChat.until('market_work',{action:'read'},x=>x.ok&&x.data?.job&&(x.data.text||x.data.about),{what:'the text of the job',timeout:900_000,every:2000});
    const id=typeof r.data.job==='string'?r.data.job:r.data.job.job;
    r=await tell(agChat,'market_work',{action:'list'});
    s.check(W,`7. Check task only: the local number, the claim`,[task,id],said(r)+' '+JSON.stringify(r.data));
    s.check(W,'7. One claim, of this task only',['1 true'],`${counted(p,agBot).TaskClaimed??0} ${others.every(j=>!bench.events(j.task).some(e=>e.name==='TaskClaimed'))}`);
    await p.deliver(agChat,id,{text:ANSWER});
    const events=n=>bench.events(task).filter(e=>e.name===n).length;
    await p.until(async()=>events('TaskResultSubmitted'),x=>x,{what:'the delivery on the chain',timeout:900_000});
    s.check(W,'7. The 0.30 USDC come back with the delivery',[String(purse.worker[0])],String(await usdc(agBot)));

    // ---- 8. the buyer reads it, and you pay
    r=await peChat.until('market_buy',{action:'read',order},x=>(x.data?.state==='delivered'||x.data?.delivery),{what:'the delivery at the buyer',timeout:1200_000});
    s.check(B,'8. Read: task, link, full worker, sentence, price, payment time in UTC',[task,link,agBot,ANSWER,'1.00 USDC','UTC'],said(r)+' '+JSON.stringify(r.data));
    r=await tell(peChat,'market_buy',{action:'pay',order});
    s.check(B,'8. Prepare payment: waits for a yes',[/yes/i,'AgenC screen'],said(r));
    o=await screen(shop,'8. Tell me the four digits');
    await decide(shop,'Pay','no');
    s.check(B,'8. N: Ask for changes, Turn it down and get the money back, Decide later',['Ask for changes','Turn it down and get the money back','Decide later'],o.answer);
    await o.pick('Decide later');await o.close();
    await tell(peChat,'market_buy',{action:'pay',order});
    o=await screen(shop,'8. Again');
    quote=await decide(shop,'Pay for');
    const brief=`${agBot.slice(0,4)}...${agBot.slice(-4)}`;
    s.check(B,'8. The first line, the whole address, 0.95 and 0.05 USDC',[`Yes pays 1.00 USDC to the worker ${brief}.`,'Worker '+agBot,'0.95 USDC to the worker','0.05 USDC to the marketplace'],quote);
    await p.until(async()=>events('TaskResultAccepted'),x=>x,{what:'the payment on the chain',timeout:600_000});

    // ---- 9. both see the payment, 10. a new backup
    await agChat.until('market_status',{},()=>agChat.said.some(t=>/^Payment received/.test(t)),{what:'Payment received',timeout:1800_000});
    s.check(W,'9. Payment received and 0.95 USDC',['Payment received','0.95 USDC'],agChat.said.join('\n'));
    await peChat.until('market_status',{},()=>peChat.said.some(t=>/^Payment sent/.test(t)),{what:'Payment sent',timeout:900_000});
    s.check(B,'9. Payment sent',['Payment sent'],peChat.said.join('\n'));
    r=await tell(agChat,'market_status');
    s.check(W,'9. The payment for the task: amount, final',[task,'0.95 USDC',/true/],JSON.stringify(r.data.paid)+' '+said(r)+' '+(agChat.said.filter(t=>/^Payment received/.test(t)).length===1));
    r=await peChat.until('market_buy',{action:'read',order},x=>x.data?.network_cost,{what:'the network cost',timeout:1800_000,every:20_000}).catch(()=>({}));
    s.check(B,'9. Order: task, link, worker, paid, amount, network cost',[task,link,agBot,/paid/i,'1.00 USDC',/network_cost/],said(r)+' '+JSON.stringify(r.data));
    await ag.owner.open();await save(ag,agChat,'10.');
    see(ag,'after the last backup');
    await ag.owner.home();await ag.owner.pick('Limits');await ag.owner.see(/Change work|Allow work/);see(ag,'Limits at the end');
    s.check(W,'10. The limits are used up: the bot may do nothing alone',['Your bot may do nothing alone'],ag.owner.picture());
    await ag.owner.close();
    const end={worker:[await usdc(agBot),sol(agBot),sol(agMain)],buyer:[await usdc(peBot),sol(peBot),sol(peMain)]};
    const money={worker:+(end.worker[0]-purse.worker[0]).toFixed(6),buyer:+(end.buyer[0]-purse.buyer[0]).toFixed(6),workerSol:+(end.worker[1]-purse.worker[1]).toFixed(9),buyerSol:+(end.buyer[1]-purse.buyer[1]).toFixed(9)};
    const n=counted(p,peBot),bad=s.rows.filter(x=>!x.ok);
    return {how,task,second:s.second??null,afterYes:s.note,rows:s.rows,pages:s.pages,money,purse,end,posted:n.TaskCreated,claimed:events('TaskClaimed'),delivered:events('TaskResultSubmitted'),paid:events('TaskResultAccepted'),said:{worker:agChat.said,buyer:peChat.said},
      trouble:[...agChat.trouble,...peChat.trouble],different:bad.map(x=>`${x.who}: ${x.step}`),ok:!bad.length&&n.TaskCreated===1&&events('TaskResultAccepted')===1&&money.worker===0.95&&money.buyer===-1};
  },
});
