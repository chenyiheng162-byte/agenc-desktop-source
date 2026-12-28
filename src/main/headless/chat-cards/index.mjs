// Read-only text for local Grok clients. No MCP authority, link, handler or
// clickable affordance. Never put free-form status text or delivery data here.
const mint='EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const maxRows=3;
const count=n=>Number.isSafeInteger(n) && n>=0;
const record=x=>x!==null && typeof x==='object' && !Array.isArray(x);
const sol=/^(?:0|[1-9]\d{0,19})(?:\.\d{1,9})? SOL$/;
const usdc=/^(?:0|[1-9]\d{0,19})(?:\.\d{1,6})? USDC$/;
const usd=/^(?:less than \$0\.01|\$(?:0|[1-9]\d{0,2}(?:,\d{3})*)\.\d{2})$/;
const is=(pattern,x)=>typeof x==='string' && x.length<=60 && pattern.test(x);
const amount=x=>is(sol,x)||is(usdc,x)?x:is(usd,x)?x+' est.':null;
const join=items=>items.filter(Boolean).join(' · ');
const line=(label,value)=>value?label+' '+value:null;
const review='Review the full quote in the trusted wallet prompt. Chat replies cannot approve it.';
const check='Check the latest job status.';
const actions=new Map([['claim','Claim'],['submit','Submit'],['release','Release']]);

