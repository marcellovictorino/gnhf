#!/usr/bin/env node
import {appendFileSync,readFileSync,existsSync} from 'node:fs';
const p=process.env.PROVIDER_CALLS;
const calls=existsSync(p)?readFileSync(p,'utf8').trim().split('\n').filter(Boolean).length:0;
appendFileSync(p,JSON.stringify({time:new Date().toISOString(),pid:process.pid,call:calls+1})+'\n');
await new Promise(r=>setTimeout(r,Number(process.env.PROVIDER_DELAY)));
const mode=process.env.PROVIDER_MODE;
const recovered=process.env.PROVIDER_SHORT==='true' && calls>0;
if(!recovered && mode.startsWith('rejection')) {
 console.log(JSON.stringify({type:'rate_limit_event',rate_limit_info:{status:'rejected',...(mode==='rejection-unknown'?{}:{resetsAt:Date.now()/1000+(process.env.PROVIDER_SHORT==='true'?1:18000)})}}));
 process.exitCode=1;
} else {
 if(mode.startsWith('overage')) console.log(JSON.stringify({type:'rate_limit_event',rate_limit_info:{status:'allowed',isUsingOverage:true,resetsAt:Date.now()/1000+18000}}));
 if(mode==='failure'||mode==='overage-error') { console.error('Synthetic transient provider transport failure'); process.exitCode=1; }
 else {
  appendFileSync('README.md','\nCompleted by disposable provider boundary.\n');
  console.log(JSON.stringify({type:'result',subtype:'success',total_cost_usd:0,usage:{input_tokens:10,output_tokens:5},structured_output:{success:true,summary:'Complete isolated deadline exercise',key_changes_made:['Update disposable README'],key_learnings:[]}}));
 }
}
