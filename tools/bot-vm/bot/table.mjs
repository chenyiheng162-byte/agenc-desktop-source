// The journeys of the complete version, with their faults.   node table.mjs [OUT] [plain|faults|all] [only this text]
import {join} from 'node:path';
import {runAll} from '../lib/table.mjs';
import {FAULTS,HEAD,PLAIN,judge} from './cases.mjs';

const [out,which='all',only]=process.argv.slice(2);
const all=[...which==='faults'?[]:PLAIN,...which==='plain'?[]:FAULTS];
const cases=(only?all.filter(c=>Object.values(c).join(' ').includes(only)):all).filter(c=>c.journey!=='J13'||process.env.RELEASES);
const {table,rows}=await runAll({script:join(import.meta.dirname,'run.mjs'),cases,atOnce:Number(process.env.AT_ONCE??4),timeout:900_000,judge,out,head:HEAD});
console.log(table);
const count={};for(const r of rows)count[r.verdict]=(count[r.verdict]??0)+1;
console.log(Object.entries(count).map(([k,n])=>`${n} ${k}`).join(', '));
