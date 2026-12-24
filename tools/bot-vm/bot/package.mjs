#!/usr/bin/env node
// AgenC the way a bot gets it, on a copy of a Grok computer: the installer from get.agenc.ag, the release page behind it, the
// check, the first question that makes the wallet, and an update and a removal in the middle of paid work. Install and update are cut
// off at random moments: kill -9, power off, a long sleep, no network. `screen`: the wallet has a passphrase of its owner instead.
//   PROTOCOL=DIR PROGRAM=FILE.so node tools/bot-vm/bot/package.mjs RELEASES grok-bot.sh [FAULTS] [screen]
// RELEASES has the files of two release pages, v0.1.39 and v0.1.40, signed with an invented key that both archives carry
// (build-bot-market.mjs --preview --feed). The script gets the checksum of the first one, as the release step does it.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {HOSTS} from '../lib/net.mjs';
import {unpack} from './assemble.mjs';
import {begin} from './chat.mjs';
import {Owner} from './hands.mjs';
import {TRAINS,counted} from './journeys.mjs';
import {Place} from './place.mjs';

const [releases,script,faults='8',way]=process.argv.slice(2);
if(!releases||!script||!process.env.PROTOCOL||!process.env.PROGRAM){
  console.error(readFileSync(import.meta.filename,'utf8').split('\n').slice(1,8).join('\n').replaceAll('// ',''));
  process.exit(2);
}
const FIRST='0.1.39',NEXT='0.1.40',COMMAND='/home/box/.local/bin/agenc-market',CA='/home/box/bench-ca.pem';
const archiveOf=v=>join(resolve(releases),'v'+v,`AgenC-Grok-${v}.tar.gz`);
const installer=readFileSync(script,'utf8').replace(/^( *release=).*$/m,'$1'+FIRST)
  .replace(/^( *digest=).*$/m,'$1'+createHash('sha256').update(readFileSync(archiveOf(FIRST))).digest('hex'));
HOSTS.push({name:'get.agenc.ag',ip:'76.76.21.40'},{name:'github.com',ip:'76.76.21.41'},{name:'release-assets.githubusercontent.com',ip:'76.76.21.42'});

const work=mkdtempSync(join(tmpdir(),'bot-vm-package-'));
process.on('exit',()=>rmSync(work,{recursive:true,force:true}));
const p=await Place.open({env:{...process.env,ARCHIVE:unpack(archiveOf(FIRST),join(work,'first'))},say:t=>console.error(t)}),{bench,people}=p;

// ---- the release page, with GitHub's redirects
let latest=FIRST;
const market=bench.market.answer.bind(bench.market),PAGE='/tetsuo-ai/agenc-desktop-releases/releases/';
bench.market.answer=async req=>{
  const {host,url}=req,file=path=>existsSync(join(releases,path))?{body:readFileSync(join(releases,path)),headers:{'content-type':'application/octet-stream'}}:{status:404,body:'Not Found'};
  const on=location=>({status:302,headers:{location}});
  if(host==='get.agenc.ag')return url==='/grok-bot.sh'?{body:installer,headers:{'content-type':'text/plain'}}:{status:404,body:''};
  if(host==='release-assets.githubusercontent.com')return file(new URL(url,'https://x').pathname.slice(1));
  if(host!=='github.com')return market(req);
  const [,tag,name]=url.startsWith(PAGE)?/^(?:download\/(v[^/]+)|latest\/download)\/([^/?]+)$/.exec(url.slice(PAGE.length))??[]:[];
  if(!name)return {status:404,body:'Not Found'};
  return tag?on(`https://release-assets.githubusercontent.com/${tag}/${name}?signed=once`):on(`https://github.com${PAGE}download/v${latest}/${name}`);
};

