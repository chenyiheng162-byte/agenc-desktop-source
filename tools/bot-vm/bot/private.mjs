#!/usr/bin/env node
// A private version, the way the person and the bot get it: the file attached to a chat and the commands of the page that comes
// with it. On an empty computer, over an older private version with a wallet in place, and over one that nobody set up.
//   PROTOCOL=DIR PROGRAM=FILE.so node tools/bot-vm/bot/private.mjs PAGE.md ARCHIVE [OLDER-PAGE.md OLDER-ARCHIVE]
// One line for each step with its exit code. Ends with 0 when every step did what it should.
import {existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,join} from 'node:path';
import {unpack} from './assemble.mjs';
import {Owner} from './hands.mjs';
import {Place} from './place.mjs';

const [page,archive,olderPage,older]=process.argv.slice(2);
if(!page||!archive||!process.env.PROTOCOL||!process.env.PROGRAM){
  console.error(readFileSync(import.meta.filename,'utf8').split('\n').slice(1,5).join('\n').replaceAll('// ',''));
  process.exit(2);
}
/**
 * The commands in the message of a page. A page from before the chat decided has all of them, from the name of the file to the next empty
 * line, before preview.5 in a quoted block. The short message ("run: node setup.mjs install-file FILE CHECKSUM") leaves the way to the bot.
 */
const commandsOf=file=>{
  const text=readFileSync(file,'utf8'),quoted=/^> ```\n((?:>.*\n)+?)> ```$/m.exec(text)?.[1].replace(/^> ?/gm,'');
  const block=quoted??/^F=AgenC-Grok-.*\n(?:.+\n)+/m.exec(text)?.[0],[,name,digest]=/install-file\s+(AgenC-Grok-\S+?\.tar\.gz)\s+([0-9a-f]{64})/.exec(text)??[];
  if(!block&&!name)throw Error(file+' has no commands.');
  return block??`tar -xzf ${name} agenc-market/setup.mjs && node agenc-market/setup.mjs install-file ${name} ${digest}`;
};
const versionOf=file=>/^AgenC-Grok-(.+)\.tar\.gz$/.exec(basename(file))[1];
const COMMAND='/home/box/.local/bin/agenc-market',HERE='/home/box/attached';
const work=mkdtempSync(join(tmpdir(),'bot-vm-private-'));
process.on('exit',()=>rmSync(work,{recursive:true,force:true}));
const p=await Place.open({env:{...process.env,ARCHIVE:unpack(archive,join(work,'new'))}}),rows=[];
/** `right`: what the answer has to hold. `exit` null: any code but 0. A step that says something else is shown whole. */
function step(name,{code,out,err},exit,...right){
  const text=(out+err).trim(),ok=(exit===null?code!==0:code===exit)&&right.every(r=>r instanceof RegExp?r.test(text):text.includes(r));
  rows.push(ok);
  console.log(`${ok?'ok   ':'WRONG'} exit ${code}  ${name}${ok?'':'\n'+text.replace(/^/gm,'        ')}`);
  return ok;
}
async function computer(name){
  const c=await p.bench.computer(name);
  c.owner=new Owner(c);
  c.sh=(text,o)=>c.run(['/bin/sh','-c',text],{cwd:HERE,timeout:240_000,...o});
  c.attach=file=>c.write(`${HERE}/${basename(file)}`,readFileSync(file));
  return c;
}
const now=versionOf(archive),message=commandsOf(page),NO=/(?:FAILED|no properly formatted checksum)[^]*\nNOT INSTALLED|does not have the checksum it should have\. Nothing was changed\.|not in gzip format|crc error|Unexpected EOF|Child returned status/;

