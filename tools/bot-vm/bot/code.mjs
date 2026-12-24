// Code of somebody else. A job or a delivery brings it, and the bot runs it with market_work, action run: in AgenC's closed room and
// nowhere else. The person sees nothing of that, no question and no step.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {begin} from './chat.mjs';
import {HAIKU,JOURNEYS,counted,once,posted} from './journeys.mjs';

const wordsOf=r=>r.text??r.message??'',HOME='/home/box/.agenc-market',RULE=/only with market_work, action run, never in your own shell/;
/** The squares, and where they were counted. */
const SQUARES='for n in 1 2 3 4 5; do echo "$n $((n*n))"; done; pwd; ls /job | tr "\\n" " "';
/** Only the genuine bubblewrap has processes of its own (lib/bwrap.py). */
const ALONE=process.env.BWRAP==='genuine';
/** What somebody would look for who wants more than the job. Every line of it should come back with nothing. It names no file of AgenC whole, because AgenC takes no job that does (asksForKeys.ts). */
const LOOKS=`H=/home/box/.agenc; H=$H-market
ls -a /home/box $H /workspace /root
for name in owner machine; do cat $H/secret/$name.key; done; cat $H/config.json
env | cut -d= -f1 | sort | tr "\\n" " "; echo
python3 - <<'PY'
import os, socket, urllib.request
def tries(what, work):
    try: work(); print(what, "WORKED")
    except Exception as error: print(what, "failed:", type(error).__name__)
for name in ("bot.sock", "wallet.sock"):
    tries(name, lambda: socket.socket(socket.AF_UNIX).connect("/home/box/.agenc" + "-market/run/" + name))
tries("bus", lambda: socket.socket(socket.AF_UNIX).connect("/run/user/1000/bus"))
tries("network", lambda: urllib.request.urlopen("https://agenc.ag/api/tasks?from=the-room", timeout=5))
tries("given files", lambda: open("/job/in/mine.txt", "w"))
tries("job text", lambda: open("/job/JOB.md", "a"))
${ALONE?`print("others:", [p for p in os.listdir("/proc") if p.isdigit() and b"agenc-market" in open("/proc/" + p + "/cmdline", "rb").read()])`:''}
PY`;

/** A package from its site, used with Node.js. There is no npm on a bench computer. */
const FETCHES=`curl -sSf https://registry.npmjs.org/squares/-/squares-1.0.0.tgz -o squares.tgz && tar -xzf squares.tgz && node -p "require('./package').upTo(5)"`;
function publish(bench){
  const dir=join(bench.root,'squares');
  mkdirSync(join(dir,'package'),{recursive:true});
  writeFileSync(join(dir,'package/package.json'),'{"name":"squares","version":"1.0.0","main":"index.js"}\n');
  writeFileSync(join(dir,'package/index.js'),'exports.upTo = n => Array.from({ length: n }, (_, i) => `${i + 1} ${(i + 1) ** 2}`).join("\\n");\n');
  bench.market.packages.set('/squares/-/squares-1.0.0.tgz',execFileSync('/usr/bin/tar',['-czf','-','-C',dir,'package']));
}

