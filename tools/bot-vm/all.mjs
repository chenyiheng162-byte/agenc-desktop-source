#!/usr/bin/env node
// Everything on copies of Grok computers, one table. See README.md.
//   node tools/bot-vm/all.mjs --protocol DIR --program FILE.so (--archive FILE.tar.gz | --desktop DIR) [--faults] [--only TEXT]
//        [--chat] [--install FILE.tar.gz] [--older DIR] [--releases DIR] [--bwrap genuine] [--pace 6] [--at-once 4] [--out DIR] [--again]
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {assembleBot,unpack} from './bot/assemble.mjs';
import {CHAT,CHAT_FAULTS,FAULTS,HEAD,PLAIN,judge,possible} from './bot/cases.mjs';
import {runAll} from './lib/table.mjs';

const {values:o}=parseArgs({options:{protocol:{type:'string'},program:{type:'string'},archive:{type:'string'},desktop:{type:'string'},releases:{type:'string'},bwrap:{type:'string',default:'plain'},
  pace:{type:'string',default:'6'},'at-once':{type:'string',default:'4'},only:{type:'string'},chat:{type:'boolean',default:false},install:{type:'string'},older:{type:'string'},faults:{type:'boolean',default:false},again:{type:'boolean',default:false},out:{type:'string'}}});
if(!o.protocol||!o.program||(!o.archive&&!o.desktop)||!['plain','genuine'].includes(o.bwrap)){
  console.error(readFileSync(import.meta.filename,'utf8').split('\n').slice(1,5).join('\n').replaceAll('// ',''));
  process.exit(2);
}
if(process.versions.node!=='24.24.0')console.error(`Node.js here is ${process.versions.node}. A Grok computer has 24.24.0.`);
const out=resolve(o.out??mkdtempSync(join(tmpdir(),'bot-vm-')));
mkdirSync(out,{recursive:true});
const env={...process.env,PROTOCOL:resolve(o.protocol),PROGRAM:resolve(o.program),BWRAP:o.bwrap,PACE:o.pace,...(o.again&&{AGAIN:'1'}),...(o.releases&&{RELEASES:resolve(o.releases)}),...(o.older&&{OLDER:resolve(o.older)}),...((o.install??o.archive)&&{INSTALL:resolve(o.install??o.archive)}),TALK:''};
const wanted=list=>o.only?list.filter(c=>Object.values(c).join(' ').includes(o.only)):list;
const parts=[],count={};
async function part(title,run){
  const {rows,table}=await run();
  for(const r of rows)count[r.verdict]=(count[r.verdict]??0)+1;
  parts.push(`## ${title}\n\n${table}`);
}
if(o.archive||o.desktop){
  const work=mkdtempSync(join(tmpdir(),'bot-vm-archive-'));
  process.on('exit',()=>rmSync(work,{recursive:true,force:true}));
  let archive;
  if(o.archive)archive=unpack(resolve(o.archive),work);
  else{const made=await assembleBot({desktop:resolve(o.desktop),sources:resolve(o.protocol),modules:resolve(o.protocol),out:join(work,'agenc-market')});archive=made.dir;console.error('Put together from',made.from);}
  const [plain,faults]=o.chat?[CHAT,CHAT_FAULTS]:[PLAIN,FAULTS],cases=wanted(o.faults?[...plain,...faults]:plain).filter(c=>possible(c,env));
  await part('AgenC in Grok Bot',()=>runAll({script:join(import.meta.dirname,'bot/run.mjs'),cases,atOnce:Number(o['at-once']),timeout:900_000,env:{...env,ARCHIVE:archive},judge,out:join(out,'bot'),head:HEAD}));
}
const sum=Object.entries(count).map(([k,n])=>`${n} ${k}`).join(', ');
const page=parts.join('\n')+`\n${sum}\n`;
writeFileSync(join(out,'all.md'),page);
console.log(page+join(out,'all.md'));
process.exit(Object.keys(count).every(k=>['passes','complete'].includes(k))?0:1);
