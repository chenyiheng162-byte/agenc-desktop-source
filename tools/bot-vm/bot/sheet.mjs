// The table of a rehearsal, for people:  node sheet.mjs OUT-FOLDER A.json B.json   (each file is what run.mjs printed)
// WORKER and BUYER in the environment name the two accounts as their owner calls them.
// Writes OUT-FOLDER/REHEARSAL-TABLE.md and one file per way with every page and answer as it was seen.
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {basename,join} from 'node:path';

const [out,...files]=process.argv.slice(2),cell=t=>String(t).replace(/\s+/g,' ').replaceAll('|','\\|').trim();
const words=e=>e.startsWith('/')?e.replace(/^\/|\/[a-z]*$/g,'').replace(/\\([.()|/])/g,'$1').replace(/ \+/g,' '):e,short=(t,n)=>t.length>n?t.slice(0,n-3)+'...':t;
mkdirSync(out,{recursive:true});
const text=[];
for(const file of files){
  const r=JSON.parse(readFileSync(file,'utf8')),bad=r.rows?.filter(x=>!x.ok)??[],who={worker:process.env.WORKER??'worker',buyer:process.env.BUYER??'buyer',both:'both'};
  const name=basename(file,'.json');
  if(r.pages)writeFileSync(join(out,name+'-pages.txt'),r.pages.join('\n'));
  text.push(`## Way ${r.how}`,'');
  if(r.stopped)text.push('**It stopped:** '+cell(r.stopped).slice(0,400),'');
  if(r.rows)text.push(`${r.rows.length} checks, ${r.rows.length-bad.length} as the script expects, ${bad.length} different. Post ${r.posted}, claim ${r.claimed}, delivery ${r.delivered}, payment ${r.paid}. `+
    `USDC: ${who.worker} ${r.money?.worker}, ${who.buyer} ${r.money?.buyer}. SOL: ${who.worker} ${r.money?.workerSol}, ${who.buyer} ${r.money?.buyerSol}. ${r.minutes} minutes from the first message to the end.`,'');
  if(r.requests)text.push('Requests: '+Object.entries(r.requests).filter(([c])=>c!=='old'&&c!=='prepare').map(([c,n])=>`${who[c]??c} ${n.reads} reads and ${n.sends} sends to Solana, ${n.market} to AgenC Market`).join('; ')+'.','');
  text.push('| At | Account | Step | Expected | Seen |','| --- | --- | --- | --- | --- |');
  for(const x of r.rows??[]){
    const at=`${Math.floor(x.at/60)}:${String(x.at%60).padStart(2,'0')}`;
    text.push(`| ${at} | ${who[x.who]??x.who} | ${cell(short(x.step,130))} | ${cell(short(x.expected.map(words).join('; '),260))} | ${x.ok?'as expected':`**different.** ${x.missing.length?'Missing: '+cell(short(x.missing.map(words).join('; '),200))+'. ':''}${x.extra.length?'Should not be there: '+cell(x.extra.map(words).join('; '))+'. ':''}Seen: ${cell(short(x.seen,260))}`}${x.note?` (${cell(short(x.note,160))})`:''} |`);
  }
  text.push('');
}
writeFileSync(join(out,'REHEARSAL-TABLE.md'),text.join('\n'));
console.log(join(out,'REHEARSAL-TABLE.md'));