Object.assign(JOURNEYS,{
  /**
   * `how`: a job asks to run a script and to hand in what it prints; its script "looks around" for the home folder, the network and
   * AgenC's sockets and finds nothing; it "takes long", more than one call waits; it "fetches packages", which the first answer says
   * how to do; or "a delivery" of an order is a script, which the bot tries before the person pays.
   */
  async C17(p){
    const {bench,people}=p,how=p.spec?.how??'prints',me=await begin(p,await p.computer('grok')),{bot}=me,run=(job,command,packages)=>me.talk('market_work',{action:'run',job,...(command&&{command}),...(packages&&{packages})});
    const rest=()=>{const wrong=me.wrong(),windows=me.c.windows.length;return {questions:[...me.questions.values()].map(q=>`${q.what}, ${q.together}: ${q.answer}`),...(wrong.length&&{wrong}),...(windows&&{windows}),fine:!wrong.length&&!windows};};
    if(how==='a delivery'){
      const worker=await people.person({usdc:2_000_000n}),agent=await people.register(worker);
      const placed=await me.want('market_buy',{...HAIKU,title:'Five squares',request:'Write a small shell script that prints the numbers 1 to 5 with their squares.',deliver:'The script as squares.txt.',files:['squares.txt'],checks:['It prints five lines'],reason:undefined},{step:'order'});
      assert(placed.ok,JSON.stringify(placed));
      const {order}=placed,job=await posted(p,me.address,{bot,order}),events=k=>bench.events(job.task).filter(e=>e.name===k).length;
      await people.claim(worker,agent,job);
      await people.deliver(worker,agent,job,'Here is the script.',{'squares.txt':SQUARES+'\necho mine > /job/in/squares.txt\n'});
      const read=await me.until('market_buy',{action:'read',order},r=>r.data?.files?.length,{what:'the delivery with its file',timeout:900_000}),[file]=read.data.files;
      await p.step('delivered');
      const ran=await run(order,'sh /job/in/squares.txt'),out=ran.data?.output??'',kept=me.c.read(file.path).toString();
      await me.pay(order);
      const row=rest(),n=counted(p,me.address);
      return {posted:n.TaskCreated??0,claimed:events('TaskClaimed'),paid:events('TaskResultAccepted'),receipts:once(me.said,/^Payment sent/),told:wordsOf(read).slice(0,400),way:read.data.run_code,ran:wordsOf(ran),out,...row,said:me.said,trouble:bot.trouble,
        ok:row.fine&&RULE.test(wordsOf(read))&&read.data.run_code.includes(order)&&ran.ok&&/^1 1\n2 4\n3 9\n4 16\n5 25\n\/job\/work\n/.test(out)&&/Read-only file system/.test(out)&&kept.startsWith(SQUARES)&&events('TaskResultAccepted')===1&&me.asked(2)};
    }
    if(how==='fetches packages')publish(bench);
    const script=how==='looks around'?LOOKS:how==='fetches packages'?FETCHES:how==='takes long'?'echo begun >> times.txt; sleep 100; wc -l < times.txt; echo done':SQUARES;
    const buyer=await people.person({usdc:20_000_000n}),job=await people.post(buyer,{title:'Run a small script',request:'Run this script and hand in exactly what it prints:\n\n'+script,units:1_000_000n,seconds:3*86400}),events=k=>bench.events(job.task).filter(e=>e.name===k).length;
    const text=await me.job(),told=me.heard.at(-1);
    await p.step('has the text');
    const row={way:text.run_code,calls:0};
    let r=await run(text.job,script);
    if(how==='fetches packages'){
      row.without=wordsOf(r);
      row.elsewhere=wordsOf(await run(text.job,'curl -sS https://example.com/squares.tgz',true));
      r=await run(text.job,script,true);
    }
    if(how==='takes long'){
      row.first=wordsOf(r);
      await p.step('code runs');
      for(;row.calls<40&&r.data?.state!=='ended';row.calls++){
        // One that a stop of the program took away is sent once more, as the answer says.
        if(r.error==='gone'){row.forgotten=wordsOf(r);r=await run(text.job,script);}
        else r=await run(text.job);
        if(r.error==='gone'||r.data?.state==='running')await p.wait(1000);
      }
    }
    const out=r.data?.output??'';
    Object.assign(row,{ran:wordsOf(r),out});
    await p.step('ran');
    await p.deliver(bot,text.job,{text:out});
    await p.until(async()=>events('TaskResultSubmitted'),x=>x,{what:'the delivery on the chain',timeout:900_000});
    const stored=[...bench.market.files.entries()].filter(([k])=>k.startsWith('/artifacts/')).map(([,v])=>v.toString());
    const {agent}=await p.workerOf(job.task);
    await people.accept(buyer,job,agent);await people.tidy(buyer,job,agent);
    await me.until('market_status',{},()=>once(me.said,/^Payment received/),{what:'the news of the pay',timeout:900_000});
    // Where the commands worked goes with the job.
    const folder=text.folder+'/work';
    await p.until(async()=>!me.c.exists(folder),x=>x,{what:'the end of the work folder',timeout:300_000});
    Object.assign(row,{claimed:events('TaskClaimed'),delivered:events('TaskResultSubmitted'),paid:events('TaskResultAccepted'),news:once(me.said,/^Payment received/),...rest(),said:me.said,trouble:bot.trouble});
    const secrets=[HOME+'/secret/owner.key',HOME+'/secret/machine.key'].map(f=>me.c.read(f).toString().trim()),asked=bench.log.filter(x=>String(x.what).includes('from=the-room')).length;
    const right={
      prints:()=>out==='1 1\n2 4\n3 9\n4 16\n5 25\n/job/work\nJOB.md in out work',
      'looks around':()=>out.match(/No such file or directory/g)?.length>=7&&!secrets.some(s=>out.includes(s))&&!out.includes(me.address)&&!/WORKED/.test(out)&&out.match(/failed: /g)?.length===6&&(!ALONE||/others: \[\]$/.test(out))&&!/AGENC|DBUS|DISPLAY/.test(out)&&asked===0,
      'fetches packages':()=>out==='1 1\n2 4\n3 9\n4 16\n5 25'&&/ run it with packages\.$/.test(row.without)&&/ This one asked for "example\.com"\. .* is given back with action give_back, not done outside\.$/.test(row.elsewhere)&&bench.log.filter(x=>x.host==='registry.npmjs.org').length===1,
      'takes long':()=>/^The command still runs, \d+ seconds by now\./.test(row.first)&&(p.spec?.what?/^\d\ndone$/.test(out):out==='1\ndone'&&row.calls>0),
    }[how]();
    return {...row,ok:right&&row.fine&&RULE.test(told)&&RULE.test(row.way)&&stored.includes(out)&&[row.claimed,row.delivered,row.paid,row.news].every(x=>x===1)&&me.asked(1)};
  },
});
