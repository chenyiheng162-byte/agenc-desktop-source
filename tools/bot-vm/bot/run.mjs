// One journey with at most one fault. Prints one line of JSON.
//   node run.mjs '{"journey":"J7","at":"delivered","what":"kill run"}'
import {Place} from './place.mjs';
import {JOURNEYS} from './journeys.mjs';
import './rehearsal.mjs';
import './page.mjs';
import './chat.mjs';
import './more.mjs';
import './code.mjs';

const spec=JSON.parse(process.argv[2]),{journey,at,who,what}=spec,{env}=process;
const p=await Place.open({say:t=>{if(env.TALK)console.error(t);}}),{bench}=p,{kit,sdk}=bench.p;
p.spec=spec;
// "sleepy": every computer falls asleep a minute after its last answer, and the next message comes 20 minutes later.
if(what==='sleepy'){p.drowsy=Number(env.DROWSY??20)*60_000;p.awake=Number(env.AWAKE??60)*1000;}
const PARTS={'kill run':/agenc-market\.mjs run$/,'kill wallet':/service\.mjs serve/,'kill chat':/agenc-market\.mjs$/,'kill screen':/agenc-market\.mjs owner/};
let struck=false;
async function strike(){
  if(struck)return;
  struck=true;
  const c=bench.computers.get(who)??[...bench.computers.values()].at(-1);
  p.say(`FAULT ${what} on ${c.name} at ${at}`);
  // From here on the first answers of this computer are written down (chat.mjs).
  p.over=c;
  if(what==='sleep')await bench.nap(c,3*3600_000);
  else if(what==='short sleep')await bench.nap(c,15*60_000);
  else if(what==='cut'){c.cut();await p.wait(40_000);c.restore();}
  else if(what==='off'){await c.kill();await p.wait(5000);await c.start();}
  else if(what==='replaced')await p.replaced(c);
  else if(what==='replaced older')await p.replaced(c,p.older);
  else if(PARTS[what])p.say(`${c.crash(PARTS[what])} processes ended`);
  else throw Error('No such fault: '+what);
  p.say('fault over');
}
p.step=async name=>{
  p.say('· '+name);
  // "replaced older": the wallet's folder comes back as it was at this step, ten minutes before what follows.
  if(spec.from===name){p.older=p.keep(bench.computers.get(who)??[...bench.computers.values()].at(-1));await bench.pass(600_000);p.say('(a copy of the folder, ten minutes ago)');}
  if(at===name)await strike();
};
// The moment a transaction lands, before anybody has seen that it did: "land TaskClaimed". `mine` leaves out other people's.
if(at?.startsWith('land '))bench.chain.onLand.push(row=>{
  if(!struck&&p.armed&&sdk.parseAgencCoordinationEvents(row.logs).some(e=>e.eventName===at.slice(5)))void strike();
});
// Faults on a transaction, named after the event it makes: "send TaskCreated".
const INSTRUCTION={TaskCreated:'CreateTaskHumanless',TaskClaimed:'ClaimTaskWithJobSpec',TaskResultSubmitted:'SubmitTaskResult',TaskResultAccepted:'AcceptTaskResult',
  TaskJobSpecSet:'SetTaskJobSpec',TaskModerationRecorded:'RecordTaskModeration',AgentRegistered:'RegisterAgent'};
/** The signature of a sent transaction that makes this event, or null. "anything" is every transaction. */
function sent(r,event){
  const tx=kit.getTransactionDecoder().decode(Buffer.from(r.params[0],'base64'));
  if(event==='anything')return kit.getSignatureFromTransaction(tx);
  const m=kit.getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  const mark=Buffer.from(sdk[`get${INSTRUCTION[event]}DiscriminatorBytes`]());
  return m.instructions.some(ix=>Buffer.from(ix.data??[]).subarray(0,8).equals(mark))?kit.getSignatureFromTransaction(tx):null;
}
if(at?.startsWith('send '))
  bench.fault({computer:who??[...bench.computers.keys()][0],rpc:'sendTransaction',times:what==='lost once'?1:1e9,act:what==='never lands'?'drop':'lost',when:r=>{
    const signature=sent(r,at.slice(5));
    // Only the first such transaction, with all its copies.
    if(signature&&!p.unlucky){p.unlucky=signature;struck=true;p.say(`FAULT ${what} at ${at}`);}
    return signature!==null&&p.unlucky===signature;
  }});
/** Do something in the last moment before a computer's first transaction of this kind arrives. */
p.before=(event,work)=>bench.fault({computer:who??'grok',rpc:'sendTransaction',times:1,when:r=>sent(r,event)!==null,before:work});
// The address behind a computer is shared with others: so many requests a second are left for it (BUSY), the rest gets 429.
if(what==='busy'){struck=true;bench.limit(who??'grok',{perSecond:Number(env.BUSY??1.25)*p.fast,burst:10});}
if(what==='sleepy')struck=true;
let row;
try{row={...spec,struck,...await JOURNEYS[journey](p)};row.struck=struck;if(p.after)row.after=p.after;}
catch(error){
  row={...spec,struck,ok:false,stopped:error.message.slice(0,900),screen:[...bench.computers.values()].map(c=>c.owner?.w?.open?c.owner.picture().slice(0,900):'').join('\n')};
  row.said=Object.fromEntries((p.chats??[]).map((b,i)=>[b.c.name+' '+(i+1),b.said]));
  if(p.after)row.after=p.after;
  if(p.sheet)Object.assign(row,{rows:p.sheet.rows,pages:p.sheet.pages});
  if(env.TALK)console.error(error.stack);
}
row.lines=p.lines;
// A program that ended by itself, on any computer that is still there. Node.js signs such an end with its version.
for(const c of bench.computers.values())for(const name of ['run.log','owner.log']){
  const file='/home/box/.agenc-market/log/'+name,ends=c.exists(file)?c.read(file).toString().match(/Node\.js v\d+\.\d+/g)?.length??0:0;
  if(ends){row.crashed=(row.crashed??0)+ends;row.ok=false;const text=c.read(file).toString(),i=text.indexOf('Node.js v');row.crash=text.slice(Math.max(0,i-1500),i+20);}
}
if(env.TALK||!row.ok)for(const c of bench.computers.values())if(c.on&&!c.asleep)
  row['log '+c.name]=(await c.run(['bash','-c','tail -n 25 ~/.agenc-market/log/run.log ~/.agenc-market/log/owner.log; tail -n 14 ~/.agenc-market/state/events.jsonl'])).out.slice(-6000);
if(env.WIRE)for(const r of bench.log.filter(r=>r.computer===env.WIRE))console.error(((r.at-p.t0)/1000).toFixed(1)+'s',r.what.slice(0,80),r.status,r.error??'',r.params&&env.PARAMS?JSON.stringify(r.params).slice(0,140):'');
// What each computer asked of the network. The public address for Solana allows a number of reads and sends a day.
row.requests={};
for(const r of bench.log)if(!r.trouble){
  const n=row.requests[r.computer]??={reads:0,sends:0,market:0},kind=r.what==='sendTransaction'?'sends':/ /.test(r.what)?'market':'reads';
  n[kind]++;
  if(r.status===429)n.refused=(n.refused??0)+1;
}
row.minutes=Math.round((bench.clock.now()-p.t0)/60_000);
row.odd=bench.log.filter(r=>r.trouble).slice(0,3).map(r=>r.what+' '+r.trouble.split('\n')[0]);
console.log(JSON.stringify(row));
await p.close();
process.exit(0);