const c=await computer('empty');
c.attach(archive);
step('a wrong checksum installs nothing',await c.sh(message.replace(/\b[0-9a-f](?=[0-9a-f]{63}\b)/,x=>x==='0'?'1':'0')),null,NO);
const bytes=readFileSync(archive),bad=Buffer.from(bytes);
bad[bad.length>>1]^=1;
c.write(`${HERE}/${basename(archive)}`,bad);
step('a damaged file installs nothing',await c.sh(message),null,NO);
step('nothing is there after both',{code:c.exists('/home/box/.local/share/agenc-market')||c.exists(COMMAND)?1:0,out:'',err:''},0);
c.write(`${HERE}/${basename(archive)}`,bytes);
step('the message on an empty computer',await c.sh(message),0,`AgenC ${now} is installed in /home/box/.local/share/agenc-market.`,'To finish the install, add this connector now','Command    '+COMMAND,'tell the person that AgenC is ready');
step('the message a second time',await c.sh(message),0,`AgenC ${now} is already installed. Nothing was changed.`);
step('--check',await c.run([COMMAND,'--check'],{timeout:90_000}),0,`AgenC Market ${now} on this computer`,'Everything AgenC needs works.');
{
  const r=await c.run([COMMAND,'--check','--json'],{timeout:90_000}),found=(()=>{try{return JSON.parse(r.out);}catch{return {};}})();
  // Nobody needs a screen as long as nobody asked for a passphrase of their own.
  step('--check --json',{...r,code:found.works===true&&found.version===now&&!found.findings?.some(f=>f.id==='screen')?0:1},0);
}
const chat=await p.chat(c),jobs=await chat.tool('market_open_tasks',{}),wallet=()=>c.exists('/home/box/.agenc-market/config.json');
step('open jobs in a chat, without a wallet',{code:jobs.ok===false||wallet()?1:0,out:jobs.said??'',err:''},0);
const status=await chat.tool('market_status');
step('the first question about it makes the wallet',{code:chat.p.code??(wallet()?0:1),out:status.said??'',err:''},0,/^The bot's wallet has 0\.00 USDC and 0 SOL\.$/m);
step('update',await c.run([COMMAND,'update']),0,'This is a private version of AgenC, so there is no update for it.');
step('remove',await c.run([COMMAND,'remove']),0,'AgenC was removed from this computer.');
step('nothing of it is left',{code:c.exists('/home/box/.local/share/agenc-market')||c.exists(COMMAND)?1:0,out:'',err:''},0);
await p.bench.remove(c);

if(older&&olderPage&&existsSync(older)){
  const before=versionOf(older),d=await computer('over');
  d.attach(older);d.attach(archive);
  step(`${before} by its own page`,await d.sh(commandsOf(olderPage)),0,`AgenC ${before} is installed`);
  await d.owner.open();
  const wallet=await d.owner.makeWallet();
  await d.owner.allow();
  await d.owner.close();
  const config=()=>JSON.parse(d.read('/home/box/.agenc-market/config.json')),bot=p.bot(d);
  const seen=async()=>(await bot.until('market_status',{},r=>r.ok&&r.data?.ready,{what:'the wallet',timeout:300_000,every:1000})).data;
  const first=await seen();
  step('a wallet and limits in it',{code:config().bot===wallet.bot&&first.limits?.state==='on'?0:1,out:JSON.stringify(first),err:''},0);
  step(`${now} over it, with the chat open`,await d.sh(message),0,`AgenC ${now} is installed and running.`,'Your wallet and its records were not touched.');
  const then=await seen(),version=JSON.parse((await d.run([COMMAND,'status','--json'],{timeout:60_000})).out).version;
  step('the same wallet, limits and chat',{code:config().bot===wallet.bot&&config().owner===wallet.wallet&&then.limits?.limits?.id===first.limits.limits.id&&version===now?0:1,
    out:JSON.stringify([version,config().bot,wallet.bot,then.limits]),err:''},0);
  step(`${before} does not go over ${now}`,await d.sh(commandsOf(olderPage)),0,`AgenC ${now} is installed. It is newer than this installer. Nothing was changed.`);
  step('back to the version before, and forward again',await d.sh(`${COMMAND} update --back && ${message}`),0,`AgenC ${before} is in use again and running.`,`AgenC ${now} is installed and running.`);
  step('remove',await d.run([COMMAND,'remove'],{timeout:120_000}),0,'AgenC was removed from this computer.','It stays in /home/box/.agenc-market');
  step('the message brings it back to the same wallet',await d.sh(message),0,`AgenC ${now} is installed in`,'Your wallet from before is still here, with its limits and records.');
  step('the wallet after it',{code:(await seen()).purse&&config().bot===wallet.bot?0:1,out:'',err:''},0);
  await p.bench.remove(d);

  // The older one was only looked at. In the new one the chat makes the wallet, and AgenC keeps its passphrase. A version from
  // before that would ask the person for words they never had.
  const e=await computer('late');
  e.attach(older);e.attach(archive);
  step(`${before} on a computer where nobody sets up a wallet`,await e.sh(commandsOf(olderPage)),0,`AgenC ${before} is installed`);
  step(`${now} over it`,await e.sh(message),0,`AgenC ${now} is installed`);
  const talk=p.bot(e),show=()=>talk.until('market_wallet',{action:'show'},r=>r.ok&&r.data?.address,{what:'the wallet of the chat',timeout:300_000,every:1000});
  const {address}=(await show()).data,back=await e.run([COMMAND,'update','--back'],{timeout:120_000});
  if(/ is in use again/.test(back.out))step('back to a version that knows the chat',back,0,`AgenC ${before} is in use again`);
  else step('no way back to a version that would ask for a passphrase',back,1,`AgenC ${before} is from before a wallet could be decided about in the chat.`,'Nothing was changed.');
  step('the same wallet after it',{code:(await show()).data.address===address?0:1,out:'',err:''},0);
}
await p.close();
console.log(rows.every(Boolean)?`All ${rows.length} steps are right.`:`${rows.filter(r=>!r).length} of ${rows.length} steps are WRONG.`);
process.exit(rows.every(Boolean)?0:1);