const c=await bench.computer('grok'),said=[],row={struck:{}};
// The other side's answers carry the time of the world, also after a night that went by in a moment.
c.net.server.prependListener('request',(_,res)=>res.setHeader('date',new Date(bench.clock.now()).toUTCString()));
c.owner=new Owner(c,{say:t=>p.say('owner: '+t)});
c.write(CA,readFileSync(bench.certs.ca));
const shell=async(text,o)=>{
  const r=await c.run(['/bin/bash','-c',text],{env:{CURL_CA_BUNDLE:CA},timeout:240_000,...o});
  p.say(`$ ${text}\n${r.out}${r.err}`.trimEnd());
  return {code:r.code,text:r.out+r.err};
};
const get=()=>shell('curl -fsSL https://get.agenc.ag/grok-bot.sh | sh'),agenc=(...words)=>shell([COMMAND,...words].join(' '));
const running=async()=>JSON.parse((await c.run([COMMAND,'status','--json'],{timeout:60_000})).out).version;
/** Start something, cut it off at a random moment, and wait until it is over. */
const KINDS=['kill','sleep','off','cut'];
async function cutOff(i,argv,most,parts){
  const what=KINDS[i%KINDS.length],run=c.run(argv,{wait:false,env:{CURL_CA_BUNDLE:CA}}),wait=Math.random()*most;
  if(await Promise.race([delay(wait,false),run.exited.then(()=>true)])===true)return p.say('It was quicker than the fault.');
  row.struck[what]=(row.struck[what]??0)+1;
  if(what==='kill')p.say(`kill -9 after ${wait.toFixed(0)} ms: ${c.crash(parts)} processes`);
  else if(what==='sleep'){p.say(`three hours asleep after ${wait.toFixed(0)} ms`);await bench.nap(c,3*3600_000);}
  else if(what==='off'){p.say(`power off after ${wait.toFixed(0)} ms`);await c.restart();}
  else{p.say(`no network after ${wait.toFixed(0)} ms`);c.cut();await delay(2500);c.restore();}
  const ended=await Promise.race([run.exited.then(()=>true),delay(200_000,false)]);
  p.say(`it said: ${(run.out+run.err).trim().split('\n').slice(-2).join(' / ')}`);
  assert(ended,'It never came to an end.');
}
const has=(r,code,...words)=>{assert.equal(r.code,code,r.text);for(const w of words)assert(r.text.includes(w),`"${w}" is missing:\n${r.text}`);};

// ---- the first install, cut off: there is no half program, and the next try works
for(let i=0;i<Number(faults);i++){
  await cutOff(i,['/bin/bash','-c','curl -fsSL https://get.agenc.ag/grok-bot.sh | sh'],700,/bash -c curl|curl|\bsh$|tar |setup\.mjs/);
  if(c.exists(COMMAND))has(await agenc('--version'),0,FIRST);
  if(i%2)has(await get(),0,FIRST);
  if(c.exists(COMMAND))has(await agenc('remove'),0,'AgenC was removed from this computer.');
}

// ---- "Read https://agenc.ag/desktop/agents.md and run AgenC on your computer."
has(await get(),0,`AgenC ${FIRST} is installed`,'To finish the install, add this connector now','Command    '+COMMAND,'tell the person that AgenC is ready');
const asked=bench.log.length;
has(await get(),0,`AgenC ${FIRST} is already installed. Nothing was changed.`);
assert.deepEqual(bench.log.slice(asked).map(r=>r.host),['get.agenc.ag'],'a second start downloads nothing');
has(await agenc('--check'),0,'Everything AgenC needs works.');

// ---- the wallet: from the first question about it, or on the owner's screen. Then a job
const buyer=await people.person({usdc:5_000_000n}),post=()=>people.post(buyer,{title:TRAINS.title,request:TRAINS.request,units:1_000_000n,seconds:3*86400});
let me,bot,job,text;
if(way==='screen'){
  await c.owner.open();
  c.wallets=await c.owner.makeWallet();
  await c.owner.allow();
  await c.owner.close();
  me=c.wallets.bot;bot=p.bot(c);
  await bench.chain.sol(me,100_000_000n);await bench.chain.usdc(me,8_000_000n);
  bench.setPace(p.fast);
  await p.registered(c,bot);
  job=await post();text=await p.nextJob(bot);
}else{
  const person=await begin(p,c,{sol:100_000_000n,usdc:8_000_000n});
  ({address:me,bot}=person);
  job=await post();text=await person.job();
}
const purse=async()=>Number(await bench.chain.usdcOf(me))/1e6;

// ---- Grok replaces the computer in the middle of the job: installed programs are gone, the files stay. The same message brings it back.
await c.kill();
rmSync(c.path('/home/box/.local'),{recursive:true,force:true});
await c.start();
has(await get(),0,`AgenC ${FIRST} is installed`,'Your wallet from before is still here, with its limits and records.');
const hand=await bot.until('market_status',{},r=>r.ok&&r.data?.jobs?.length>0,{what:'the job after the computer was replaced',timeout:600_000});
assert.equal(hand.data.jobs[0].job,text.job);

