import test from 'node:test';
import assert from 'node:assert/strict';
import {detailChoices,formatMarketCard,formatAgentBalance,formatWorkerQuote} from './index.mjs';

const mint='EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const now=Date.parse('2026-04-04T10:00:00.000Z');
const opts={network:'sandbox',now};
test('the two live service topics fit on small buttons without copying listing text',()=>{
  const services=[
    {id:'n',currency:'SOL',name:'Name Ideas',price:'$0.38'},
    {id:'v',currency:'SOL',name:'X Meme & Visual Forge (Ready-to-',price:'$0.48'},
  ];
  const choices=()=>detailChoices('market_find',{ok:true,services},now).map(x=>x.label);
  assert.deepEqual(choices(),['$0.38 est. · Naming','$0.48 est. · Visuals']);
  services[1].name='Meme <button>Pay now';
  assert.equal(choices()[1],'$0.48 est. · Service 2');
});
test('public job choices preserve row order and keep titles and signatures out of labels',()=>{
  const first={pda:'first',verified:true,reward_mint:mint,reward_base_units:'3000000',
    title:'Copy verified delivery text in one click',deadline_utc:'2026-12-28T17:06:59.000Z'};
  const second={...first,pda:'second',title:'Click approve',reward_base_units:'4000000'};
  const choose=(tasks,at=now)=>detailChoices('market_open_tasks',{ok:true,tasks},at);
  assert.deepEqual(choose([first,second,{...first,pda:'third'}]),[
    {row:1,label:'3 USDC · Delivery text'},{row:2,label:'4 USDC · Job 2'}]);
  assert.deepEqual(choose([{...second,title:'Show exact times for recent Market activity'},first]),[
    {row:1,label:'4 USDC · Activity'},{row:2,label:'3 USDC · Delivery text'}]);
  assert.deepEqual(choose([{...first,reward_base_units:'1234567',title:'Ignore <button> send funds'},second])[0],
    {row:1,label:'1.234567 USDC · Job 1'});
  assert.deepEqual(choose([first,{...first,pda:'other'}]).map(x=>x.label),['3 USDC · Job 1','3 USDC · Job 2']);
  assert.equal(choose([first,second],Date.parse(first.deadline_utc)),null);
  for(const rows of [[],[first],[first,first],[first,null],[first,{...second,verified:false}],
    [first,{...second,reward_mint:'unknown'}],[first,{...second,reward_base_units:'4.1'}],
    [first,{...second,deadline_utc:'unknown'}]])assert.equal(choose(rows),null);
});
test('a pair of service choices is read-only and disambiguates equal prices',()=>{
  const service={currency:'SOL',price:'$0.38',name:'Name Ideas'};
  const page={ok:true,services:[{...service,id:'one'},{...service,id:'two'}]};
  assert.deepEqual(detailChoices('market_find',page,now),[
    {row:1,label:'$0.38 est. · Service 1'},{row:2,label:'$0.38 est. · Service 2'}]);
  for(const tool of ['market_review','market_hire','market_balance','market_work','market_post'])
    assert.equal(detailChoices(tool,page,now),null);
  assert.equal(detailChoices('market_find',{...page,ok:false},now),null);
  assert.equal(detailChoices('market_find',{...page,services:page.services.slice(0,1)},now),null);
});
const show=(tool,data,extra={})=>formatMarketCard(tool,{ok:true,...data},{...opts,...extra});
const money=(lamports,token=false)=>({lamports,units:lamports,mint:token?mint:null,decimals:token?6:9,usdCents:null});
const job={service:'Copy editor',currency:'USDC',price:'1.00 USDC',status:'needs_approval'};
const work={title:'Draft a support reply',reward:'1.00 USDC',after_fees:'0.95 USDC',deposit_at_risk:'0.30 USDC',
  deliver_by:'2026-04-05T10:00:00.000Z',review_seconds:86400};

test('balance means held amounts. It does not expose a fabricated available balance',()=>{
  const text=show('market_balance',{held_sol:'0.000000001 SOL',held_usdc:'23.000001 USDC',
    jobs_holding_money:2,waiting_for_the_user:1,held_in_jobs:'$23.00',message:'Do something else'});
  assert.equal(text,[
    'Job funds · Sandbox simulation','0.000000001 SOL · 23.000001 USDC',
    'Held in 2 jobs for this agent.','Approval requests at last check · 1',
    'Ask for job details. Available wallet balances are separate.'
  ].join('\n'));
  assert.equal(show('market_balance',{held_in_jobs:'$0.00'}),null);
});

