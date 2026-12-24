// The way out of a bench computer. Every computer has its own front door: one HTTPS server that answers for
// AgenC's and Solana's names with the bench's own certificate. The switch for the network is here too.
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:https';
import {join} from 'node:path';

/** Names a computer can look up, with an address that looks public. Nothing is ever sent there. */
export const HOSTS=[
  'api.mainnet-beta.solana.com','agenc.ag','attest.agenc.ag','marketplace.agenc.tech','id.agenc.ag',
  'hppmdbethfb8gze5.public.blob.vercel-storage.com','hermes.pyth.network','registry.npmjs.org',
].map((name,i)=>({name,ip:`76.76.21.${10+i}`}));

/** A certificate authority that only this bench knows, made fresh for every bench. */
export function certificates(dir){
  mkdirSync(dir,{recursive:true,mode:0o700});
  const file=n=>join(dir,n),run=(...a)=>execFileSync('/usr/bin/openssl',a,{stdio:'pipe'});
  if(!existsSync(file('server.pem'))){
    const span=['-not_before','20200101000000Z','-not_after','20500101000000Z'];
    run('req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:prime256v1','-nodes','-keyout',file('ca.key'),'-out',file('ca.pem'),
      '-subj','/CN=bench only',...span,'-addext','basicConstraints=critical,CA:TRUE','-addext','keyUsage=critical,keyCertSign');
    run('req','-newkey','ec','-pkeyopt','ec_paramgen_curve:prime256v1','-nodes','-keyout',file('server.key'),'-out',file('server.csr'),'-subj','/CN=bench');
    writeFileSync(file('names'),'subjectAltName='+HOSTS.map(h=>'DNS:'+h.name).join(',')+'\nbasicConstraints=critical,CA:FALSE\n');
    run('x509','-req','-in',file('server.csr'),'-CA',file('ca.pem'),'-CAkey',file('ca.key'),'-CAcreateserial','-out',file('server.pem'),'-extfile',file('names'),...span);
  }
  return {ca:file('ca.pem'),cert:readFileSync(file('server.pem')),key:readFileSync(file('server.key'))};
}

/**
 * One computer's front door. `answer(request)` gives {status,headers,body}, or
 * {lost:true} for an answer that gets lost on the way back, or {hang:true} for one that never comes.
 */
export class FrontDoor{
  hosts=HOSTS;
  sockets=new Set();
  frozen=false;
  constructor({name,certs,answer,now=Date.now}){
    this.name=name;this.ca=certs.ca;
    this.server=createServer({cert:certs.cert,key:certs.key,keepAlive:true},async(req,res)=>{
      const {socket}=req;
      const chunks=[];
      try{for await(const c of req)chunks.push(c);}catch{return;}
      const host=String(req.headers.host??'').replace(/:443$/,'');
      let a;
      try{a=await answer({computer:name,host,method:req.method,url:req.url,headers:req.headers,body:Buffer.concat(chunks)});}
      catch(error){a={status:500,body:JSON.stringify({error:'bench: '+error.message})};this.trouble?.(error,host,req.url);}
      if(a.hang)return;
      // Nobody hears an answer on a line that was cut or whose computer sleeps.
      if(this.frozen||socket.doomed){socket.doomed=true;return;}
      if(a.lost){socket.destroy();return;}
      const body=a.body===undefined?Buffer.alloc(0):Buffer.isBuffer(a.body)?a.body:Buffer.from(typeof a.body==='string'?a.body:JSON.stringify(a.body));
      // The other side's answers carry the time of the world, also after a night that went by in a moment.
      res.writeHead(a.status??200,{date:new Date(now()).toUTCString(),'content-type':'application/json','content-length':body.length,...a.headers});
      res.end(req.method==='HEAD'?undefined:body);
    });
    this.server.keepAliveTimeout=60000;
    this.server.on('connection',s=>{this.sockets.add(s);s.on('close',()=>this.sockets.delete(s));s.on('error',()=>{});});
    this.server.on('tlsClientError',()=>{});
  }
  async open(){this.server.listen(0,'127.0.0.1');await once(this.server,'listening');this.port=this.server.address().port;return this;}
  freeze(on){
    this.frozen=on;
    if(on)for(const s of this.sockets){s.doomed=true;s.pause();}
    else for(const s of this.sockets)if(s.doomed)s.destroy();
  }
  drop(){for(const s of this.sockets)s.destroy();this.frozen=false;}
  async close(){this.drop();this.server.closeAllConnections();await new Promise(done=>this.server.close(done));}
}
