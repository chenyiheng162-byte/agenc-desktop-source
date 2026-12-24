// The two people around a Grok computer. The owner: a person at the phone with the AgenC screen in Take Control.
// The bot: a chat with the connector over standard input and output, and a shell. Neither knows of the bench.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {copyFileSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

export const PASSPHRASE='seven quiet boats cross a cold lake';
const COMMAND='/home/box/.local/bin/agenc-market';

/** Where the command lies: installed, or in the unpacked archive. */
export const commandOf=c=>c.exists(COMMAND)?COMMAND:'/home/box/agenc-market/agenc-market';

export class Owner{
  constructor(computer,{say=()=>{}}={}){Object.assign(this,{c:computer,say});}
  get pace(){return this.c.clock.pace;}
  /** The bot opens the window, the person looks at the display the phone shows. */
  async open(){
    for(let i=0;;i++){
      const ask=(...more)=>this.c.run([commandOf(this.c),'owner','--open',...more],{timeout:60_000/this.pace+15_000});
      let r=await ask();
      // With several displays the bot looks at its own screenshot and names the one it sees.
      if(/--display :N/.test(r.out))r=await ask('--display',this.c.display);
      this.opened=r.out.trim()+r.err.trim();
      try{
        await this.look();
        // A window can be replaced by a bigger one a moment after it came up.
        await this.see(/AgenC Market/,20_000);
        await delay(400);
        if(!this.w.open)continue;
        return this.w;
      }catch(error){if(i>=3)throw error;this.say('opens the screen again: '+error.message.split('\n')[0].slice(0,120));}
    }
  }
  async look(timeout=15000){
    const end=Date.now()+timeout;
    for(;;){
      this.w=this.c.windows.findLast(w=>w.seen&&w.open);
      if(this.w)return this.w;
      if(Date.now()>end)throw Object.assign(Error('No AgenC window on the display the person sees. The bot was told: '+this.opened),{code:'NOBODY_SEES'});
      await delay(100);
    }
  }
  picture(){return this.w.picture().split('\n').filter(l=>l.trim()).join('\n');}
  see(what,timeout=60_000){return this.w.see(what,{timeout:timeout/this.pace+8000});}
  gone(what,timeout=60_000){
    const end=Date.now()+timeout/this.pace+8000;
    return (async()=>{while(this.w.picture().includes(what)){if(!this.w.open)return;assert(Date.now()<end,'Still on the screen: '+what);await delay(60);}})();
  }
  /** Choose a line of a menu by its words, with the letter the screen shows for it. */
  async pick(label,timeout){
    const line=new RegExp('^\\s*(?:>\\s*)?([0-9A-Za-z])\\s{1,3}[^\\n]*'+label.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'m');
    const m=await this.see(line,timeout);
    // A person needs a moment, and the screen wants to have been seen.
    await delay(700/this.pace);
    await this.w.type(m[1].toLowerCase());
    return m[0].trim();
  }
  async enter(text,{hidden=false}={}){void hidden;await delay(200/this.pace);await this.w.type(text,{gap:1});await this.w.press('enter');}
  async key(){await delay(700/this.pace);await this.w.press('enter');}

  // ---- the pages

