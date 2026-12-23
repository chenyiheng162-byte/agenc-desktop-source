// Runs many cases side by side, each in its own process, and prints one table.
import {spawn} from 'node:child_process';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';

/** With `out` a table that was cut off goes on where it was: rows that are there already are kept, with AGAIN=1 only the good ones. */
export async function runAll({script,cases,atOnce=3,timeout=420_000,env=process.env,judge,out,say=console.error,head,fresh=false}){
  const rows=Array(cases.length);
  let next=0,done=0;
  const kept=out&&!fresh&&existsSync(out+'.json')?JSON.parse(readFileSync(out+'.json','utf8')):[];
  const same=(r,c)=>['at','who','what','journey','how','fault','from'].every(k=>r[k]===c[k]);
  const one=async()=>{
    while(next<cases.length){
      const i=next++,c=cases[i],from=Date.now(),old=kept.find(r=>same(r,c)&&!r.broken&&(r.ok||!env.AGAIN));
      if(old){const [verdict,note]=judge(old);rows[i]={...old,verdict,note};done++;continue;}
      const child=spawn(process.execPath,[script,JSON.stringify(c)],{env,stdio:['ignore','pipe','pipe'],detached:true});
      let text='',err='';
      child.stdout.on('data',d=>text+=d);child.stderr.on('data',d=>err+=d);
      // The case's own exit cleans up after it. Only a case that hangs is ended from here, with its own group.
      const timer=setTimeout(()=>{try{process.kill(-child.pid,'SIGTERM');}catch{/* Already gone. */}},timeout);
      const code=await new Promise(r=>child.on('close',r));
      clearTimeout(timer);
      let row;
      try{row=JSON.parse(text.trim().split('\n').at(-1));}catch{row={...c,broken:`no result (${code}) `+err.slice(-400)};}
      row.seconds=Math.round((Date.now()-from)/1000);
      const [verdict,note]=row.broken?['BROKEN RUN',row.broken]:judge(row);
      rows[i]={...row,verdict,note};
      say(`${++done}/${cases.length} ${Object.values(c).join(' / ')||'no fault'}: ${verdict} (${row.seconds} s)`);
      if(out)writeFileSync(out+'.json',JSON.stringify(rows.filter(Boolean),null,1));
    }
  };
  await Promise.all(Array.from({length:Math.min(atOnce,cases.length)},one));
  const table=markdown(rows,head);
  if(out)writeFileSync(out+'.md',table);
  return {rows,table};
}
export function markdown(rows,head){
  const line=cells=>'| '+cells.map(c=>String(c??'').replace(/\|/g,'/').replace(/\s+/g,' ')).join(' | ')+' |';
  return [line(head.map(h=>h[0])),line(head.map(()=>'---')),...rows.map(r=>line(head.map(h=>h[1](r))))].join('\n')+'\n';
}
