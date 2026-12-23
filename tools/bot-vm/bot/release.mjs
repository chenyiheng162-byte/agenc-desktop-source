// The installer's address and the release page of a bench, with test releases. They are built with
//   node scripts/build-bot-market.mjs --preview --feed feed.json --out DIR
// where feed.json names the page below and the public half of key.pem. A finished public archive takes no other release.
import {createHash,createPrivateKey,sign} from 'node:crypto';
import {existsSync,readdirSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {HOSTS} from '../lib/net.mjs';

export const PAGE='https://github.com/tetsuo-ai/agenc-desktop-releases/releases';
const CHANNEL='latest-grok-linux.yml',root=new URL(PAGE).pathname;

export class Releases{
  files=new Map();
  latest=null;
  /** `dir` holds key.pem, grok-bot.sh and AgenC-Grok-<version>-preview.tar.gz for some versions. */
  constructor(dir){
    this.dir=dir;
    this.key=createPrivateKey(readFileSync(join(dir,'key.pem')));
    this.versions=readdirSync(dir).map(f=>/^AgenC-Grok-(\d+\.\d+\.\d+)-preview\.tar\.gz$/.exec(f)?.[1]).filter(Boolean).sort();
  }
  /** Before the bench opens: its certificate names these hosts too. */
  static in(dir){
    if(!dir||!existsSync(join(dir,'key.pem')))return null;
    for(const [i,name] of ['get.agenc.ag','github.com'].entries())if(!HOSTS.some(h=>h.name===name))HOSTS.push({name,ip:`76.76.21.${30+i}`});
    return new Releases(dir);
  }
  /** A new version is out. The installer script follows when `installer` is set, as at a release. */
  publish(version,{installer=true}={}){
    const bytes=readFileSync(join(this.dir,`AgenC-Grok-${version}-preview.tar.gz`)),name=`AgenC-Grok-${version}.tar.gz`,folder=`/download/v${version}/`;
    const channel=Buffer.from(`version: ${version}\nfiles:\n  - url: ${name}\n    sha512: ${createHash('sha512').update(bytes).digest('base64')}\n    size: ${bytes.length}\n`);
    const digest=createHash('sha256').update(bytes).digest('hex');
    this.files.set(folder+name,bytes);
    this.files.set(folder+'SHA256SUMS',Buffer.from(`${digest}  ${name}\n`));
    this.files.set(folder+CHANNEL,channel);
    this.files.set(folder+CHANNEL+'.sig',Buffer.from(sign(null,Buffer.concat([Buffer.from(`agenc-desktop-update-v1\n${CHANNEL}\n`),channel]),this.key).toString('base64')+'\n'));
    this.latest=version;
    if(installer)this.script=readFileSync(join(this.dir,'grok-bot.sh'),'utf8').replace(/^  release=.*$/m,'  release='+version).replace(/^  digest=.*$/m,'  digest='+digest);
  }
  answer({host,url,method}){
    if(host==='get.agenc.ag')return url==='/grok-bot.sh'&&this.script?{body:this.script,headers:{'content-type':'text/plain'}}:{status:404,body:'not found'};
    if(host!=='github.com')return undefined;
    const path=decodeURIComponent(new URL(url,'https://github.com').pathname);
    const file=path.startsWith(root)?path.slice(root.length).replace(/^\/latest\/download\//,`/download/v${this.latest}/`):null,body=file&&this.files.get(file);
    void method;
    return body?{body,headers:{'content-type':'application/octet-stream'}}:{status:404,body:'Not Found'};
  }
}