  /** The setup: a new wallet with a passphrase typed twice. `step` hears of every prompt, for a fault to strike there. */
  async makeWallet(passphrase=PASSPHRASE,{step=async()=>{}}={}){
    await this.pick('Make a new wallet');
    await this.see('first time');await step('first passphrase');await this.enter(passphrase);
    await this.see('second time');await step('second passphrase');await this.enter(passphrase);
    await step('saving');
    return this.saved();
  }
  /** The page after the setup. It names both wallets, once. */
  async saved(){
    await this.see('Your wallet is ready',120_000);
    const text=this.picture(),keys=[...text.matchAll(/[1-9A-HJ-NP-Za-km-z]{32,44}/g)].map(m=>m[0]);
    [this.wallet,this.botWallet]=keys;
    assert(this.wallet&&this.botWallet,text);
    this.say(`wallet ${this.wallet}, bot ${this.botWallet}`);
    await this.key();
    return {wallet:this.wallet,bot:this.botWallet};
  }
  /** Say yes to the figures on the screen, then type the passphrase under them. */
  async yes(passphrase=PASSPHRASE){
    await this.pick('Yes');
    await this.see('Passphrase:');
    this.shown=this.picture();
    await this.enter(passphrase);
  }
  /**
   * What waits for you: look at one request, whose title holds `title`, and answer it.
   * `yes`: mark it, then the passphrase under the sum. `no`, `later`: without a passphrase.
   */
  async decide(title,answer='yes',{passphrase=PASSPHRASE,before=async()=>{}}={}){
    await this.home();
    // The first page of a screen that was open all the time does not show a new request. The page behind it does.
    this.stale=/Nothing waits for you/.test(this.picture());
    if(this.stale)this.say('the first page says that nothing waits');
    await this.pick(this.stale?'What waits for you':'Decide');
    const from=this.c.clock.now();
    // Several can wait. Every one that is not meant is left for later.
    for(let i=0;;i++){
      await this.see(/^\s*(?:>\s*)?[YN]\s{1,3}/m,90_000);
      // The figures come from the chain at the wallet's own pace. So long the person looked at a page without them.
      if(!i)this.waited=Math.round((this.c.clock.now()-from)/1000);
      if(this.picture().includes(title))break;
      assert(i<6,'No request about '+title+':\n'+this.picture());
      this.others=[...this.others??[],this.picture().split('\n').slice(2,3).join('').trim()];
      const before=this.picture();
      await this.pick('Later');
      for(let n=0;n<100&&this.picture()===before;n++)await delay(80);
      await delay(400);
    }
    for(let round=0;;round++){
      // A long quote has several parts. All of them are read before there can be a yes.
      this.quote=this.picture();
      for(let i=0;i<9&&/Space shows the next/.test(this.picture());i++){
        const part=this.picture();
        await delay(500/this.pace+100);
        await this.w.type(' ');
        for(let n=0;n<60&&this.picture()===part;n++)await delay(80);
        this.quote+='\n'+this.picture();
      }
      if(!round)await before(this);
      if(answer!=='yes'){
        await this.pick(answer==='no'?'No':'Later');
        await delay(800/this.pace+200);await this.gone('Please wait',90_000);await delay(200);
        this.answer=this.picture();
        return this.quote;
      }
      await this.pick('Mark yes',180_000);
      await this.see('Passphrase:',90_000);
      this.sum=this.picture();
      await this.enter(passphrase);
      await this.gone('Passphrase:',30_000);
      await this.gone('Please wait',240_000);
      this.answer=this.picture();
      this.say('answered: '+this.answer.split('\n').slice(2,6).map(l=>l.trim()).join(' / '));
      // New figures came while the person typed. They are read like the first ones.
      if(round>3||!/look again/i.test(this.answer))return this.quote;
      await this.see(/^\s*(?:>\s*)?[YN]\s{1,3}/m,90_000);
    }
  }
  /** Money, Send money to your bot. */
  async sendToBot(asset,amount){
    await this.home();
    await this.pick('Money');await this.pick('Send money to your bot');await this.pick(asset);
    await this.see('How much');await this.enter(amount);
    await this.see('At most');this.figures=this.picture();
    await this.yes();
    const m=await this.see(/Sent\b|on its way|did not|not sent|could not|not right/,120_000);
    this.say(`${amount} ${asset} to the bot: ${m[0]}`);
    this.answer=this.picture();
    await this.key();
  }
  /**
   * Money: one of its three moves. With `until:'figures'` the person stops where the figures or the refusal stand.
   * What the screen said is in `answer`.
   */
  async money(what,asset,amount,{to,passphrase=PASSPHRASE,until}={}){
    await this.home();
    await this.pick('Money');await this.pick(what,120_000);await this.pick(asset);
    if(to){await this.see('address the money goes to');await this.enter(to);}
    await this.see('How much');await this.enter(amount);
    const m=await this.see(/At most|not enough|only has|There is|needs|more than/i,120_000);
    this.answer=this.figures=this.picture();
    if(until==='figures'||!/At most/.test(m[0]))return this.answer;
    await this.pick('Yes');await this.see('Passphrase:');await this.enter(passphrase);
    await this.see(/Sent\b|Still on its way|did not|not sent|could not|not right|Nothing was sent/,180_000);
    this.answer=this.picture();
    this.say(`${what} ${amount} ${asset}: `+this.answer.split('\n').slice(2,5).map(l=>l.trim()).join(' / '));
    if(/Sent\b|Still on its way/.test(this.answer))await this.key();
    return this.answer;
  }
  /** Limits, as the page proposes them, after `change` was done to them. */
  async allow(change=async()=>{}){
    await this.home();
    await this.pick('Limits');
    await change(this);
    await this.pick('Allow this');
    await this.see('Passphrase:');this.figures=this.picture();
    await this.enter(PASSPHRASE);
    await this.gone('Passphrase:',90_000);
    await this.gone('Please wait',120_000);
    this.answer=this.picture();
    this.say('limits: '+this.answer.split('\n').slice(1,4).map(l=>l.trim()).join(' / '));
  }
  /** Backup: the code goes on paper, then the passphrase, then the file leaves the computer. Older versions want the code and the letters of the file typed again. */
  async backup(passphrase=PASSPHRASE){
    await this.home();
    const files=()=>this.c.exists('/home/box/.agenc-market/backups')?this.c.list('/home/box/.agenc-market/backups').filter(n=>/\.agencbackup$/.test(n)):[],before=files();
    await this.pick('Backup');
    await this.pick('Make a');
    await this.see('Your recovery code');
    const code=[...this.picture().matchAll(/^\s{2,}((?:[0-9A-Z]{4}\s{1,3}){2,3}[0-9A-Z]{4})\s*$/gm)].map(m=>m[1].trim().split(/\s+/)).flat().join('-');
    assert.equal(code.split('-').length,7,this.picture());
    await this.pick('I have written it down');
    if((await this.see(/Type the code|Passphrase:/))[0]==='Type the code'){await this.enter(code.toLowerCase());await this.see('Passphrase:');}
    await this.enter(passphrase);
    await this.see('get the file off this computer',180_000);
    const name=files().find(n=>!before.includes(n))??files().sort().at(-1),file=this.c.path('/home/box/.agenc-market/backups/'+name);
    const paper=join(this.c.root,'..','paper');
    mkdirSync(paper,{recursive:true});
    copyFileSync(file,join(paper,name));
    if(/It is on my phone now/.test(this.picture())){await this.pick('It is on my phone now');await this.see(/Letters|Your backup is safe/);}
    if(!/Your backup is safe/.test(this.picture()))await this.enter(/(?:AgenC-([A-Z]{4})-backup-|-([A-Z0-9]{4})\.agencbackup$)/.exec(name).slice(1).find(Boolean));
    await this.see('Your backup is safe');await this.key();
    this.say('backup '+name);
    return {file:join(paper,name),name,code};
  }
  /**
   * Which page stands behind the greeting: 'new' (no wallet yet), 'check' (one that its owner has not seen confirmed),
   * 'ready' (just saved), 'gone' (is the old computer gone?), 'backup' or 'home'.
   */
  async front(){
    const pages=[['new',/Make a new wallet/],['check',/One more check of your wallet/],['ready',/Your wallet is (?:ready|back)/],['gone',/Yes, go on here|It is gone, my passphrase/],
      ['home',/Limits: (?:on|off)/],['backup',/Make a (?:new )?backup/]];
    for(let i=0;i<6;i++){
      await this.see(/Make a new wallet|One more check of your|Your wallet is (?:ready|back)|Yes, go on here|It is gone, my passphrase|Limits: (?:on|off)|Make a (?:new )?backup|Press any key|I did not set this up/,60_000);
      const text=this.picture(),page=pages.find(([,p])=>p.test(text));
      if(page)return page[0];
      await this.key();
      await delay(1500/this.pace);
    }
    throw Error('No page to go on from:\n'+this.picture());
  }
  /**
   * On a new computer: the file, the code from paper, a new passphrase, and the word that the old computer is gone. It
   * can be cut off anywhere and goes on from the page that is there.
   */
  async restore({code},{passphrase=PASSPHRASE,step=async()=>{},before}={}){
    for(let i=0;i<8;i++){
      const page=await this.front();
      if(page==='new'){
        await this.pick('Bring back a wallet from its backup');
        await this.pick('Made ');
        await this.see('The recovery code of this backup');await step('quote code');await this.enter(code);
        await this.see('first time');await this.enter(passphrase);
        await this.see('second time');await step('quote restore');await this.enter(passphrase);
        await step('restoring');
        await this.see(/Your wallet is back/,180_000);
      }else if(page==='check'){
        this.say('the screen wants to see the passphrase once more');
        await this.pick('Type the passphrase');await this.see('Passphrase:');await this.enter(passphrase);
        await this.see(/Your wallet is (?:ready|back)/,180_000);
      }else if(page==='ready'){this.shown=this.picture();await this.key();await delay(1500/this.pace);}
      else if(page==='gone'){
        // What the person does first, such as sending money. The question is still there afterwards.
        if(before){const work=before;before=null;await work(this);continue;}
        this.asked=true;
        await this.pick(/Yes, go on here/.test(this.picture())?'Yes, go on here':'It is gone, my passphrase');
        await this.see('Passphrase:');await this.enter(passphrase);
        await this.see(/Your bot (?:works|may work) here now/,240_000);
        await this.key();
      }else break;
    }
    await this.home();
    this.say('the wallet is back');
  }
  async home(){
    // Back to the first page, from wherever.
    const there=()=>/Limits: (?:on|off)/.test(this.w.picture());
    for(let i=0;i<10&&!there();i++){
      const back=/^\s*(?:>\s*)?([0-9A-Za-z])\s{1,3}(?:Back|Later|Done|Not now|Close this|Leave)/m.exec(this.w.picture());
      if(back)await this.w.type(back[1].toLowerCase());else await this.w.press('enter');
      await delay(600/this.pace+150);
    }
    await this.see(/Limits: (?:on|off)/);
  }
  close(){return this.home().then(()=>this.pick('Close'));}
}