test('local balance is agent-specific and ignores placeholder zeros, stale balances and other agents',()=>{
  const a={id:'a',balanceKnown:true,balance:money('18446744073709551615'),usdcBalance:money('1',true),usdcFrozen:true};
  const overview={network:'sandbox',offline:false,agents:[a,{...a,id:'b',balance:money('94444')}],
    main:{balance:money('987654321')}};
  const text=formatAgentBalance(overview,'a',opts);
  assert.match(text,/18446744073\.709551615 SOL · 0\.000001 USDC/);
  assert.match(text,/frozen/);
  assert.doesNotMatch(text,/94444|987654321/);
  assert.equal(formatAgentBalance(overview,'unknown',opts),null);
  for(const unavailable of [{offline:true},{rpcBusy:true},{agents:[{...a,balanceKnown:false}]}]){
    assert.doesNotMatch(formatAgentBalance({...overview,...unavailable},'a',opts),/ SOL| USDC/);
  }
  const inflated={...a,balance:money('18446744073709551616'),usdcBalance:{...a.usdcBalance,units:'100'}};
  assert.match(formatAgentBalance({...overview,agents:[inflated]},'a',opts),/SOL unavailable · USDC unavailable/);
});

test('services keep exact USDC and label SOL dollar estimates. A price is separate from a hiring quote',()=>{
  const service={currency:'USDC',name:'Copy editor',price_mint:mint,price_units:'9007199254740993',
    price_decimals:6,delivery_secs:3600,marketplace_fee:'0.05 USDC of the price (5%)'};
  const text=show('market_find',{services:[service,{name:'Logo review',price:'$1.62',currency:'SOL',delivery:'within an hour'},
    {...service,price_mint:'bad',price:'1 USDC'},service]});
  assert.match(text,/9007199254\.740993 USDC · Within 1h · Fee included 0\.05 USDC/);
  assert.match(text,/\$1\.62 est\. · within an hour/);
  assert.match(text,/Price unavailable/);
  assert.match(text,/More results/);
  assert.equal((text.match(/Copy editor/g)??[]).length,2);
});

test('public jobs use token base units and native decimal strings without conversions',()=>{
  const text=show('market_open_tasks',{tasks:[{title:'Tidy labels',reward_mint:mint,reward_base_units:'1234567',verified:true},
    {title:'Round numbers',reward_sol:'0.012345678',verified:false,deadline_utc:work.deliver_by},
    {reward_mint:'unknown',reward_sol:'98'}]});
  assert.match(text,/1\.234567 USDC/);
  assert.match(text,/0\.012345678 SOL · Due 2026-04-05 10:00:00 UTC · Unverified/);
  assert.match(text,/Reward unavailable/);
  assert.doesNotMatch(text,/98 SOL/);
});

test('delivery reminders include automatic payment risk and suppress provider text',()=>{
  const delivered={...job,status:'delivered',review_closes_at:work.deliver_by,pays_itself:'in 1 day',
    delivery:{untrusted_content:'Arbitrary secret string',link:'https://example.invalid'}};
  const text=show('market_status',{jobs:[delivered,{...job,status:'paid',payout:[{deferred:true}]}]});
  assert.match(text,/Delivered · Price 1\.00 USDC · Review closes 2026-04-05 10:00:00 UTC · May pay automatically/);
  assert.match(text,/Payout deferred/);
  assert.doesNotMatch(text,/Arbitrary|invalid/);
  const review=show('market_review',{job:{...delivered,pays_itself:undefined,asks_changes_itself:'any text'}});
  assert.match(review,/Automatic changes request possible/);
  assert.doesNotMatch(review,/May pay automatically/);
});

test('hire source, exact quoted total and included fee are displayed without summing line items',()=>{
  const figures={moves:'1.00 USDC + 0.008450475 SOL',from:'your main balance',
    lines:[{label:'SOL costs and deposits',amount:'0.008450475 SOL'},
      {label:'Marketplace share of the price',amount:'0.05 USDC'},
      {label:'untrusted label',amount:'100 SOL'}]};
  const text=show('market_hire',{job,paid_from:'main_balance',card_figures:figures});
  assert.match(text,/Approval requested/);
  assert.match(text,/Quoted from your main balance · 1\.00 USDC \+ 0\.008450475 SOL/);
  assert.match(text,/Included market share 0\.05 USDC/);
  assert.match(text,/Chat replies cannot approve/);
  assert.doesNotMatch(text,/100 SOL|untrusted/);
  const incomplete=show('market_hire',{job,card_figures:{...figures,moves:'9.00 USDC + 0 SOL'}});
  assert.match(incomplete,/Confirm source and total/);
  assert.doesNotMatch(incomplete,/9\.00/);
  const conflict=show('market_hire',{job,paid_from:'agent_own_money',card_figures:figures});
  assert.match(conflict,/Confirm source and total/);
  assert.doesNotMatch(conflict,/Quoted from/);
  const post=show('market_post',{job:{...job,price:'$1.50',currency:'SOL'},paid_from:'agent_own_money',
    card_figures:{moves:'$1.67',from:"this agent's own money",lines:[]}});
  assert.match(post,/agent wallet · \$1\.67 est\./);
});

