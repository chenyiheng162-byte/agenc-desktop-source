// Which journeys run with which faults, as the contract's table asks for them, and how a result reads in one line.
const S='sleep',N='cut',OFF='off',K=['kill run','kill wallet','kill chat'],L=['lost','lost once','never lands'];
const cross=(journey,at,what,more={})=>at.flatMap(a=>what.map(w=>({journey,at:a,what:w,...more})));

const hows=(journey,list)=>list.map(how=>({journey,how}));

export const PLAIN=[{journey:'J15'},{journey:'J14'},{journey:'J3'},...hows('J3',['pays and leaves','never comes back','somebody is faster','limits end']),{journey:'J7'},{journey:'J7',how:'pays alone'},{journey:'J8'},
  ...hows('J9',['changes','turned down','disputed','cancel','nobody delivers']),...hows('J5',['yes','no','silence','somebody is faster']),{journey:'J4'},{journey:'J10'},{journey:'J10',how:'by jobs'},
  {journey:'J11'},...hows('J12',['backup after the order','backup before the order']),{journey:'J1'},{journey:'J2'},{journey:'L2'},{journey:'J13'},{journey:'J16'},{journey:'J16',how:'slow marketplace'},{journey:'J17'},{journey:'LIFE'}];

export const FAULTS=[
  // Somebody works: S N K at every step, L at every transaction.
  ...cross('J3',['registered','a job is open','land TaskClaimed','has the text','land TaskResultSubmitted','land TaskResultAccepted'],[S,N,OFF,...K]),
  ...cross('J3',['send TaskClaimed','send TaskResultSubmitted'],L),
  // Somebody buys.
  ...cross('J7',['land TaskCreated','land TaskModerationRecorded','land TaskJobSpecSet','land TaskResultSubmitted','quote Pay','land TaskResultAccepted'],[S,N,OFF,...K]),
  ...cross('J7',['quote Pay'],['kill screen']),
  ...cross('J7',['send TaskCreated','send TaskJobSpecSet','send TaskResultAccepted'],L),
  // Two computers: each of them asleep, cut off or switched off while the other goes on.
  ...['buyer','worker'].flatMap(who=>cross('J15',['land TaskCreated','land TaskJobSpecSet','land TaskClaimed','land TaskResultSubmitted','land TaskResultAccepted'],[S,N,OFF],{who})),
  // Set up with a fault at every prompt, and a wallet brought back with one in the middle.
  ...cross('J1',['first page','first passphrase','second passphrase','saving','saved'],['kill screen',OFF,S]),
  ...cross('J12',['quote code','quote restore','restoring'],['kill screen',OFF],{how:'backup after the order'}),
  // The owner decides about a job outside the limits, about changes, about a service.
  ...cross('J5',['quote Take'],[S,OFF,'kill run','kill wallet','kill screen'],{how:'yes'}),...cross('J5',['send TaskClaimed'],L,{how:'yes'}),
  ...cross('J9',['quote Ask for changes','changes wanted'],[OFF,'kill wallet'],{how:'changes',who:'buyer'}),
  ...cross('J8',['quote Offer','hired','delivered'],[S,OFF],{who:'worker'}),...cross('J8',['order at the provider'],['short sleep',OFF],{who:'worker'}),
  ...cross('J13',['updating'],[OFF]),
  // A second buyer of the same service, while a better paid job is open for anybody. Its order has one hour, so a sleep of three
  // right after the take would end it. Then two services with one name.
  ...cross('J16',['between the buyers'],[S,N,OFF,...K,'replaced'],{who:'worker'}),...cross('J16',['land TaskClaimed'],['short sleep',N,OFF],{who:'worker'}),...cross('J16',['land TaskResultSubmitted','land TaskResultAccepted'],[S,N,OFF],{who:'worker'}),
  ...cross('J17',['before the order'],[N,'kill wallet'],{who:'buyer'}),...cross('J17',['ordered'],['short sleep',OFF],{who:'buyer'}),
  // Limits are counted over a restart. Money between the wallets with a lost answer.
  ...cross('J10',['order 1'],[OFF,'kill run']),...cross('J11',['send anything'],L),
  // Grok replaces the computer: programs are gone, files stay ("replaced"), or the wallet's folder is as it was a while ago.
  ...cross('J3',['a job is open','land TaskClaimed','delivered'],['replaced']),...cross('J7',['before the order','land TaskCreated','land TaskResultAccepted'],['replaced']),
  ...cross('J12',['restored'],['replaced'],{how:'backup after the order'}),...cross('J15',['land TaskCreated'],['replaced'],{who:'buyer'}),...cross('J15',['land TaskClaimed'],['replaced'],{who:'worker'}),
  ...cross('J3',['land TaskClaimed'],['replaced older'],{from:'registered'}),...cross('J3',['delivered'],['replaced older'],{from:'has the text'}),...cross('J3',['paid'],['replaced older'],{from:'handed in'}),
  ...cross('J7',['land TaskCreated'],['replaced older'],{from:'before the order'}),...cross('J7',['land TaskResultAccepted'],['replaced older'],{from:'delivered'}),
  // The address behind a computer has used up its budget at the marketplace's connection.
  {journey:'J3',at:'the whole run',what:'busy'},{journey:'J7',at:'the whole run',what:'busy'},
];

/** The verdict of one run and what it means for a person. */
export function judge(r){
  const more=[],n=k=>Array.isArray(r[k])?r[k].reduce((x,y)=>x+y,0):r[k]??0;
  if(['posted','claimed','delivered','paid'].some(k=>n(k)>1)||(r.money&&r.money.shop< -(r.price??1)))
    return ['TWICE',`posted ${n('posted')}, claimed ${n('claimed')}, delivered ${n('delivered')}, paid ${n('paid')}`];
  if(r.crashed)return ['CRASHED',`a program of ours ended by itself ${r.crashed} times: `+(/wallet: (\w*Error: [^\n]*)/.exec(r.crash)?.[1]??'')];
  if(r.ok)return ['passes',r.refunded?'called off, the money came back, said once':r.yes>1?`the owner said yes ${r.yes} times, paid once`:r.trouble?.some(t=>/unknown_outcome/.test(t))?'an answer was unknown for a while':r.later?`handed in after ${r.later.length} answers "later"`:''];
  if((r.news??0)>1||(r.receipts??0)>1)more.push('the pay was announced more than once');
  if(r.delivered_said>1)more.push('the delivery was announced '+r.delivered_said+' times');
  if(r.stopped)return [r.at&&!r.struck?'FAULT NEVER CAME':'STUCK',r.stopped.replace(/Last answer: .*?"text":"/,'Last answer: ').slice(0,260)];
  return ['WRONG',more.join('; ')||JSON.stringify(Object.fromEntries(Object.entries(r).filter(([k])=>['posted','claimed','delivered','paid','receipts','news','gain','money','worker'].includes(k))))];
}
export const HEAD=[['Journey',r=>r.journey+(r.how?': '+r.how:'')],['Moment',r=>r.at??''],['Computer',r=>r.who??''],['Fault',r=>(r.what??'')+(r.from?', from: '+r.from:'')],['Result',r=>r.verdict],
  ['Post/claim/deliver/pay/told',r=>r.broken||r.stopped?'':[r.posted,r.claimed,r.delivered,r.paid,r.news??r.receipts].map(x=>Array.isArray(x)?x.join('+'):x??'-').join('/')],['What it means',r=>r.note],
  ['Requests to Solana',r=>Object.entries(r.requests??{}).filter(([c])=>c!=='prepare').map(([,n])=>`${n.reads}+${n.sends}`).join(', ')]];