/** A bot in a chat that goes on whatever happens around it, the way the guide tells it to. */
export class Bot{
  // Grok names the conversation with every call, also to a command that it started again.
  constructor(place,computer){Object.assign(this,{p:place,c:computer,said:[],trouble:[],id:randomBytes(32).toString('hex')});}
  get notices(){return this.said;}
  async tool(name,args={},{patience=600_000,once=false}={}){
    const end=this.p.bench.lived()+patience;
    for(;;){
      if(this.p.bench.lived()>end)throw Object.assign(Error(`${name} ${JSON.stringify(args)} never worked. ${this.trouble.slice(-3).join(' / ')}`),{code:'LATE'});
      if(!this.c.on||this.c.asleep){await delay(100);continue;}
      try{
        if(!this.chat||this.chat.p.code!==undefined){this.chat=new Chat(this.c,this.id);await this.chat.hello();}
        while(this.p.resting&&this.c.asleep)await delay(50);
        this.p.busy++;
        const r=await this.chat.tool(name,args).finally(()=>{this.p.busy--;});
        this.said.push(...this.chat.notices.splice(0));
        if(r.ok||once||!['starting','offline','busy'].includes(r.error))return r;
        this.trouble.push(`${name}: ${r.error}`);
      }catch(error){
        this.trouble.push(`${name}: ${error.code??error.message}`);
        // Grok starts the command again for the next call.
        if(error.code!=='SILENT'||this.chat.p.code!==undefined)this.chat=null;
      }
      await delay(5000/this.p.pace);
    }
  }
  /** Look at one thing again and again until it is as `test` wants it. */
  until(name,args,test,o){return this.p.until(()=>this.tool(name,args),test,o);}
}

