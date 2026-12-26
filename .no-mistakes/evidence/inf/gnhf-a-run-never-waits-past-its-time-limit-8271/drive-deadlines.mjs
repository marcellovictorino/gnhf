import { mkdirSync, writeFileSync, readFileSync, readdirSync, appendFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
const root = process.cwd();
const evidence = '~/.no-mistakes/evidence/01MASMFEF554XC4EQZXF1J1Y22';
const scratch = join(root, '.deadline-live');
assert(!existsSync(scratch), 'Refuse to overwrite an existing fixture directory');
mkdirSync(scratch);
const specs = [
 {name:'late-rejection', mode:'rejection', delay:3500, deadline:2000, wait:false, budget:'0'},
 {name:'late-overage', mode:'overage-success', delay:3500, deadline:2000, wait:false, commits:1},
 {name:'rejection-cutoff', mode:'rejection', delay:500, deadline:3000, wait:'rate-limit'},
 {name:'unknown-reset-cutoff', mode:'rejection-unknown', delay:500, deadline:3000, wait:'rate-limit'},
 {name:'overage-cutoff', mode:'overage-success', delay:500, deadline:3000, wait:'overage', commits:1},
 {name:'failed-overage-cutoff', mode:'overage-error', delay:500, deadline:3000, wait:'overage'},
 {name:'failure-backoff-cutoff', mode:'failure', delay:500, deadline:3000, wait:'backoff'},
 {name:'short-wait-resumes', mode:'rejection', delay:200, deadline:90000, wait:'rate-limit', short:true, commits:1},
];
const agent = `#!/usr/bin/env node
import {appendFileSync,readFileSync,existsSync} from 'node:fs';
const p=process.env.PROVIDER_CALLS;
const calls=existsSync(p)?readFileSync(p,'utf8').trim().split('\\n').filter(Boolean).length:0;
appendFileSync(p,JSON.stringify({time:new Date().toISOString(),pid:process.pid,call:calls+1})+'\\n');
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
  appendFileSync('README.md','\\nCompleted by disposable provider boundary.\\n');
  console.log(JSON.stringify({type:'result',subtype:'success',total_cost_usd:0,usage:{input_tokens:10,output_tokens:5},structured_output:{success:true,summary:'Complete isolated deadline exercise',key_changes_made:['Update disposable README'],key_learnings:[]}}));
 }
}
`;
writeFileSync(join(evidence,'synthetic-provider.mjs'),agent);
const selected = process.env.ONLY_SCENARIO ? specs.filter(s=>s.name===process.env.ONLY_SCENARIO) : specs;
assert(selected.length>0);
const results=process.env.ONLY_SCENARIO ? JSON.parse(readFileSync(join(evidence,'results.json'),'utf8')).filter(r=>r.name!==process.env.ONLY_SCENARIO) : [];
async function drive(s) {
 const dir=join(scratch,s.name), repo=join(dir,'repo'), home=join(dir,'home');
 mkdirSync(repo,{recursive:true}); mkdirSync(join(home,'.gnhf'),{recursive:true}); mkdirSync(join(dir,'hooks'));
 const bin=join(home,'provider.mjs'); writeFileSync(bin,agent,{mode:0o755});
 const env={...process.env,HOME:home,USERPROFILE:home,XDG_CONFIG_HOME:home,XDG_CACHE_HOME:home,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_SYSTEM:'/dev/null',GIT_TERMINAL_PROMPT:'0',GNHF_TELEMETRY:'0',PROVIDER_CALLS:join(home,'calls.jsonl'),PROVIDER_MODE:s.mode,PROVIDER_DELAY:String(s.delay),PROVIDER_SHORT:String(!!s.short)};
 const git=(args)=>execFileSync('git',args,{cwd:repo,env,encoding:'utf8'}).trim();
 git(['init','-b','main']); git(['config','user.name','Deadline test']); git(['config','user.email','deadline@example.invalid']); git(['config','core.hooksPath',join(dir,'hooks')]);
 writeFileSync(join(repo,'README.md'),'# Disposable deadline test\n'); git(['add','README.md']); git(['commit','-m','Initial disposable repository']);
 writeFileSync(join(home,'.gnhf','config.yml'),`agent: claude\npreventSleep: false\nmaxConsecutiveFailures: 3\nagentPathOverride:\n  claude: ${JSON.stringify(bin)}\n`);
 const args=[join(root,'dist/cli.mjs'),'Exercise deadline in isolated repository','--agent','claude','--current-branch','--prevent-sleep','off','--max-run-time',`${s.deadline}ms`,'--max-iterations',s.short?'1':'10',...(s.budget?['--max-rate-limit-wait',s.budget]:[])];
 let stdout='',stderr='',timedOut=false;
 const wallStart=Date.now();
 const child=spawn(process.execPath,args,{cwd:repo,env,stdio:['pipe','pipe','pipe']});
 child.stdin.end(); child.stdout.on('data',d=>stdout+=d); child.stderr.on('data',d=>stderr+=d);
 const watchdog=setTimeout(()=>{timedOut=true;child.kill('SIGTERM');},s.short?80000:12000);
 const code=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',(code,signal)=>resolve({code,signal}));});
 clearTimeout(watchdog);
 const wallElapsed=Date.now()-wallStart;
 const runBase=join(repo,'.gnhf/runs');
 const runs=readdirSync(runBase); assert.equal(runs.length,1);
 const runDir=join(runBase,runs[0]);
 const log=readFileSync(join(runDir,'gnhf.log'),'utf8');
 const end=JSON.parse(readFileSync(join(runDir,'end-state.json'),'utf8'));
 const events=log.trim().split('\n').map(l=>JSON.parse(l));
 const calls=readFileSync(env.PROVIDER_CALLS,'utf8').trim().split('\n').map(l=>JSON.parse(l));
 const start=events.find(e=>e.event==='orchestrator:start');
 const abort=events.find(e=>e.event==='orchestrator:abort');
 const elapsed=Date.parse(abort?.timestamp)-Date.parse(start?.timestamp);
 const waitStarts=events.filter(e=>e.event.endsWith(':wait:start')||e.event==='backoff:start');
 const waitEnds=events.filter(e=>e.event.endsWith(':wait:end')||e.event==='backoff:end');
 const commits=Number(git(['rev-list','--count','HEAD']))-1;
 const cleanOutput=stdout.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'');
 writeFileSync(join(evidence,`${s.name}.log`),`COMMAND: node dist/cli.mjs ${args.slice(1).join(' ')}\nSynthetic provider mode=${s.mode}, delay=${s.delay}ms; reset=${s.short?'1 second':'5 hours or absent'}\nEXIT: ${JSON.stringify(code)} wallElapsedMs=${wallElapsed}\n\nCLI STDOUT:\n${cleanOutput}\nCLI STDERR:\n${stderr}\n\nPRODUCT DEBUG LOG:\n${log}\nPERSISTED END STATE:\n${JSON.stringify(end,null,2)}\nPROVIDER INVOCATIONS:\n${JSON.stringify(calls,null,2)}\nCOMMITS ADDED: ${commits}\n`);
 const errors=[];const check=(fn)=>{try{fn()}catch(e){errors.push(e.message)}};
 check(()=>assert(!timedOut,'CLI exceeded watchdog'));
 check(()=>assert.equal(code.code,0));
 check(()=>assert.equal(code.signal,null));
 check(()=>assert.equal(end.status,'aborted'));
 check(()=>assert.equal(commits,s.commits??0));
 check(()=>assert.equal(calls.length,s.short?2:1));
 if(s.short){
  check(()=>assert.equal(end.stopCondition,'max iterations reached (1)'));
  check(()=>assert.equal(waitStarts.length,1));check(()=>assert.equal(waitEnds.length,1));
  check(()=>assert(Date.parse(calls[1].time)-Date.parse(calls[0].time)>=60000,'Resumed before reset plus documented 60-second buffer'));
  check(()=>assert(elapsed<90000,'Short wait consumed the whole deadline'));
 }else{
  check(()=>assert.equal(end.stopCondition,`max run time reached (${s.deadline}ms)`));
  check(()=>assert.equal(abort.reason,end.stopCondition));
  if(s.wait){
   check(()=>assert.equal(waitStarts.length,s.mode==='overage-error'?2:1));check(()=>assert.equal(waitEnds.length,waitStarts.length));
   if(s.mode==='overage-error'){
    check(()=>assert.equal(waitStarts[1].event,'backoff:start'));
    check(()=>assert(Date.parse(waitEnds[1].timestamp)-Date.parse(waitStarts[1].timestamp)<100,'Post-deadline backoff must not delay exit'));
   }
   check(()=>assert.equal(waitStarts[0].event,s.wait==='backoff'?'backoff:start':`${s.wait}:wait:start`));
   check(()=>assert(elapsed>=s.deadline-5 && elapsed<s.deadline+1500,`Deadline elapsed ${elapsed}ms outside allowed scheduling margin`));
   check(()=>assert(Date.parse(waitStarts[0].timestamp)-Date.parse(start.timestamp)>s.delay-100,'Wait started before agent finished'));
  }else{
   check(()=>assert.equal(waitStarts.length,0));
   check(()=>assert(elapsed>=s.delay && elapsed<s.delay+1800,'In-flight iteration was interrupted or followed by an excessive wait'));
  }
 }
 const result={name:s.name,result:errors.length?'fail':'pass',wallElapsedMs:wallElapsed,orchestratorElapsedMs:elapsed,providerCalls:calls.length,waitStarts:waitStarts.map(e=>e.event),commitsAdded:commits,stopCondition:end.stopCondition,errors};
 results.push(result);writeFileSync(join(evidence,'results.json'),JSON.stringify(results,null,2)+'\n');
 console.log(JSON.stringify(result));
}
try { await Promise.all(selected.map(drive)); } finally { rmSync(scratch,{recursive:true}); }
assert(results.length===specs.length && results.every(r=>r.result==='pass'),'One or more live scenarios failed');
