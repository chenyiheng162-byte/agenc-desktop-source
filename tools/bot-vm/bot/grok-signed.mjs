#!/usr/bin/env node
// The public install line with the genuine signed files, before anything is public: get.agenc.ag and GitHub's page are played
// from local folders to copies of Grok computers. Nothing leaves this computer.
//   PROTOCOL=DIR PROGRAM=FILE.so node tools/bot-vm/bot/grok-signed.mjs STAGE grok-bot.sh OLDER-ARCHIVE [unsigned]
// STAGE holds AgenC-Grok-VERSION.tar.gz, SHA256SUMS, latest-grok-linux.yml and its .sig. `unsigned`: the signature is not there
// yet, so every install has to be refused and nothing more is tried.
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {HOSTS} from '../lib/net.mjs';
import {unpack} from './assemble.mjs';
import {Person,begin} from './chat.mjs';
import {HAIKU,POEM,TRAINS,counted,once,posted} from './journeys.mjs';
import {Place} from './place.mjs';

const [stage,script,older,unsigned]=process.argv.slice(2),FEED='latest-grok-linux.yml';
const VERSION=/^version: (\d+\.\d+\.\d+)$/m.exec(readFileSync(join(stage,FEED),'utf8'))[1],FILE=`AgenC-Grok-${VERSION}.tar.gz`;
const COMMAND='/home/box/.local/bin/agenc-market',CA='/home/box/bench-ca.pem',PAGE='/tetsuo-ai/agenc-desktop-releases/releases/';
const installer=readFileSync(script),work=mkdtempSync(join(tmpdir(),'grok-signed-'));
process.on('exit',()=>rmSync(work,{recursive:true,force:true}));
HOSTS.push({name:'get.agenc.ag',ip:'76.76.21.40'},{name:'github.com',ip:'76.76.21.41'},{name:'release-assets.githubusercontent.com',ip:'76.76.21.42'});
const p=await Place.open({env:{...process.env,ARCHIVE:unpack(join(stage,FILE),join(work,'first')),RELEASES:''},say:t=>console.error(t)}),{bench,people}=p;

/** Files that are not what was signed, by name. */
let forged={};
const files=['SHA256SUMS',FILE,FEED,FEED+'.sig'],asked=[];
const read=name=>forged[name]!==undefined?forged[name]:files.includes(name)&&existsSync(join(stage,name))?readFileSync(join(stage,name)):null;
const market=bench.market.answer.bind(bench.market);
bench.market.answer=async req=>{
  const {host,url}=req,on=location=>({status:302,headers:{location}});
  if(host==='get.agenc.ag'){asked.push('get.agenc.ag'+url);return url==='/grok-bot.sh'?{body:installer,headers:{'content-type':'text/plain'}}:{status:404,body:''};}
  if(host==='release-assets.githubusercontent.com'){
    const name=new URL(url,'https://x').pathname.split('/').pop(),body=read(name);
    asked.push(name);
    return body?{body,headers:{'content-type':'application/octet-stream'}}:{status:404,body:'Not Found'};
  }
  if(host!=='github.com')return market(req);
  const [,tag,name]=url.startsWith(PAGE)?/^(?:download\/(v[^/]+)|latest\/download)\/([^/?]+)$/.exec(url.slice(PAGE.length))??[]:[];
  if(!name||(tag&&tag!=='v'+VERSION)||!read(name))return {status:404,body:'Not Found'};
  return tag?on(`https://release-assets.githubusercontent.com/${tag}/${name}?signed=once`):on(`https://github.com${PAGE}download/v${VERSION}/${name}`);
};
const rows=[],row=(name,more='')=>{rows.push(name);console.log(`ok    ${name}${more&&'  '+more}`);};
const shell=(c)=>{
  c.write(CA,readFileSync(bench.certs.ca));
  c.net.server.prependListener('request',(_,res)=>res.setHeader('date',new Date(bench.clock.now()).toUTCString()));
  return async text=>{
    const r=await c.run(['/bin/bash','-c',text],{env:{CURL_CA_BUNDLE:CA},timeout:240_000});
    p.say(`${c.name} $ ${text}\n${r.out}${r.err}`.trimEnd());
    return {code:r.code,text:r.out+r.err};
  };
};
const LINE='curl -fsSL https://get.agenc.ag/grok-bot.sh | sh';
const has=(r,code,...words)=>{assert.equal(r.code,code,r.text);for(const w of words)assert(r.text.includes(w),`"${w}" is missing:\n${r.text}`);};

// ---- whatever is not signed stays out, and nothing of it is left
const c0=await p.computer('strange',{empty:true}),sh0=shell(c0);
const flip=b=>{const x=Buffer.from(b);x[10]=x[10]===65?66:65;return x;};
const cases=unsigned?{'no signature on the page yet':{}}:{'another signature':{[FEED+'.sig']:flip(read(FEED+'.sig'))},'no signature':{[FEED+'.sig']:null},'another update file':{[FEED]:Buffer.concat([read(FEED),Buffer.from('\n')])},
  'another archive':{[FILE]:Buffer.concat([read(FILE),Buffer.from([0])])},'another list of checksums':{SHA256SUMS:Buffer.from(read('SHA256SUMS').toString().replace(/^[0-9a-f]{8}/gm,'00000000'))}};