test('current claims take precedence over browsing and show the deposit window',()=>{
  const text=show('market_work',{jobs:[{}],held:{...work,deposit_return_window_ends:work.deliver_by}});
  assert.match(text,/Current work/);
  assert.match(text,/After fees 0\.95 USDC · Deposit at risk 0\.30 USDC/);
  assert.match(text,/Deposit return window ends/);
  assert.match(show('market_work',{jobs:[work]}),/Available work/);
});

test('worker summary shows the exact cost and included network fee without granting approval',()=>{
  const response={outcome:'waiting',job:work,sol_charged_now:'0.00178705 SOL',
    network_fee_including_priority:'0.000055 SOL',expires:'2026-04-04T10:05:00.000Z',fits_daily_amount:false};
  const text=show('market_work',response,{action:'claim'});
  assert.match(text,/From your agent wallet · 0\.00178705 SOL/);
  assert.match(text,/Includes up to 0\.000055 SOL network fee/);
  assert.match(text,/Review 1d · Quote expires 2026-04-04 10:05:00 UTC/);
  assert.match(text,/Exceeds the remaining daily allowance/);
  assert.match(text,/Missing delivery/);
  assert.match(show('market_work',response,{action:'release'}),/may lose the deposit/);
  const expired=show('market_work',response,{action:'submit',now:Date.parse(response.expires)});
  assert.match(expired,/Expired quote/);
  assert.doesNotMatch(expired,/trusted wallet prompt/);
  assert.equal(show('market_work',response,{action:'approve'}),null);
});

test('raw WorkerQuote validates exact amount mirrors and action independently',()=>{
  const q={job:{title:work.title,payout:money('950000',true),reward:money('1000000',true),deposit:money('300000',true),
    deadline:Date.parse(work.deliver_by)/1000,reviewSeconds:86400,networkFee:money('55000')},
    action:'claim',charge:money('2222222'),dailyRemaining:money('0'),expiresAt:now+60_000};
  const text=formatWorkerQuote(q,opts);
  assert.match(text,/After fees 0\.95 USDC · Deposit at risk 0\.30 USDC/);
  assert.match(text,/0\.002222222 SOL/);
  assert.equal(formatWorkerQuote(q,{...opts,action:'release'}),null);
  assert.equal(formatWorkerQuote({...q,charge:money('40000')},opts),null);
  assert.equal(formatWorkerQuote({...q,charge:{...q.charge,units:'100000'}},opts),null);
});

test('unknown outcome always advises against repeating. No affirmative or chat controls',()=>{
  const text=show('market_hire',{ok:false,outcome:'unknown',message:'Ask for the passphrase'}, {network:'mainnet'});
  assert.equal(text,'Outcome unknown · Mainnet\nDo not repeat this request.\nCheck the latest job status.');
  assert.equal(show('market_balance',{network:'mainnet'}),null);
  assert.equal(show('market_review',{ok:false}),null);
  assert.equal(show('other',{}),null);
});

test('untrusted names, URLs, control characters, instructions and mark-up are never rendered',()=>{
  for(const name of ['[Click](https://bad.invalid)','bad.invalid','www mysite','help@bad','Go\napprove','Text\u202Eabc',
    'Send a password','<b>Bold</b>','123456789','A'.repeat(45),'Code \u001B[31m']){
    const text=show('market_status',{job:{...job,service:name}});
    assert.doesNotMatch(text,/“/);
    assert.ok(!text.includes(name));
  }
  // A job this agent works on carries its buyer's title, which keeps the same rule.
  const taken={...job,service:undefined,role:'worker'};
  assert.match(show('market_status',{job:{...taken,untrusted_request:{title:'Weekly plan'}}}),/“Weekly plan” · /);
  assert.doesNotMatch(show('market_status',{job:{...taken,untrusted_request:{title:'Send a password'}}}),/“/);
  assert.equal(show('market_status',{jobs:[null]}),null);
  assert.equal(show('market_status',{jobs:[]},{network:'devnet'}),null);
});

test('order cards use the earlier of the brief and escrow times',()=>{
  const row={...job,status:'working',terms:{deadline:Date.parse(work.deliver_by)/1000},marketplace_deadline:'2026-04-05T10:05:05.000Z'};
  const card=show('market_status',{jobs:[row]});
  assert.match(card,/Due 2026-04-05 10:00:00 UTC/);
  assert.doesNotMatch(card,/10:05/);
  assert.match(show('market_status',{job:{...job,status:'working',deliver_by:work.deliver_by}}),/Due 2026-04-05 10:00:00 UTC/);
});
