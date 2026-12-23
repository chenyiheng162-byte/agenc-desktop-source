// What runs share so that they do not make it anew: built tools, and set-up disks. KEPT names another folder.
import {mkdirSync} from 'node:fs';
import {join} from 'node:path';

export function kept(name){
  const dir=join(process.env.KEPT??'/tmp/gb-kept',name);
  mkdirSync(dir,{recursive:true,mode:0o700});
  return dir;
}