for(const [name,put] of Object.entries(cases)){
  forged=put;
  const r=await sh0(LINE);
  assert.notEqual(r.code,0,name+': '+r.text);
  assert(!c0.exists(COMMAND),name+' left a program');
  row('refused: '+name,r.text.trim().split('\n').at(-1).slice(0,140));
}
forged={};
if(unsigned){console.log(`${rows.length} checks, all as they should be`);process.exit(0);}

// ---- an empty computer and the public line
const c=await p.computer('grok',{empty:true}),sh=shell(c);
asked.length=0;
has(await sh(LINE),0,`AgenC ${VERSION} is installed`,'Name       AgenC Market','Command    '+COMMAND,'tell the person that AgenC is ready');
assert.deepEqual([...new Set(asked)].sort(),['get.agenc.ag/grok-bot.sh',...files].sort(),'asked for: '+asked);
row('the public line installs on an empty computer','from '+[...new Set(asked)].length+' files');
asked.length=0;
has(await sh(LINE),0,`AgenC ${VERSION} is already installed. Nothing was changed.`);
assert.deepEqual(asked,['get.agenc.ag/grok-bot.sh'],'a second start downloads nothing');
row('a second start changes and downloads nothing');
has(await sh(COMMAND+' --check'),0,'Everything AgenC needs works.');
has(await sh(COMMAND+' --version'),0,VERSION);
has(await sh(COMMAND+' update'),0,`AgenC ${VERSION} is the newest version. Nothing was changed.`);
row('its check and "Update AgenC." right after the install');

// ---- paid work with it
const buyer=await people.person({usdc:20_000_000n}),job=await people.post(buyer,{title:TRAINS.title,request:TRAINS.request,units:1_000_000n,seconds:3*86400});
const me=await begin(p,c),text=await me.job(),events=(task,k)=>bench.events(task).filter(e=>e.name===k).length;
await p.deliver(me.bot,text.job,{text:TRAINS.answer});
await p.until(async()=>events(job.task,'TaskResultSubmitted'),x=>x,{what:'the delivery on the chain',timeout:900_000});
const {agent}=await p.workerOf(job.task);
await people.accept(buyer,job,agent);await people.tidy(buyer,job,agent);
await me.until('market_status',{},()=>once(me.said,/^Payment received/),{what:'the news of the pay',timeout:900_000});
assert.equal(events(job.task,'TaskResultAccepted'),1);
row('a job taken, delivered, paid and told',`${[...me.questions.values()].length} question`);

// ---- the private version that people have now, with a wallet and an order on its way. The same public line updates it.
const b=await p.computer('tester',{empty:true}),shb=shell(b);
const first=await p.installed(b,older);
assert.equal(first.code,0,first.text);
const it=await begin(p,b);
has(await shb(COMMAND+' update'),0,'This is a private version of AgenC, so there is no update for it.');
const worker=await people.person({usdc:2_000_000n}),hand=await people.register(worker);
const placed=await it.want('market_buy',{...HAIKU,reason:undefined});
assert(placed.ok,JSON.stringify(placed));
const order=placed.order,mine=await posted(p,it.address,{bot:it.bot,order});
bench.setPace(1);
has(await shb(LINE),0,`AgenC ${VERSION}`);
const now=(await b.run([COMMAND,'--version'],{timeout:60_000})).out.trim();
assert(now.endsWith(VERSION)&&!now.includes('preview'),now);
bench.setPace(p.fast);
const next=new Person(p,b);
next.address=it.address;
const shown=await next.until('market_wallet',{action:'show'},r=>r.ok&&r.data?.address,{what:'the wallet after the update',timeout:600_000});
assert.equal(shown.data.address,it.address);
row(`${first.version} becomes ${VERSION} with the same line`,'the same wallet, its order still there');
await people.claim(worker,hand,mine);await people.deliver(worker,hand,mine,POEM);
await next.until('market_buy',{action:'read',order},r=>r.data?.state==='delivered'||!!r.data?.delivery,{what:'the delivery',timeout:900_000});
await next.pay(order);
assert.equal(events(mine.task,'TaskResultAccepted'),1);
assert.equal(counted(p,it.address).TaskCreated,1);
assert.equal(once([...it.said,...next.said],/^Payment sent/),1);
row('that order is delivered and paid once after the update');
has(await shb(COMMAND+' remove'),0,'AgenC was removed from this computer.');
row('"Remove AgenC." leaves the wallet folder',b.exists('/home/box/.agenc-market/config.json')?'':'WALLET GONE');
assert(b.exists('/home/box/.agenc-market/config.json'));
const wrong=[me,it,next].flatMap(x=>x.wrong());
assert.deepEqual(wrong,[]);
console.log(`${rows.length} checks, all as they should be`);
process.exit(0);