/** The bot's chat: what Grok starts for a command connector. */
export class Chat{
  get pace(){return this.c.clock.pace;}
  /** `conversation`: its name at Grok. Without one the connector takes itself for one. */
  constructor(computer,conversation){
    Object.assign(this,{c:computer,waiting:new Map(),id:0,notices:[],meta:conversation&&{_meta:{'gen_ai.conversation.id':conversation}}});
    this.p=computer.run([commandOf(computer)],{wait:false});
    let rest='';
    this.p.child.stdout.on('data',d=>{
      const lines=(rest+d).split('\n');rest=lines.pop();
      for(const line of lines.filter(Boolean)){
        const m=JSON.parse(line);
        if(m.method){this.#asked(m);continue;}
        const w=this.waiting.get(m.id);
        this.waiting.delete(m.id);
        if(m.error)w?.no(Object.assign(Error(m.error.message),{rpc:m.error}));else w?.yes(m.result);
      }
    });
    this.p.exited.then(()=>{for(const w of this.waiting.values())w.no(Object.assign(Error('The connector ended.'),{code:'ENDED'}));this.waiting.clear();});
  }
  /**
   * What the connector asks of the app. Grok says that it can show a question on a card, and then declines every one by itself,
   * a few milliseconds after it came (version 1.14, December 2026). Nobody has seen it, so it must count for nothing.
   */
  #asked({id,method}){
    const reply=result=>{if(this.p.code===undefined)this.p.child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\n');};
    if(method==='ping')reply({});
    else if(method==='elicitation/create')setTimeout(reply,6,{action:'decline'});
  }
  #send(method,params,timeout=70_000){
    const id=++this.id;
    return new Promise((yes,no)=>{
      const timer=setTimeout(()=>{this.waiting.delete(id);no(Object.assign(Error(method+' got no answer'),{code:'SILENT'}));},timeout/this.pace+15_000);
      this.waiting.set(id,{yes:v=>{clearTimeout(timer);yes(v);},no:e=>{clearTimeout(timer);no(e);}});
      this.p.child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
    });
  }
  async hello(){
    const r=await this.#send('initialize',{protocolVersion:'2025-06-18',capabilities:{elicitation:{form:{}}},clientInfo:{name:'grok',version:'1'}});
    this.p.child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n');
    return r;
  }
  tools(){return this.#send('tools/list',{});}
  /** One tool call. Notices are kept as the chat would show them. */
  async tool(name,args={},timeout){
    const r=await this.#send('tools/call',{name,arguments:args,...this.meta},timeout),a=r.structuredContent??{};
    for(const n of a.notices??[])this.notices.push(n.text);
    return {...a,said:r.content?.map(c=>c.text).join('\n')};
  }
  async close(){this.p.child.stdin.end();await Promise.race([this.p.ended,delay(5000)]);}
}
