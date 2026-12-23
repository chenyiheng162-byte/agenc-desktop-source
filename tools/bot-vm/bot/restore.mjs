// J12-cut: the wallet outlives its computer, also when bringing it back is cut off in the middle. The owner makes a backup on
// the screen, the computer is deleted, and a new one gets the wallet back with the code from the owner's paper and a new
// passphrase. Two orders are in hand meanwhile. One is paid on the old computer after the backup, so that the backup knows
// less than the chain. Faults strike at the stages of coming back: at "preparing", "opening", "locking", "closing", "in place".
import assert from 'node:assert/strict';
import {existsSync,readdirSync,readFileSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {Owner} from './hands.mjs';
import {counted,HAIKU,POEM,posted} from './journeys.mjs';

const NEW_PASSPHRASE='nine paper lamps above a warm harbour';
const HOME='/home/box/.agenc-market';
const second=()=>({...HAIKU,title:'Haiku about a bridge',request:'Write a haiku about a bridge in fog. Three lines, in English.'});
/** The first page after a restore, whichever comes first. */
const ASKED=/old computer|Your bot in AgenC Market|Backup/;
/** What the screen says one after the other while a wallet comes back, and the names a fault can be given. */
const STAGES=[['Preparing the folder','preparing'],['Opening the backup','opening'],['Locking the wallet','locking'],
  ['Closing it and opening it again','closing'],['Opening it once more from its place','in place']];

/** Every file below a folder of the bench. */
const files=folder=>existsSync(folder)?readdirSync(folder,{recursive:true}).map(String).filter(name=>statSync(join(folder,name),{throwIfNoEntry:false})?.isFile()):[];
/** Key files on a computer's disk, also half written ones: where, and whether the owner's key lies there without the passphrase. */
export function keyFiles(c){
  const at=c.path(HOME);
  return files(at).filter(name=>/(?:^|\/)\.?vault\.json/.test(name)).map(name=>{
    let v={};
    try{v=JSON.parse(readFileSync(join(at,name),'utf8'));}catch{/* Half written. */}
    return {name,open:Boolean(v.keys?.main),locked:Boolean(v.owner?.keys?.main)};
  });
}
/** Transactions these wallets paid the fee of, since the chain had `from` of them. */
const sent=(p,wallets,from)=>p.bench.chain.order.slice(from).filter(row=>wallets.includes(row.open.m.staticAccounts[0])).length;

/** What the person does on whatever page they meet, until the screen says that the wallet is saved. */
async function bringBack(p,c,backup){
  const {owner}=c;
  if(!owner.w?.open)await owner.open();
  const [page]=await owner.see(/Set up the wallet for your bot|One more check of your wallet/);
  c.met.push(page);
  if(page.startsWith('One more')){
    await owner.pick('Type the passphrase');
    await owner.see('Passphrase:');
    await owner.enter(NEW_PASSPHRASE);
  }else{
    await owner.pick('Bring back a wallet from its backup');
    await owner.see('These backups are on this computer');
    await owner.pick('Made ');
    await owner.see('The recovery code of this backup');
    await owner.enter(backup.code);
    await owner.see('first time');await owner.enter(NEW_PASSPHRASE);
    await owner.see('second time');await owner.enter(NEW_PASSPHRASE);
    for(const [words,name] of STAGES){
      await owner.see(words,120_000);
      if(p.spec.at===name&&p.spec.after)await delay(p.spec.after);
      await p.step(name);
    }
  }
  await owner.see(/Saved\. Your wallet is (?:back|ready)\./,120_000);
  return owner.picture();
}

export async function J12cut(p){
  const {people,bench}=p,{chain}=bench,old=await p.ready('grok',{limits:'buy'}),first=p.bot(old);
  const {wallet,bot:purse}=old.wallets,mine=[wallet,purse];
  await chain.usdc(wallet,3_000_000n);await chain.sol(wallet,50_000_000n);
  const worker=await people.person({usdc:2_000_000n}),agent=await people.register(worker);
  // Two orders inside the limits, both taken.
  const orders=[];
  for(const wish of [HAIKU,second()]){
    const r=await first.tool('market_buy',wish);
    assert(r.ok||r.error==='unknown_outcome',JSON.stringify(r));
    const job=await p.until(()=>posted(p,purse),j=>j&&!orders.some(o=>o.task===j.task),{what:'this order on the chain',timeout:900_000});
    await people.claim(worker,agent,job);
    orders.push(job);
  }
  await p.step('two orders in hand');
  bench.setPace(1);
  const backup=await p.again(old,async()=>{if(!old.owner.w?.open)await old.owner.open();return old.owner.backup();});
  await old.owner.close();
  bench.setPace(p.fast);
  await p.step('backup made');
  // After the backup: the first order is delivered and paid. The backup does not know it.
  const [paid,open]=orders;
  await people.deliver(worker,agent,paid,POEM);
  await first.until('market_status',{},r=>r.data?.asks?.some(a=>a.kind==='pay'),{what:'the request to pay',timeout:900_000});
  await p.decide(old,'Pay');
  await p.until(async()=>bench.events(paid.task).some(e=>e.name==='TaskResultAccepted'),x=>x,{what:'the payment on the chain',timeout:900_000});
  await p.wait(60_000);
  const money=async()=>({ownerUsdc:Number(await chain.usdcOf(wallet)),ownerSol:Number(await chain.solOf(wallet)),botUsdc:Number(await chain.usdcOf(purse)),botSol:Number(await chain.solOf(purse))});
  const before=await money();
  await bench.remove(old);
  p.say('the old computer is deleted');

  // A new one. The bot put the file where the screen looks for it.
  const from=chain.order.length;
  bench.setPace(1);
  const c=await p.computer('second'),{owner}=c;
  c.met=[];
  owner.yes=words=>Owner.prototype.yes.call(owner,words??NEW_PASSPHRASE);
  c.put(backup.file,'/home/box/Downloads/'+backup.name);
  const keys=[],half=[];
  const step=p.step;
  p.step=async name=>{
    await step(name);
    // What a fault left on the disk. The owner's key is never there without the passphrase.
    if(p.spec.at!==name)return;
    keys.push(...keyFiles(c));
    half.push(...files(c.path(HOME)).filter(file=>/^new-|(?:^|\/)restoring$|vault\.json/.test(file)));
  };
  const saved=await p.again(c,()=>bringBack(p,c,backup),()=>false,6);
  assert(saved.includes(wallet)&&saved.includes(purse),'Another wallet came back:\n'+saved);
  keys.push(...keyFiles(c));
  p.say('saved: '+saved.split('\n')[1]?.trim());
  await owner.key();
  bench.setPace(p.fast);
  // Until the owner says that the old computer is gone, it only looks.
  await owner.see(ASKED);
  const page=owner.picture();
  await p.wait(120_000);
  const quiet=sent(p,mine,from),same=await money();
  await p.step('back');
  const go=/^\s*(?:>\s*)?Y\s{1,3}/m;
  if(!go.test(owner.picture())){await owner.home();await owner.pick('Let your bot work here again');}
  await owner.see(go,240_000);await owner.w.type('y');
  await owner.see('Passphrase:');await owner.enter(NEW_PASSPHRASE);
  await owner.gone('Passphrase:');await owner.see(/Your bot (?:may work|works) here now/,240_000);await owner.key();
  await owner.home();
  const home=owner.picture();
  await owner.close();
  await p.step('goes on');

  // The order that was still open: delivered now, paid with the new passphrase, once.
  const bot=p.bot(c),status=await bot.until('market_status',{},r=>r.ok&&r.data?.ready,{what:'the bot ready'});
  await people.deliver(worker,agent,open,POEM);
  await bot.until('market_status',{},r=>r.data?.asks?.some(a=>a.kind==='pay'),{what:'the request to pay on the new computer',timeout:900_000});
  await p.decide(c,'Pay','yes',{passphrase:NEW_PASSPHRASE});
  await p.until(async()=>bench.events(open.task).some(e=>e.name==='TaskResultAccepted'),x=>x,{what:'the second payment on the chain',timeout:900_000});
  // The owner's own money moves too.
  if(!owner.w?.open)await owner.open();
  await owner.sendToBot('USDC','1');
  await p.wait(180_000);
  await bot.tool('market_status');
  const end=await money(),n=counted(p,purse),last=keyFiles(c);
  const left=files(c.path(HOME)).filter(name=>/(?:^|\/)new-[0-9a-f]{12}\/|(?:^|\/)restoring$/.test(name));
  const row={met:c.met,half,quiet,same:JSON.stringify(same)===JSON.stringify(before),limits:/Limits: (\w+)/.exec(home)?.[1],bot_limits:status.data.limits?.state,
    posted:n.TaskCreated??0,paid:n.TaskResultAccepted??0,paid_first:bench.events(paid.task).filter(e=>e.name==='TaskResultAccepted').length,
    paid_second:bench.events(open.task).filter(e=>e.name==='TaskResultAccepted').length,
    worker:Number(await chain.usdcOf(worker.address))/1e6,owner_moved:(before.ownerUsdc-end.ownerUsdc)/1e6,bot_moved:(end.botUsdc-before.botUsdc)/1e6,
    key_without_passphrase:keys.filter(k=>k.open).length+last.filter(k=>k.open).length,key_files:last,left,page:page.split('\n').slice(0,12),home:home.split('\n').slice(0,14),said:bot.said};
  return {...row,ok:quiet===0&&row.same&&row.limits==='off'&&row.bot_limits==='off'&&row.posted===2&&row.paid===2&&row.paid_first===1&&row.paid_second===1&&
    row.owner_moved===1&&row.bot_moved===1&&row.key_without_passphrase===0&&left.length===0&&last.filter(k=>k.locked).length===1};
}