// ---- a job in hand: nothing changes, whoever asks
latest=NEXT;
has(await agenc('update'),1,'The bot has a paid job in hand.','Nothing was changed.');
has(await agenc('remove'),1,'The bot has a paid job in hand.','Nothing was removed.','--with-open-work');
assert.equal(await running(),FIRST);
await p.deliver(bot,text.job,{text:TRAINS.answer});
const events=name=>bench.events(job.task).filter(e=>e.name===name).length;
await p.until(async()=>events('TaskResultSubmitted'),x=>x,{what:'the delivery on the chain',timeout:900_000});

// ---- the update, cut off: whatever is left works for the chat, and the next try goes on
// "Run this again": a delivery that is not final yet, or a change that the start after a kill just finishes.
const back=()=>p.until(()=>agenc('update','--back'),r=>!/Run this again|Try again/.test(r.text),{what:'the way back',timeout:900_000});
has(await back(),1,'There is no earlier version on this computer.');
for(let i=0;i<Number(faults);i++){
  if(await running()===NEXT)has(await back(),0,`AgenC ${FIRST} is in use again and running.`);
  await cutOff(i,[COMMAND,'update'],6000,/setup\.mjs update/);
  // The chat that was open goes on, or Grok starts the command again.
  const s=await bot.until('market_status',{},r=>r.ok&&r.data?.ready,{what:'the bot after a fault',timeout:300_000,every:1000});
  assert.equal(s.data.setup,true);
}
await p.until(()=>agenc('update'),r=>r.text.includes(`AgenC ${NEXT} is installed and running.`)||r.text.includes(`AgenC ${NEXT} is the newest version.`),{what:'the update',timeout:600_000});
assert.equal(await running(),NEXT);
assert.deepEqual(c.list('/home/box/.local/share/agenc-market').filter(n=>!/^(?:\.download|\.replaced)/.test(n)).sort(),[FIRST,NEXT,'current','lock.sqlite','node','previous'],'something is left over');

// ---- the pay comes to the new version, and is told once
has(await agenc('remove'),1,'A delivered job is not paid yet.','Nothing was removed.');
const before=await purse(),{agent}=await p.workerOf(job.task);
await people.accept(buyer,job,agent);await people.tidy(buyer,job,agent);
const once=()=>[...bot.said,...said].filter(t=>/^Payment received/.test(t)).length;
await bot.until('market_status',{},()=>once(),{what:'the news of the pay',timeout:900_000});
const other=p.bot(c);
await other.tool('market_status');said.push(...other.said);await bot.tool('market_status');

// ---- "Remove AgenC." in one chat while another one is open
has(await p.until(()=>agenc('remove'),r=>r.code===0,{what:'the removal',timeout:600_000}),0,'AgenC was removed from this computer.','Your wallet was not deleted. It stays in /home/box/.agenc-market','remove the connector AgenC Market');
const late=await other.chat.tool('market_status').catch(error=>({message:error.message}));
assert.match(late.said??late.message??'',/AgenC was removed from this computer/);
await p.wait(20_000);
assert.deepEqual([c.find(/agenc-market\.mjs run|service\.mjs/).length,c.exists(COMMAND),c.exists('/home/box/.local/share/agenc-market'),c.exists('/home/box/.agenc-market/config.json')],[0,false,false,true]);

// ---- and back: the same wallet, the same limits, no news a second time
has(await get(),0,`AgenC ${FIRST} is installed`);
const again=p.bot(c),s=await again.until('market_status',{},r=>r.ok&&r.data?.ready&&r.data.purse?.usdc,{what:'the wallet after a new install',timeout:300_000});
said.push(...again.said);
Object.assign(row,{claimed:counted(p,me).TaskClaimed??0,delivered:events('TaskResultSubmitted'),paid:events('TaskResultAccepted'),news:once(),gain:+(await purse()-before).toFixed(6),
  limits:s.data.limits?.state,purse:s.data.purse.usdc,odd:bench.log.filter(r=>r.trouble).map(r=>r.what+' '+r.trouble.split('\n')[0]).slice(0,3)});
row.ok=row.claimed===1&&row.delivered===1&&row.paid===1&&row.news===1&&row.gain===0.95&&row.limits==='on';
console.log(JSON.stringify(row));
await p.close();
process.exit(row.ok?0:1);
