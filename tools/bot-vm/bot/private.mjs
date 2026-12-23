#!/usr/bin/env node
// A private version, the way the person and the bot get it: the file attached to a chat and the commands of the page that comes
// with it, word for word. On an empty computer, and over an older private version with a wallet in place.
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
/** The commands in the message of a page: from the name of the file to the next empty line. A page before preview.5 has them in a quoted block. */
const commandsOf=file=>{
  const text=readFileSync(file,'utf8'),quoted=/^> ```\n((?:>.*\n)+?)> ```$/m.exec(text)?.[1].replace(/^> ?/gm,'');
  const block=quoted??/^F=AgenC-Grok-.*\n(?:.+\n)+/m.exec(text)?.[0];
  if(!block)throw Error(file+' has no commands.');
  return block;
};
const versionOf=file=>/^AgenC-Grok-(.+)\.tar\.gz$/.exec(basename(file))[1];
const COMMAND='/home/box/.local/bin/agenc-market',HERE='/home/box/attached';
const work=mkdtempSync(join(tmpdir(),'bot-vm-private-'));
process.on('exit',()=>rmSync(work,{recursive:true,force:true}));
const p=await Place.open({env:{...process.env,ARCHIVE:unpack(archive,join(work,'new'))}}),rows=[];
/** `right`: what the answer has to hold. A step that says something else is shown whole. */
function step(name,{code,out,err},exit,...right){
  const text=(out+err).trim(),ok=code===exit&&right.every(r=>r instanceof RegExp?r.test(text):text.includes(r));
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
const now=versionOf(archive),message=commandsOf(page),NO=/(?:FAILED|no properly formatted checksum)[^]*\nNOT INSTALLED/;

const c=await computer('empty');
c.attach(archive);
step('a wrong checksum installs nothing',await c.sh(message.replace(/^H=(.)/m,(_,x)=>'H='+(x==='0'?'1':'0'))),1,NO);
const bytes=readFileSync(archive),bad=Buffer.from(bytes);
bad[bad.length>>1]^=1;
c.write(`${HERE}/${basename(archive)}`,bad);
step('a damaged file installs nothing',await c.sh(message),1,NO);
step('nothing is there after both',{code:c.exists('/home/box/.local/share/agenc-market')||c.exists(COMMAND)?1:0,out:'',err:''},0);
c.write(`${HERE}/${basename(archive)}`,bytes);
step('the message on an empty computer',await c.sh(message),0,`${basename(archive)}: OK`,`AgenC ${now} is installed in /home/box/.local/share/agenc-market.`,'Command    '+COMMAND);
step('the message a second time',await c.sh(message),0,`AgenC ${now} is already installed. Nothing was changed.`);
step('--check',await c.run([COMMAND,'--check'],{timeout:90_000}),0,`AgenC Market ${now} on this computer`,'Everything AgenC needs works.');
{
  const r=await c.run([COMMAND,'--check','--json'],{timeout:90_000}),found=(()=>{try{return JSON.parse(r.out);}catch{return {};}})();
  step('--check --json',{...r,code:found.works===true&&found.version===now&&!found.findings?.some(f=>f.id==='screen')?0:1},0);
}
const chat=await p.chat(c),status=await chat.tool('market_status');
step('the first message makes the wallet',{code:chat.p.code??0,out:status.said??'',err:''},0,/^The bot's wallet has 0\.00 USDC and 0 SOL\.$/m);
const jobs=await chat.tool('market_open_tasks',{});
step('open jobs',{code:jobs.ok===false?1:0,out:jobs.said??'',err:''},0);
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
}
await p.close();
console.log(rows.every(Boolean)?`All ${rows.length} steps are right.`:`${rows.filter(r=>!r).length} of ${rows.length} steps are WRONG.`);
process.exit(rows.every(Boolean)?0:1);
