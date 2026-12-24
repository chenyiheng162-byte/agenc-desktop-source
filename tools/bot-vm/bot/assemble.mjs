// Puts AgenC in Grok Bot together from two checkouts, as its archive lays the files out: the command, the program,
// the wallet service and, where the checkout has it, the installer. For runs before there is a finished archive.
import {createHash} from 'node:crypto';
import {chmodSync,copyFileSync,cpSync,existsSync,mkdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {esbuild} from '../lib/people.mjs';

const banner={js:"import { createRequire as __nodeRequire } from 'node:module'; const require = __nodeRequire(import.meta.url);"};
/** The wallet and the worker come from `sources`, their packages from `modules`, a built checkout. */
export function fromSources({sources,modules}){
  const wallet=join(modules,'packages/agenc-wallet');
  return {name:'agenc-sources',setup(b){
    b.onResolve({filter:/^@tetsuo-ai\/agenc-worker$/},()=>({path:join(sources,'packages/agenc-worker/src/index.ts')}));
    b.onResolve({filter:/^agenc-catalog\//},a=>({path:join(sources,'packages/agenc-wallet/src',a.path.slice(14).replace(/\.js$/,'.ts'))}));
    b.onResolve({filter:/^(?:@tetsuo-ai\/marketplace-sdk|@solana|@noble|@napi-rs)/},async a=>{
      // A package finds what it needs by itself: another version of it can lie beside the wallet.
      if(a.pluginData==='own'||!a.resolveDir.startsWith(sources)||a.resolveDir.includes('/node_modules/'))return;
      return b.resolve(a.path,{kind:a.kind,resolveDir:wallet,pluginData:'own'});
    });
  }};
}
export async function assembleBot({desktop,sources,modules,out}){
  rmSync(out,{recursive:true,force:true});
  mkdirSync(out,{recursive:true,mode:0o700});
  const {build}=esbuild(),plugins=[fromSources({sources,modules})];
  const common={bundle:true,platform:'node',format:'esm',logLevel:'error',banner,plugins};
  const {version}=JSON.parse(readFileSync(join(desktop,'package.json'),'utf8')),bot=join(desktop,'src/main/headless/bot');
  const feed={releases:'https://github.com/tetsuo-ai/agenc-desktop-releases/releases',signingPublicKey:''};
  const define={__AGENC_CODEX_PLAN_PAID_JOBS__:'true',__AGENC_MARKET_VERSION__:JSON.stringify(version),__AGENC_RELEASE_FEED__:JSON.stringify(feed),
    'process.env.WS_NO_BUFFER_UTIL':'"true"','process.env.WS_NO_UTF_8_VALIDATE':'"true"'};
  await build({...common,absWorkingDir:desktop,entryPoints:[join(bot,'main.ts')],outfile:join(out,'agenc-market.mjs'),target:'node24',define});
  await build({...common,absWorkingDir:sources,entryPoints:[join(sources,'packages/agenc-wallet/src/cli.ts')],outfile:join(out,'service.mjs'),target:'node22',external:['litesvm','@napi-rs/keyring']});
  if(existsSync(join(bot,'package/main.ts')))
    await build({...common,absWorkingDir:desktop,entryPoints:[join(bot,'package/main.ts')],outfile:join(out,'setup.mjs'),target:'node24',define});
  const command=join(desktop,'packaging/bot/agenc-market');
  if(existsSync(command))copyFileSync(command,join(out,'agenc-market'));
  else writeFileSync(join(out,'agenc-market'),'#!/bin/sh\numask 077\nhere=$(dirname "$(readlink -f "$0")")\nAGENC_MARKET_COMMAND=$here/agenc-market\nexport AGENC_MARKET_COMMAND\nexec node "$here/agenc-market.mjs" "$@"\n');
  chmodSync(join(out,'agenc-market'),0o755);
  const head=dir=>{try{return execFileSync('git',['-C',dir,'log','-1','--format=%h %s'],{encoding:'utf8'}).trim();}catch{return 'unknown';}};
  return {dir:out,version,from:{desktop:head(desktop),protocol:head(sources)},
    digest:createHash('sha256').update(readFileSync(join(out,'agenc-market.mjs'))).update(readFileSync(join(out,'service.mjs'))).digest('hex').slice(0,16)};
}
/** A finished archive, unpacked. */
export function unpack(archive,out){
  rmSync(out,{recursive:true,force:true});mkdirSync(out,{recursive:true,mode:0o700});
  execFileSync('/usr/bin/tar',['-xzf',archive,'-C',out]);
  return join(out,'agenc-market');
}
void createRequire;void cpSync;