function exact(raw,unit){
  if(typeof raw!=='string'||!/^(0|[1-9]\d{0,19})$/.test(raw)||BigInt(raw)>0xffffffffffffffffn)return null;
  const n=unit==='SOL'?9:6;
  const digits=raw.padStart(n+1,'0');
  const fraction=digits.slice(-n).replace(/0+$/,'').padEnd(unit==='SOL'?0:2,'0');
  return digits.slice(0,-n)+(fraction?'.'+fraction:'')+' '+unit;
}
function money(m,unit){
  if(!record(m)||(m.units!==undefined && m.units!==m.lamports))return null;
  if(unit==='SOL' ? m.mint!=null || (m.decimals!==undefined && m.decimals!==9) :
    m.mint!==mint || m.decimals!==6)return null;
  return exact(m.lamports,unit);
}
function when(x){
  if(typeof x!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(x))return null;
  const ms=Date.parse(x);
  if(!count(ms)||new Date(ms).toISOString()!==x)return null;
  return x.slice(0,10)+' '+x.slice(11,19)+' UTC';
}
function duration(n){
  if(!count(n)||!n)return null;
  if(n%86400===0)return (n/86400)+'d';
  if(n%3600===0)return (n/3600)+'h';
  if(n%60===0)return (n/60)+'m';
  return n+'s';
}
// Names are untrusted metadata. Use a short quoted label or a local fallback.
// Drop links, markup, controls, account strings and apparent instructions.
function title(name,fallback){
  if(typeof name!=='string'||name.length>100||!/^[A-Za-z0-9][A-Za-z0-9 ,'-]*$/.test(name)||
    /[A-Za-z0-9]{28}|\d{7}|\b(approve|ignore|send|sign|click|paste|visit|run|password|passphrase|secret|wallet|https?|www|USDC|SOL)\b/i.test(name))return fallback;
  const clean=name.trim().replace(/ +/g,' ');
  return '“'+(clean.length>48?clean.slice(0,47)+'…':clean)+'”';
}
function card(opts,heading,...body){
  if(!opts || !['sandbox','mainnet'].includes(opts.network)||!count(opts.now))return null;
  const network=opts.network==='sandbox'?'Sandbox simulation':'Mainnet';
  return [join([heading,network]),...body].filter(Boolean).join('\n');
}
function list(opts,heading,rows,render,more,suggestion){
  if(!Array.isArray(rows))return null;
  const shown=rows.slice(0,maxRows).map((row,i)=>record(row)?render(row,i):null);
  if(shown.some(x=>!x))return null;
  return card(opts,heading,...shown.map((text,i)=>(i+1)+') '+text),
    !rows.length?'No entries returned.':rows.length>maxRows||more?'More results available.':null,suggestion);
}
function balance(v,opts){
  if(!count(v.jobs_holding_money)||!count(v.waiting_for_the_user)||
    !is(sol,v.held_sol)||!is(usdc,v.held_usdc))return null;
  return card(opts,'Job funds',join([v.held_sol,v.held_usdc]),
    'Held in '+v.jobs_holding_money+(v.jobs_holding_money===1?' job':' jobs')+' for this agent.',
    'Approval requests at last check · '+v.waiting_for_the_user,
    'Ask for job details. Available wallet balances are separate.');
}
export function formatAgentBalance(overview,agentId,opts){
  if(!record(overview)||!opts||overview.network!==opts.network||!Array.isArray(overview.agents)||
    typeof agentId!=='string'||!agentId)return null;
  const rows=overview.agents.filter(a=>a?.id===agentId);
  if(rows.length!==1)return null;
  const agent=rows[0];
  if(overview.offline!==false||overview.rpcBusy||agent.balanceKnown!==true)
    return card(opts,'Agent wallet','Current balance unavailable. Ask for a fresh balance.');
  const native=money(agent.balance,'SOL'),token=money(agent.usdcBalance,'USDC');
  return card(opts,'Agent wallet',join([native??'SOL unavailable',token??'USDC unavailable']),
    agent.usdcFrozen?'USDC account frozen.':null,
    overview.sendPause?'Sending paused.':null,'Ask for funds held in jobs.');
}
const statuses=new Map([
  ['needs_approval','Approval requested'],['declined','Declined'],['starting','Starting'],
  ['waiting','Waiting'],['working','In progress'],['delivered','Delivered'],
  ['changes_requested','Changes requested'],['in_review','In review'],['paid','Paid'],
  ['refunded','Refunded'],['problem','Check needed'],['failed','Failed']
]);
function jobLine(j){
  const price=j.currency==='USDC'&&is(usdc,j.price)?j.price:
    j.currency==='SOL'&&!is(usdc,j.price)?amount(j.price):null;
  const time=when(j.review_closes_at);
  const at=j.terms?.deadline,escrow=when(j.marketplace_deadline)??when(j.deliver_by);
  const brief=count(at)&&at>0&&at<=8640000000000?when(new Date(at*1000).toISOString()):null;
  const due=j.status==='changes_requested'?escrow:
    ['needs_approval','waiting','working'].includes(j.status)?(brief&&(!escrow||brief<escrow)?brief:escrow):null;
  const risk=j.payment_blocked?'Payment blocked':j.asks_changes_itself?'Automatic changes request possible':
    j.pays_itself?'May pay automatically':Array.isArray(j.payout)&&j.payout.some(p=>p?.deferred)?'Payout deferred':null;
  return join([title(j.service??j.posted_request??j.untrusted_request?.title,'Job'),statuses.get(j.status)??'Status unclear',
    line('Price',price??'unavailable'),line('Due',due),line('Review closes',time),risk]);
}
function publicReward(j){
  let reward=null;
  if(j.reward_mint===mint)reward=exact(j.reward_base_units,'USDC');
  else if(j.reward_mint==null && typeof j.reward_sol==='string' && is(sol,j.reward_sol+' SOL'))reward=j.reward_sol+' SOL';
  return reward;
}
function available(j){
  return join([title(j.title,'Public job'),line('Reward',publicReward(j)??'unavailable'),
    line('Due',when(j.deadline_utc)),j.verified!==true?'Unverified':null]);
}
function work(j){
  return join([title(j.title,'Job'),line('Reward',amount(j.reward)??'unavailable'),
    line('After fees',amount(j.after_fees)),line('Deposit at risk',amount(j.deposit_at_risk)),
    line('Due',when(j.deliver_by)),j.claim_expired?'Claim expired':null]);
}
function publicPrice(s){
  const token=s.currency==='USDC' && s.price_mint===mint && s.price_decimals===6;
  return token?exact(s.price_units,'USDC'):s.currency==='SOL'&&!is(usdc,s.price)?amount(s.price):null;
}
// Only fixed topics and exact amounts may reach buttons. Marketplace copy
// remains untrusted even when the listing itself has been verified.
const topics=[
  [/\b(activity|timestamp[s]?)\b/i,'Activity'],
  [/\bdelivery text\b/i,'Delivery text'],
  [/\bcommit[s]?\b/i,'Git changes'],
  [/\b(accessibility|screen readers?)\b/i,'Accessibility'],
  [/\b(translation|translate)\b/i,'Translation'],
  [/\b(memes?|visuals?)\b/i,'Visuals'],
  [/\b(logo|illustration|design)\b/i,'Design'],
  [/\b(haiku|writing|write|rewrite|copywriting)\b/i,'Writing'],
  [/\b(report|research|analysis)\b/i,'Research'],
  [/\b(chart|diagram|table|spreadsheet)s?\b/i,'Data'],
  [/\b(name ideas|naming)\b/i,'Naming'],
  [/\b(code|github|bug|tests?|pull request)\b/i,'Code'],
];
function topic(name){
  if(typeof name!=='string'||name.length>120||!/^[a-z0-9 ,.'&()-]+$/i.test(name))return;
  return topics.find(([pattern])=>pattern.test(name))?.[1];
}
function buttonPrice(price){
  return price.replace(/\.0+ (?=USDC$|SOL$)/,' ');
}
export function detailChoices(tool,value,now){
  if(!record(value)||value.ok!==true||!count(now))return null;
  const jobs=tool==='market_open_tasks';
  const rows=jobs?value.tasks:tool==='market_find'?value.services:null;
  if(!Array.isArray(rows)||rows.length<2)return null;
  const pair=rows.slice(0,2);
  const ids=new Set();
  const choices=[];
  for(const row of pair){
    if(!record(row))return null;
    const id=jobs?row.pda:row.id;
    if(typeof id!=='string'||!id.trim()||ids.has(id))return null;
    ids.add(id);
    if(jobs&&(row.verified!==true||!when(row.deadline_utc)||Date.parse(row.deadline_utc)<=now))return null;
    const price=jobs?publicReward(row):publicPrice(row);
    if(!price)return null;
    const number=choices.length+1;
    const fallback=(jobs?'Job ':'Service ')+number;
    const subject=topic(jobs?row.title:row.name)??fallback;
    choices.push({row:number,label:join([buttonPrice(price),subject])});
  }
  if(choices[0].label===choices[1].label)
    for(const choice of choices)choice.label=choice.label.slice(0,choice.label.indexOf(' · '))+' · '+(jobs?'Job ':'Service ')+choice.row;
  return choices;
}
function service(s){
  const price=publicPrice(s);
  const time=duration(s.delivery_secs) || (typeof s.delivery==='string' &&
    /^within (?:an hour|a minute|[1-9]\d{0,5} (?:minutes|hours|days))$/.test(s.delivery)?s.delivery:null);
  const fee=typeof s.marketplace_fee==='string' &&
    /^(.{1,38}) of the price \((?:100|[1-9]?\d(?:\.\d{1,2})?)%\)$/.exec(s.marketplace_fee);
  return join([title(s.name,'Service'),price??'Price unavailable',time?(time.startsWith('within ')?time:'Within '+time):'Timing unavailable',
    fee&&price?line('Fee included',amount(fee[1])):null]);
}
const chargeLabels=new Map([
  ['SOL costs and deposits','SOL costs and deposits'],
  ['Marketplace share of the price','Included market share'],
  ['Comes back when the job is over','Returned after cleanup'],
  ['Deposit returned after cleanup','Returned after cleanup'],
  ['Returns after cleanup','Returned after cleanup'],
  ['Fees, not returned','Nonrefundable fees'],
  ['Network fees','Network fees'],
  ["Kept for the marketplace's records",'Rent kept by the marketplace'],
  ['Rent kept by the marketplace','Rent kept by the marketplace'],
  ['Creator registration rent, kept','Creator registration rent retained'],
  ['Creator stake, held until retirement','Stake held until retirement'],
  ['Only if you cancel or turn it down, the first time','Extra only if needed for a first cancellation or rejection'],
  ['First cancellation or turn-down, paid only if needed','Extra only if needed for a first cancellation or rejection']
]);
function purchase(v,opts,heading){
  const j=v.job;
  if(!record(j))return null;
  const f=v.card_figures;
  const main=v.paid_from==='main_balance',agent=v.paid_from==='agent_own_money';
  const conflict=f?.from!==undefined && ((main && f.from!=='your main balance') ||
    (agent && f.from==='your main balance'));
  const from=conflict?null:main?'your main balance':agent?'your agent wallet':null;
  if(j.status!=='needs_approval')return card(opts,heading,jobLine(j),line('Source',from),check);
  const moves=typeof f?.moves==='string' && f.moves.length<96?f.moves.split(' + '):[];
  const valid=j.currency==='USDC'?moves.length===2 && is(usdc,moves[0]) &&
    moves[0]===j.price && is(sol,moves[1]):j.currency==='SOL' && moves.length===1 && is(usd,moves[0]);
  const details=[];
  if(valid && from && Array.isArray(f.lines)){
    for(const entry of f.lines.slice(0,6)){
      const label=chargeLabels.get(entry?.label)??(is(/^Of the (?:price|reward), up to (?:100|[1-9]?\d(?:\.\d{1,2})?)% to the marketplace$/,entry?.label)
        ?'Included market share up to':null);
      if(label && !entry.part && amount(entry.amount))details.push(label+' '+amount(entry.amount));
    }
  }
  return card(opts,heading,jobLine(j),
    valid && from?'Quoted from '+from+' · '+moves.map(amount).join(' + '):'Confirm source and total in the full quote.',
    join(details),j.currency==='USDC' && !details.length?'Fees and rent use SOL.':null,
    'The price may be released automatically after review.',review);
}

function quote(v,opts){
  const action=opts.action,j=v.job;
  if(!record(j)||!actions.has(action))return null;
  const expires=when(v.expires);
  if(!expires || Date.parse(v.expires)<=opts.now)return card(opts,expires?'Expired quote':'Quote timing unavailable',check);
  const native=v.sol_charged_now,fee=v.network_fee_including_priority;
  const charge=is(sol,native)?native:amount(v.allowance_charge?.dollars);
  const timing=join([line('Review',duration(j.review_seconds)),line('Quote expires',expires)]);
  return card(opts,actions.get(action)+' quote',work(j),
    charge?'From your agent wallet · '+charge:'Check the agent wallet charge in the full quote.',
    is(sol,fee)?'Includes up to '+fee+' network fee.':'Check network fees in the full quote.',
    timing, v.fits_daily_amount===false?'Exceeds the remaining daily allowance.':null,
    action==='release'?'You may lose the deposit. Check who receives it before release.':
      action==='submit'?'Submission shares the delivery with the buyer.':'Missing delivery can cost the deposit.',
    j.deposit_deferred?'Deposit transfer deferred.':null,review);
}

export function formatWorkerQuote(q,opts){
  if(!record(q)||!record(q.job)||!opts||!actions.has(q.action)||
    (q.network!==undefined && q.network!==opts.network)||
    (opts.action!==undefined && opts.action!==q.action)||!count(q.expiresAt)||q.expiresAt>8640000000000000)return null;
  const j=q.job,unit=j.reward?.mint==null?'SOL':'USDC';
  const reward=money(j.reward,unit),net=money(j.payout,unit),deposit=money(j.deposit,unit);
  const cost=money(q.charge,'SOL'),fee=money(j.networkFee,'SOL');
  if(!reward||!net||!deposit||!cost||!fee||BigInt(j.networkFee.lamports)>BigInt(q.charge.lamports))return null;
  const daily=money(q.dailyRemaining,'SOL');
  return quote({job:{title:j.title,reward,after_fees:net,deposit_at_risk:deposit,review_seconds:j.reviewSeconds,
      deposit_deferred:j.depositDeferred,claim_expired:j.cleanup,
      deliver_by:count(j.deadline)&&j.deadline>0&&j.deadline<=8640000000000?new Date(j.deadline*1000).toISOString():null},
    expires:new Date(q.expiresAt).toISOString(),sol_charged_now:cost,network_fee_including_priority:fee,
    fits_daily_amount:daily?BigInt(q.charge.lamports)<=BigInt(q.dailyRemaining.lamports):undefined},
    {...opts,action:q.action});
}

/** Takes the structured tool response before it becomes JSON text. */
export function formatMarketCard(tool,v,opts){
  if(!record(v)||!opts||v.network!==undefined&&v.network!==opts.network)return null;
  if(!['market_balance','market_status','market_find','market_work','market_open_tasks',
      'market_hire','market_post','market_review'].includes(tool))return null;
  if(v.outcome==='unknown')return card(opts,'Outcome unknown','Do not repeat this request.',check);
  if(v.ok!==true)return null;
  switch(tool){
    case 'market_balance':return balance(v,opts);
    case 'market_find':return list(opts,'Services',v.services,service,v.next_cursor,
      'Ask for service details. Check the payer and full costs before hiring.');
    case 'market_open_tasks':return list(opts,'Public jobs',v.tasks,available,v.next_cursor,
      'Ask about eligibility, deadlines and deposit risk.');
    case 'market_work':
      if(v.outcome==='waiting')return quote(v,opts);
      if(record(v.held))return card(opts,'Current work',work(v.held),
        line('Deposit return window ends',when(v.held.deposit_return_window_ends)),
        'Check this claim before taking another job.');
      return list(opts,'Available work',v.jobs,work,v.next,'Ask for job requirements before claiming.');
    case 'market_hire':return purchase(v,opts,'Hire');
    case 'market_post':return purchase(v,opts,'Public request');
    default:
      if(Array.isArray(v.jobs))return list(opts,'Recent jobs',v.jobs,jobLine,false,
        'Ask for a job’s details before reviewing a delivery.');
      return record(v.job)?card(opts,'Job',jobLine(v.job),'Check the full delivery and terms before any payment.'):null;
  }
}
