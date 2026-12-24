// One bench computer: its own folders, session, clock and network, as a separate process tree.
// It can be put to sleep, cut off, switched off hard and started again with the same disk.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {EventEmitter} from 'node:events';
import {chmodSync,closeSync,copyFileSync,cpSync,existsSync,lstatSync,mkdirSync,openSync,readFileSync,readdirSync,rmSync,symlinkSync,writeFileSync,writeSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {Display} from './display.mjs';
import {Screen} from './screen.mjs';

const here=import.meta.dirname;
const HOME='/home/box',RUN='/run/user/1000';
const CTL=28944,STEPS=784,HOSTS=25360;

/** Time as the world outside has it. Every computer has its own clock on top of it. */
export class WorldClock{
  /** `pace` 1 is true time. With 4, the whole world and everybody in it lives four times as fast. */
  constructor(pace=1){this.pace=pace;this.from=Date.now();this.seen=this.from;}
  at(true_){return this.seen+(true_-this.from)*this.pace;}
  now(){return this.at(Date.now());}
  #anchor(){const now=Date.now();this.seen=this.at(now);this.from=now;}
  skip(ms){this.#anchor();this.seen+=ms;}
  setPace(pace){this.#anchor();this.pace=pace;}
}

/** Every process below `pid`, parents first. */
export function family(pid){
  const out=[];
  const walk=id=>{
    let tasks;
    try{tasks=readdirSync(`/proc/${id}/task`);}catch{return;}
    for(const task of tasks){
      let kids='';
      try{kids=readFileSync(`/proc/${id}/task/${task}/children`,'utf8');}catch{/* It ended. */}
      for(const kid of kids.split(' ').filter(Boolean).map(Number)){out.push(kid);walk(kid);}
    }
  };
  walk(pid);
  return out;
}
const signal=(pid,name)=>{try{process.kill(pid,name);return true;}catch{return false;}};
// Whatever ends the bench ends its computers too, and nothing that the bench did not start itself.
const powered=new Set();
process.on('exit',()=>{for(const c of powered)for(const pid of c.pids())signal(pid,'SIGKILL');});
for(const name of ['SIGINT','SIGTERM','SIGHUP'])process.once(name,()=>process.exit(1));

export class Computer{
  programs=new Set();
  asleep=false;
  on=false;
  bootCount=0;
  windows=[];
  constructor({name,root,tools,clock,net,skewMs=0,bwrap='plain',display=':2',displays=[':1',':2']}){
    assert(/^[a-z][a-z0-9-]{0,20}$/.test(name));
    Object.assign(this,{name,root,tools,clock,net,skewMs,bwrap,display,displays});
    this.disk=join(root,'disk');
    this.sys=join(root,'sys');
    this.ctl=join(this.sys,'ctl');
    this.map=join(this.sys,'map');
    this.monoAt=Date.now();this.monoSeen=1000_000;
    this.steps=[];
    for(const dir of [this.disk,join(this.disk,'home'),this.sys])mkdirSync(dir,{recursive:true,mode:0o700});
    this.#system();
    this.fd=openSync(this.ctl,'w+',0o600);
    this.#state();
  }

  // ---- paths

  /** Where a path of this computer lies on the bench. */
  path(seen){
    const row=this.rows().filter(r=>r[0]!=='h').map(r=>[r[1],r[2]]).sort((a,b)=>b[0].length-a[0].length)
      .find(([v])=>seen===v||seen.startsWith(v+'/'));
    return row?row[1]+seen.slice(row[0].length):seen;
  }
  rows(){
    const {sys,disk,tools}=this;
    return [
      ['-',HOME,join(disk,'home')],['-','/home',join(sys,'homes')],['h','/root','-'],['h','/mnt','-'],['h','/media','-'],
      ['-',RUN,join(sys,'run')],['h','/run/user','-'],
      ['-','/tmp',join(sys,'tmp')],['-','/var/tmp',join(disk,'vartmp')],['-','/workspace',join(disk,'workspace')],
      ['r','/usr/local/bin/node',tools.node],['r','/usr/bin/bwrap',join(sys,'bwrap')],
      ['r','/usr/bin/xfce4-terminal',join(sys,'window')],['r','/usr/bin/x-terminal-emulator',join(sys,'window')],
      ...['passwd','os-release','hostname','resolv.conf','hosts'].map(n=>['r','/etc/'+n,join(sys,'etc',n)]),
    ];
  }
  #system(){
    const {sys,disk,name}=this;
    for(const dir of ['etc','run','tmp','homes/box'])mkdirSync(join(sys,dir),{recursive:true,mode:0o700});
    for(const dir of ['vartmp','workspace'])mkdirSync(join(disk,dir),{recursive:true,mode:0o700});
    const etc=(file,text)=>writeFileSync(join(sys,'etc',file),text);
    etc('passwd',`root:x:0:0:root:/root:/bin/bash\nbox:x:${process.getuid()}:${process.getgid()}::${HOME}:/bin/bash\n`);
    etc('os-release','PRETTY_NAME="Debian GNU/Linux 13 (trixie)"\nNAME="Debian GNU/Linux"\nVERSION_ID="13"\nID=debian\n');
    etc('hostname',name+'\n');etc('hosts','127.0.0.1 localhost\n');etc('resolv.conf','nameserver 192.0.2.53\n');
    // The bench's own parts lie in this folder too: a strict view hides everything else.
    for(const [from,to] of [[this.tools.so,'bench.so'],[this.tools.enter,'enter'],[this.net.ca,'ca.pem']])copyFileSync(from,join(sys,to));
    chmodSync(join(sys,'enter'),0o755);
    for(const name of ['bwrap','window']){
      writeFileSync(join(sys,name),readFileSync(join(here,name+'.py'),'utf8').replaceAll('@SYS@',sys));
      chmodSync(join(sys,name),0o755);
    }
    if(!existsSync(join(sys,'genuine')))symlinkSync('/usr/bin/bwrap',join(sys,'genuine'));
    writeFileSync(join(sys,'bwrap.json'),JSON.stringify({mode:this.bwrap,root:this.root,enter:join(sys,'enter')}));
    writeFileSync(this.map,['root\t'+this.root,...this.rows().map(r=>r.join('\t'))].join('\n')+'\n');
  }

  // ---- clock and network

  /** The time this computer shows. */
  now(){return this.clock.now()+this.skewMs;}
  mono(at=Date.now()){return this.asleep?this.monoSeen:this.monoSeen+(at-this.monoAt)*this.clock.pace;}
  #state(){
    const {net}=this;
    const at=Date.now(),seen=this.clock.at(at)+this.skewMs,last=this.steps.at(-1),ns=ms=>BigInt(Math.round(ms))*1000000n;
    if(!last||last.pace!==this.clock.pace||Math.abs(last.seen+(at-last.at)*last.pace-seen)>=1){assert(this.steps.length<1024);this.steps.push({at,seen,pace:this.clock.pace});}
    const buf=Buffer.alloc(CTL);
    buf.writeUInt32LE(0x314e4247,0);buf.writeUInt32LE(1,4);
    buf.writeBigInt64LE(this.trueMono(),8);
    buf.writeBigInt64LE(ns(this.monoSeen),16);
    buf.writeBigInt64LE(BigInt(this.clock.pace),24);
    buf.writeUInt32LE(this.cutOff?0:1,32);buf.writeUInt32LE(net.port,36);
    buf.writeUInt32LE(this.steps.length,40);buf.writeUInt32LE(net.hosts.length,44);
    buf.write('box',48);buf.write(HOME,80);buf.write(this.name,208);buf.write(join(this.sys,'ca.pem'),272);
    this.steps.forEach((s,i)=>{buf.writeBigInt64LE(ns(s.at),STEPS+i*24);buf.writeBigInt64LE(ns(s.seen),STEPS+i*24+8);buf.writeBigInt64LE(BigInt(s.pace),STEPS+i*24+16);});
    net.hosts.forEach(({name,ip},i)=>{
      buf.write(name,HOSTS+i*112);
      buf.set(ip.split('.').map(Number),HOSTS+i*112+104);
    });
    writeSync(this.fd,buf,0,CTL,0);
  }
  // The monotonic clock of this machine at `monoAt`, for the shim.
  trueMono(){return process.hrtime.bigint()-BigInt(Math.round((Date.now()-this.monoAt)*1e6));}
  #mono(seen){this.monoSeen=seen;this.monoAt=Date.now();}
  /** The world moved on by `ms` while this computer stayed awake: both its clocks move. */
  passed(ms){this.#nudge(()=>{this.#mono(this.mono()+ms);this.#state();});}
  /** The pace of the world changed at this moment. */
  paced(change){
    if(this.asleep||!this.on){this.#mono(this.mono());change();return ()=>this.#state();}
    const pids=this.#stop();this.#mono(this.mono());change();
    return ()=>{this.#state();this.#go(pids);};
  }
  setSkew(ms){this.skewMs=ms;this.#nudge(()=>this.#state());}
  cut(){this.cutOff=true;this.#state();this.net.freeze(true);}
  restore(){this.cutOff=false;this.net.freeze(false);this.#state();}

  // ---- power

  async start(){
    assert(!this.on,'The computer is already on.');
    this.on=true;this.bootCount++;powered.add(this);
    for(const dir of ['run','tmp','windows']){rmSync(join(this.sys,dir),{recursive:true,force:true});mkdirSync(join(this.sys,dir),{mode:0o700});}
    // Two displays, as on a Grok computer. The person's phone shows `this.display`.
    mkdirSync(join(this.sys,'tmp/.X11-unix'));
    this.shown=await Promise.all(this.displays.map(d=>new Display({path:join(this.sys,'tmp/.X11-unix/X'+d.slice(1)),
      titles:()=>this.windows.filter(w=>w.open&&w.display===d).map(w=>w.screen.title||w.title||'Terminal')}).open()));
    this.#state();
    await this.#session();
    return this;
  }
  /** The person's login session: a message bus and the system keyring behind it, on this computer's disk. */
  async #session(){
    const bus=join(this.sys,'run','bus'),conf=join(this.sys,'bus.conf');
    writeFileSync(conf,`<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig><type>session</type><apparmor mode="disabled"/><listen>unix:path=${bus}</listen><auth>EXTERNAL</auth>
<policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>\n`);
    const data=join(this.disk,'home/.local/share');
    mkdirSync(join(data,'keyrings'),{recursive:true,mode:0o700});
    const env={PATH:'/usr/bin:/bin',HOME:join(this.disk,'home'),XDG_DATA_HOME:data,XDG_RUNTIME_DIR:join(this.sys,'run'),
      DBUS_SESSION_BUS_ADDRESS:'unix:path='+bus,LANG:'C.UTF-8'};
    this.#daemon('/usr/bin/dbus-daemon',['--config-file='+conf,'--nofork','--nopidfile'],env);
    for(let i=0;!existsSync(bus);i++){assert(i<200,'No message bus.');await delay(25);}
    const ring=this.#daemon('/usr/bin/gnome-keyring-daemon',['--foreground','--components=secrets','--unlock'],env);
    ring.stdin.end('bench-login');
    for(let i=0;;i++){
      const names=await new Promise(done=>{
        const p=spawn('/usr/bin/dbus-send',['--session','--print-reply','--dest=org.freedesktop.DBus','/','org.freedesktop.DBus.ListNames'],{env});
        let text='';p.stdout.on('data',d=>text+=d);p.on('close',()=>done(text));
      });
      if(names.includes('org.freedesktop.secrets'))return;
      assert(i<400,'No system keyring.');await delay(50);
    }
  }
  #daemon(file,args,env){
    const child=spawn(file,args,{env,stdio:['pipe','ignore','ignore']});
    child.stdin.on('error',()=>{});
    const entry={pid:child.pid,system:true,ended:new Promise(done=>child.on('exit',done))};
    this.programs.add(entry);
    child.on('exit',()=>this.programs.delete(entry));
    return child;
  }
  pids(){
    const all=new Set();
    for(const p of this.programs){if(p.system)all.add(p.pid);for(const pid of family(p.pid))all.add(pid);}
    return [...all];
  }
  #stop(){
    // Parents first, until a look finds nobody new.
    const done=new Set();
    for(let round=0;round<20;round++){
      const fresh=this.pids().filter(p=>!done.has(p));
      if(!fresh.length)break;
      for(const pid of fresh){signal(pid,'SIGSTOP');done.add(pid);}
    }
    return [...done];
  }
  #go(pids){for(const pid of [...pids].reverse())signal(pid,'SIGCONT');}
  #nudge(change){
    if(this.asleep||!this.on)return change();
    const pids=this.#stop();change();this.#go(pids);
  }
  /** All processes stop. The other computers and the world go on. */
  sleep(){
    assert(this.on&&!this.asleep);
    this.stopped=this.#stop();
    this.#mono(this.mono());
    this.asleep=true;
    this.net.freeze(true);
  }
  /** Processes go on. The wall clock shows the true time, the monotonic one stood still meanwhile. */
  wake(){
    assert(this.asleep);
    this.#mono(this.monoSeen);
    this.asleep=false;
    this.#state();
    // The other side gave up on every open connection long ago.
    this.net.freeze(Boolean(this.cutOff));
    this.#go(this.stopped);
  }
  /** Power gone: nothing gets the chance to tidy up. */
  async kill(){
    this.on=false;this.asleep=false;
    for(const d of this.shown??[])d.close();
    const programs=[...this.programs];
    for(let round=0;round<20;round++){
      const pids=this.pids();
      if(!pids.length)break;
      for(const pid of pids)signal(pid,'SIGKILL');
      await delay(20);
    }
    await Promise.all(programs.map(p=>p.ended));
    powered.delete(this);
    this.net.drop();
  }
  async restart(){await this.kill();return this.start();}
  /** A copy of a folder as it is in this moment. Sockets are no files anybody can copy. */
  keep(seen,to){
    const pids=this.on&&!this.asleep?this.#stop():[];
    try{cpSync(this.path(seen),to,{recursive:true,filter:from=>!lstatSync(from).isSocket()});}finally{this.#go(pids);}
    return {at:seen,copy:to};
  }
  /**
   * An update, Recover or Reset of a Grok computer: a new one with the files of the old one. Programs that ran, temporary
   * files and the folders in `without` are gone. `older` (from `keep`) is a folder that came back as it was some time before.
   */
  async replace({without=[],older}={}){
    if(this.on)await this.kill();
    for(const dir of ['/var/tmp',...without,...(older?[older.at]:[])])rmSync(this.path(dir),{recursive:true,force:true});
    mkdirSync(this.path('/var/tmp'),{mode:0o700});
    if(older)cpSync(older.copy,this.path(older.at),{recursive:true});
    return this.start();
  }
  async delete(){
    if(this.on)await this.kill();
    closeSync(this.fd);
    rmSync(this.root,{recursive:true,force:true});
  }

  // ---- files

  read(seen){return readFileSync(this.path(seen));}
  exists(seen){return existsSync(this.path(seen));}
  write(seen,data,mode=0o600){
    const to=this.path(seen);
    mkdirSync(dirname(to),{recursive:true,mode:0o700});
    writeFileSync(to,data,{mode});
  }
  /** Copy a file or folder of the bench onto this computer, as an unpacked archive. */
  list(seen){return readdirSync(this.path(seen));}
  put(from,seen){
    const to=this.path(seen);
    mkdirSync(dirname(to),{recursive:true,mode:0o700});
    cpSync(from,to,{recursive:true,errorOnExist:true,force:false,mode:0});
  }

  // ---- programs

  env(extra={}){
    return {HOME,USER:'box',LOGNAME:'box',SHELL:'/bin/bash',PATH:`${HOME}/.local/bin:/usr/local/bin:/usr/bin:/bin`,
      LANG:'C.UTF-8',TZ:'UTC',XDG_RUNTIME_DIR:RUN,DBUS_SESSION_BUS_ADDRESS:`unix:path=${RUN}/bus`,DISPLAY:':1',...extra};
  }
  #host(argv,{cwd=HOME,env,size,comm}={}){
    assert(this.on&&!this.asleep,'The computer is off or asleep.');
    const so=join(this.sys,'bench.so');
    const want={argv,cwd:this.path(cwd),size,comm,enter:join(this.sys,'enter'),events:3,control:4,
      env:{...this.env(env),LD_PRELOAD:so,GB_SO:so,GB_CTL:this.ctl,GB_MAP:this.map}};
    const child=spawn('/usr/bin/python3',['-I','-B',join(here,'host.py'),JSON.stringify(want)],
      {stdio:['pipe','pipe','pipe','pipe','pipe'],env:{PATH:'/usr/bin:/bin'}});
    const events=new EventEmitter().setMaxListeners(0);
    let rest='';
    child.stdio[3].on('data',d=>{
      const lines=(rest+d).split('\n');rest=lines.pop();
      for(const line of lines){const e=JSON.parse(line);events.emit('event',e);}
    });
    for(const s of child.stdio)s.on('error',()=>{});
    const entry={pid:child.pid,child,events,argv};
    entry.exited=new Promise(done=>events.on('event',e=>{if('exit' in e){entry.code=e.exit;done(e.exit);}}));
    entry.ended=new Promise(done=>child.on('exit',()=>{this.programs.delete(entry);if(entry.code===undefined)events.emit('event',{exit:-9});done();}));
    entry.order=o=>child.stdio[4].write(JSON.stringify(o)+'\n');
    this.programs.add(entry);
    return entry;
  }
  /** Processes of this computer whose command line meets `pattern`. */
  find(pattern){
    return this.pids().filter(pid=>{
      try{return pattern.test(readFileSync(`/proc/${pid}/cmdline`,'utf8').replace(/\0/g,' ').trim());}catch{return false;}
    });
  }
  /** kill -9 of single processes: a crash of one part while the rest goes on. */
  crash(pattern){const pids=this.find(pattern);for(const pid of pids)signal(pid,'SIGKILL');return pids.length;}
  /** Run a program to its end, or give it a handle with `wait:false`. */
  run(argv,{timeout=60000,input,wait=true,...options}={}){
    const p=this.#host(argv,options);
    p.out='';p.err='';
    p.child.stdout.setEncoding('utf8').on('data',d=>{p.out+=d;p.events.emit('out');});
    p.child.stderr.setEncoding('utf8').on('data',d=>{p.err+=d;p.events.emit('out');});
    if(input!==undefined)p.child.stdin.end(input);
    if(!wait)return p;
    return (async()=>{
      const late=new AbortController();
      const code=await Promise.race([p.exited,delay(timeout,'late',{signal:late.signal,ref:false}).catch(()=>{})]);
      late.abort();
      if(code==='late'){for(const pid of family(p.pid))signal(pid,'SIGKILL');}
      await Promise.race([p.ended,delay(300)]);
      return {code,out:p.out,err:p.err};
    })();
  }
  /** Open a terminal window and give back a hand on it. */
  terminal(argv,{cols=70,rows=24,env,display=this.display,...options}={}){
    const p=this.#host(argv,{comm:'xfce4-terminal',...options,size:[cols,rows],env:{TERM:'xterm-256color',DISPLAY:display,...env}});
    return new Terminal(this,p,{cols,rows,display});
  }
}

const KEYS={enter:'\r',escape:'\x1b',left:'\x1b[D',right:'\x1b[C',up:'\x1b[A',down:'\x1b[B',tab:'\t',backspace:'\x7f','ctrl-c':'\x03','ctrl-d':'\x04',space:' '};

/** A terminal window, driven the way a person does: read the screen, type, press, tap. */
export class Terminal{
  history='';
  constructor(computer,program,{cols,rows,display}){
    Object.assign(this,{computer,program,display,screen:new Screen(cols,rows)});
    program.child.stdout.on('data',d=>{
      const reply=this.screen.write(d);
      this.history+=d.toString('utf8');
      if(reply)this.#send(reply);
      program.events.emit('out');
    });
    program.child.stderr.on('data',d=>{this.trouble=(this.trouble??'')+d;});
    this.exited=program.exited;
    this.ended=program.ended;
  }
  get open(){return this.program.code===undefined;}
  get code(){return this.program.code;}
  #send(text){this.program.child.stdin.write(text);}
  /** What the person sees now, as text. */
  picture(){return this.screen.text();}
  /** Everything that was ever printed, without control codes. */
  printed(){return this.history.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g,'').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/\x1b[@-_]/g,'').replace(/\r/g,'');}
  /** A person types one key after the other. */
  async type(text,{gap=3}={}){for(const c of text){this.#send(c);if(gap)await delay(gap);}}
  async press(...keys){for(const k of keys){assert(k in KEYS,k);this.#send(KEYS[k]);await delay(60);}}
  /** Tap on a word that is on the screen. */
  async tap(word){
    const at=this.screen.find(word);
    assert(at,'Not on the screen: '+word+'\n'+this.picture());
    this.#send(`\x1b[<0;${at.x};${at.y}M`);await delay(60);this.#send(`\x1b[<0;${at.x};${at.y}m`);
  }
  resize(cols,rows){this.screen.resize(cols,rows);this.program.order({size:[cols,rows]});}
  close(){this.program.order({close:true});}
  /** Wait until a text is on the screen (or was printed, with `ever`). */
  async see(what,{timeout=30000,ever=false}={}){
    const hit=()=>{const text=ever?this.printed():this.picture();return what instanceof RegExp?what.exec(text):text.includes(what)?[what]:null;};
    const end=Date.now()+timeout;
    for(;;){
      const m=hit();
      if(m)return m;
      if(!this.open){
        await Promise.race([this.ended,delay(200)]);
        const last=hit();
        if(last)return last;
        throw Object.assign(Error(`The program ended (${this.code}) before "${what}" was seen.\n${this.printed().slice(-3000)}`),{code:'ENDED'});
      }
      if(Date.now()>end)throw Object.assign(Error(`"${what}" was not seen in ${timeout} ms.\n${this.picture()}`),{code:'LATE'});
      await new Promise(done=>{const t=setTimeout(done,100);this.program.events.once('out',()=>{clearTimeout(t);done();});});
    }
  }
}
