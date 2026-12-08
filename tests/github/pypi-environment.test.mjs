// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { pypiPlan, pypiReadBudget, applyPypi, publicEnvironmentReader, validatePypi } from '../../tools/github/pypi-environment.mjs';
import { annotatePypi, runPypiAudit } from '../../tools/github/audit-pypi.mjs';
import { decide } from '../../tools/github/audit-status.mjs';
const inventory = {owner:'Living-Proof-Labs',repositories:['package']};
const policy = {pypi_environments:['package']};
const selected = {protected_branches:false,custom_branch_policies:true};
const clone = x => structuredClone(x);
function fixture(env = null, branches = []) {
 const f = {env:clone(env),branches:clone(branches),writes:[],reads:[]};
 f.reader = {async requireBudget() {}, async get(p) {
  f.reads.push(p);
  if (f.fail) throw new Error(`HTTP ${f.fail}`);
  if (p.endsWith('/package')) return {full_name:'Living-Proof-Labs/package',visibility:'public',archived:false,disabled:false,default_branch:'main'};
  if (p.includes('/deployment-branch-policies?')) return {total_count:f.branches.length,branch_policies:clone(f.branches)};
  if (p.includes('/environments?')) return {total_count:f.env?1:0,environments:f.env?[clone(f.env)]:[]};
  if (p.endsWith('/environments/pypi')) return clone(f.env);
  throw Error(p);
 }};
 f.api = {async write(method,p,body) {
  f.writes.push({method,p,body:clone(body)});
  if (f.writeError) throw Error('write unavailable');
  if (f.dropWrite) return;
  if (method==='PUT') {
   f.env ??= {id:1,name:'pypi',protection_rules:[],can_admins_bypass:true};
   f.env.deployment_branch_policy=clone(body.deployment_branch_policy);
   return clone(f.env);
  } else if (method==='POST') { const branch={id:100,...body};f.branches.push(branch);return clone(branch); }
  else if (method==='DELETE') f.branches=f.branches.filter(b=>b.id!==Number(p.split('/').pop()));
  else throw Error('unexpected write');
 }};
 f.plan=()=>pypiPlan(f.reader,inventory,'package');
 f.apply=p=>applyPypi(f.api,f.reader,inventory,'package',p,policy);
 return f;
}
const env = {id:1,name:'pypi',deployment_branch_policy:selected,can_admins_bypass:false,protection_rules:[{type:'wait_timer',wait_timer:30},{type:'required_reviewers',prevent_self_review:true,reviewers:[{type:'Team',reviewer:{id:7}}]}]};
const main = {id:9,name:'main',type:'branch'};
test('anonymous read never transmits credentials or follows redirects; errors remain unknown', async()=>{
 let seen;
 const reader=publicEnvironmentReader(async(url,init)=>{seen={url,init};return {ok:true,json:async()=>({})};});
 await reader.get('/repos/Living-Proof-Labs/package/environments?per_page=100&page=1');
 assert.equal(seen.init.method,'GET');assert.equal(seen.init.redirect,'error');assert.equal(seen.init.headers.Authorization,undefined);
 await assert.rejects(reader.get('/repos/other/package'),/outside scope/);
 for (const status of [401,403,404,429,503]) await assert.rejects(publicEnvironmentReader(async()=>({ok:false,status})).get('/repos/Living-Proof-Labs/package'),new RegExp(`HTTP ${status}`));
});
test('preview missing is read only; create restrictive, read back, then add main; idempotent',async()=>{
 const f=fixture();const plan=await f.plan();assert.equal(plan.change,true);assert.deepEqual(f.writes,[]);
 await f.apply(plan);assert.deepEqual(f.writes.map(w=>w.method),['PUT','POST']);
 assert.deepEqual(f.writes[0].body,{deployment_branch_policy:selected});assert.deepEqual(f.writes[1].body,{name:'main',type:'branch'});
 await f.apply(await f.plan());assert.equal(f.writes.length,2);
});
test('existing compliant leaves reviewers, wait timer, bypass and every other setting untouched',async()=>{
 const f=fixture(env,[main]);assert.equal((await f.plan()).change,false);await f.apply(await f.plan());assert.deepEqual(f.writes,[]);assert.deepEqual(f.env,env);
});
test('initial rollout refuses wildcard branches and main tags without destructive correction',async()=>{
 const f=fixture(env,[{id:2,name:'*',type:'branch'},{id:3,name:'main',type:'tag'}]);
 await assert.rejects(f.apply(await f.plan()),/Unexpected existing/);assert.deepEqual(f.writes,[]);assert.deepEqual(f.env,env);
});
test('wrong selection modes are known drift but fail closed without rewriting protections',async()=>{
 for (const mode of [null,{protected_branches:true,custom_branch_policies:false}]) {
  const f=fixture({...env,deployment_branch_policy:mode});const p=await f.plan();
  assert.equal(p.change,true);assert.match(p.blocked,/owner correction/);
  await assert.rejects(f.apply(p),/owner correction/);assert.equal(f.writes.length,0);
 }
});
test('unreadable, malformed and incomplete evidence never becomes absence',async()=>{
 const f=fixture();f.fail=404;await assert.rejects(f.plan(),/404/);assert.equal(f.writes.length,0);
 const g=fixture(env,[{id:9,name:'main'}]);await assert.rejects(g.plan(),/identity unverified/);
 const reader={get:async p=>p.endsWith('/package')?{full_name:'Living-Proof-Labs/package',visibility:'public',archived:false,disabled:false,default_branch:'main'}:{total_count:1,environments:[]}};
 await assert.rejects(pypiPlan(reader,inventory,'package'),/pagination/);
});
test('changed preview, failed write and failed readback stop without adding an allowance',async()=>{
 const f=fixture();const p=await f.plan();f.env=clone(env);await assert.rejects(f.apply(p),/changed/);assert.equal(f.writes.length,0);
 for(const flag of ['dropWrite','writeError']) {const g=fixture();g[flag]=true;await assert.rejects(g.apply(await g.plan()));assert.equal(g.writes.length,1);}
});
test('strict audit classifies matches, drift and unavailable separately',async()=>{
 const text='Living-Proof-Labs/package\n0 difference(s) found; 0 error(s).';
 const f=fixture(env,[main]);assert.equal(decide(await annotatePypi(text,policy,inventory,f.reader),true).status,0);
 f.branches=[];assert.equal(decide(await annotatePypi(text,policy,inventory,f.reader),true).status,2);
 f.fail=503;assert.equal(decide(await annotatePypi(text,policy,inventory,f.reader),true).status,3);
 assert.throws(()=>validatePypi({pypi_environments:['other']},inventory),/inventoried/);
});
test('unenrolled writes and private repositories fail before mutation',async()=>{
 const f=fixture();await assert.rejects(applyPypi(f.api,f.reader,inventory,'package',await f.plan(),{}),/Unenrolled/);assert.equal(f.writes.length,0);
 const get=f.reader.get;f.reader.get=async p=>{const data=await get(p);if(p.endsWith('/package')) data.visibility='private';return data;};
 await assert.rejects(f.plan(),/public/);
});
test('oversized and duplicate policy pages fail closed',async()=>{
 const f=fixture(env,[main]);const get=f.reader.get;
 f.reader.get=async p=>p.includes('/deployment-branch-policies?')?{total_count:101,branch_policies:[main]}:get(p);
 await assert.rejects(f.plan(),/pagination/);
 f.reader.get=get;f.branches.push({...main,name:'*'});await assert.rejects(f.plan(),/duplicate/);
});
test('changed protections during write fail readback before main is added',async()=>{
 const f=fixture(env,[]);const write=f.api.write;
 f.api.write=async(...args)=>{const result=await write(...args);f.env.protection_rules=[];return result;};
 await assert.rejects(f.apply(await f.plan()),/readback/);assert.equal(f.writes.length,1);
});

test('public 404 is distinct from denied; rate shortage and missing rate evidence fail closed',async()=>{
 const reader=publicEnvironmentReader(async()=>({ok:false,status:404}));
 await assert.rejects(reader.get('/repos/Living-Proof-Labs/package/environments/pypi'),/404/);
 await assert.rejects(reader.get('/repos/Living-Proof-Labs/package'),/404/);
 for(const remaining of [57,undefined]) {
  const r=publicEnvironmentReader(async()=>({ok:true,json:async()=>({resources:{core:{remaining,limit:60,reset:2000000000}}})}));
  await assert.rejects(r.requireBudget(58),/insufficient/);
 }
});

import { runInventory, pypiPreviewDigest } from '../../tools/github/reconcile-inventory.mjs';
import { readFileSync } from 'node:fs';
const baselinePolicy=JSON.parse(readFileSync(new URL('./fixtures/reconciliation-policy.json',import.meta.url)));
function fleet(existing) {
 const names=Array.from({length:15},(_,i)=>`package-${i}`);
 const states=Object.fromEntries(names.map((n,i)=>[n,fixture(i<existing?env:null,i<existing?[main]:[])]));
 const inv={schema_version:1,owner:'Living-Proof-Labs',repositories:names};
 const p={...clone(baselinePolicy),pypi_environments:names};delete p.pages.https_enforced_exempt;
 const f={reads:0,remaining:60,writes:[],requested:[],inventory:inv,policy:p,revision:'a'.repeat(40),pypiOnly:true};
 f.environmentReader={async requireBudget(n){f.requested.push(n);if(f.remaining<n)throw Error('insufficient budget; no writes');},async get(resource){
  f.reads++;f.remaining--;const name=resource.split('/')[3];return states[name].reader.get(resource.replace(name,'package'));
 }};
 f.api={async get(resource){const name=resource.split('/')[3];return {full_name:`Living-Proof-Labs/${name}`,visibility:'public',archived:false,disabled:false,default_branch:'main'};},async write(method,resource,body){
  assert.match(resource,/\/environments\/pypi(?:\/deployment-branch-policies)?$/);f.writes.push({method,resource,body});const name=resource.split('/')[3];return states[name].api.write(method,resource.replace(name,'package'),body);
 }};
 f.states=states; f.run=(dryRun,expectedPlan,approvedDigest=expectedPlan?pypiPreviewDigest(expectedPlan):undefined)=>runInventory({...f,dryRun,expectedPlan,approvedDigest});return f;
}
for(const existing of [11,12,15]) test(`pypi-only real controller request budget: ${existing} existing of 15`,async()=>{
 const f=fleet(existing);const preview=await f.run(true);
 assert.equal(preview.failures,0);assert.equal(f.reads,15+existing);assert.equal(f.writes.length,0);
 const budget=135-7*existing;assert.equal(pypiReadBudget(preview.plan.repositories.map(r=>r.pypi)),budget);
 // Protected apply is a distinct phase. No assumption of a fresh runner/IP:
 // the caller must wait until its actual remaining budget meets the gate.
 f.reads=0;f.remaining=budget-1;await assert.rejects(f.run(false,preview.plan),/insufficient/);assert.equal(f.reads,0);assert.equal(f.writes.length,0);
 f.remaining=60;const applied=await f.run(false,preview.plan);
 assert.equal(applied.failures,0);assert.equal(f.reads,75-3*existing);assert.equal(f.writes.length,2*(15-existing));
 // An independent readback phase uses 30, with a four-request reserve.
 f.reads=0;f.remaining=60;const readback=await f.run(true);assert.equal(readback.failures,0);assert.equal(f.reads,30);assert.ok(readback.repositories.every(r=>r.status==='compliant'));
});
test('wrong existing grant in saved fleet preview refuses the whole batch before writes',async()=>{
 const f=fleet(12);const plan=(await f.run(true)).plan;
 plan.repositories[0].pypi.blocked='unexpected drift';f.remaining=60;
 await assert.rejects(f.run(false,plan),/blocked/);assert.equal(f.writes.length,0);
});
test('pypi-only saved plan cannot authorize full-inventory application',async()=>{
 const f=fleet(15);const expectedPlan=(await f.run(true)).plan;
 await assert.rejects(runInventory({...f,pypiOnly:false,dryRun:false,expectedPlan}),/Saved plan/);
 assert.equal(f.writes.length,0);
});
test('prior preview digest required; changed last repo including newly compliant causes zero writes',async()=>{
 for(const digest of ['', 'f'.repeat(64)]) {
  const f=fleet(12);const p=(await f.run(true)).plan;f.remaining=60;
  await assert.rejects(f.run(false,p,digest),/SHA-256|digest/);assert.equal(f.writes.length,0);
 }
 const f=fleet(12);const prior=await f.run(true);const oldDigest=prior.previewDigest;
 // The last formerly absent environment became compliant between owner preview
 // and the apply dispatch's new preview. The same-run artifact must not approve it.
 f.states['package-14'].env=clone(env);f.states['package-14'].branches=[clone(main)];f.remaining=60;
 const sameRun=await f.run(true);f.remaining=60;
 await assert.rejects(f.run(false,sameRun.plan,oldDigest),/digest/);assert.equal(f.writes.length,0);
});
test('canonical receipt ignores transport metadata but binds policy and observed IDs',async()=>{
 const f=fleet(12);const p=(await f.run(true)).plan;const before=pypiPreviewDigest(p);
 p.repositories[0].pypi.before.updated_at='later';p.repositories[0].pypi.before.url='https://example.invalid';
 assert.equal(pypiPreviewDigest(p),before);p.repositories[0].pypi.before.id++;
 assert.notEqual(pypiPreviewDigest(p),before);
});
test('complete environment pagination reused; incomplete or denied discovery cannot create',async()=>{
 const f=fixture();const get=f.reader.get;
 f.reader.get=async p=>p.includes('/environments?')?{total_count:1,environments:[]}:get(p);
 await assert.rejects(f.plan(),/pagination/);assert.equal(f.writes.length,0);
 for(const status of [403,404,429,503]) {f.fail=status;f.reader.get=get;await assert.rejects(f.plan());assert.equal(f.writes.length,0);}
 const g=fixture(env,[main]);const original=g.reader.get;
 g.reader.get=async p=>p.includes('/environments?')?{total_count:101,environments:p.endsWith('page=1')?Array.from({length:100},(_,i)=>({id:i+2,name:`other-${i}`})):[clone(env)]}:original(p);
 assert.equal((await g.plan()).change,false);
 assert.ok(!g.reads.some(p=>p.endsWith('/environments/pypi')));
});

import { pypiReadbacks } from '../../tools/github/pypi-environment.mjs';
import { createGitHubClient } from '../../tools/github/apply-repo-policy.mjs';
const rechecks = () => ({...pypiReadbacks(),wait:async()=>{}});
test('targeted read bypasses stale discovery; official environment 200 and branch 201 bodies bind exact created identities',async()=>{
 const f=fixture();const plan=await f.plan();const reader=f.reader.get;
 const write=f.api.write;
 f.api=createGitHubClient({token:'fixture',allowWrites:true,fetchImpl:async(url,init)=>{
  const result=await write(init.method,new URL(url).pathname,JSON.parse(init.body));
  return new Response(JSON.stringify(result),{status:init.method==='PUT'?200:201});
 }});
 f.reader.get=async p=>f.writes.length && p.includes('/environments?')?{total_count:0,environments:[]}:reader(p);
 const checks=rechecks();await applyPypi(f.api,f.reader,inventory,'package',plan,policy,undefined,plan,checks);
 assert.deepEqual(f.writes.map(w=>w.method),['PUT','POST']);
 assert.deepEqual(checks.diagnostics.map(d=>d.outcome),['matched','matched']);
 assert.equal(checks.diagnostics[1].expected.branches[0].id,100);
});
test('entire absent before then expected permits GET-only recheck, never repeats create',async()=>{
 const f=fixture();const plan=await f.plan();const get=f.reader.get;let stale=true;
 f.reader.get=async p=>{
  if(f.writes.length===1 && p.endsWith('/environments/pypi') && stale){stale=false;throw Object.assign(Error('HTTP 404'),{status:404});}
  return get(p);
 };
 const checks=rechecks();await applyPypi(f.api,f.reader,inventory,'package',plan,policy,undefined,plan,checks);
 assert.equal(checks.diagnostics[0].outcome,'converged');assert.equal(checks.diagnostics[0].attempts[0].observed,null);
 assert.deepEqual(f.writes.map(w=>w.method),['PUT','POST']);
});
test('only complete pre-write persistence may converge; exhaustion and unexpected state never repeat writes',async()=>{
 for(const kind of ['stale','unexpected-tag','changed-reviewers','changed-selection','denied']) {
  const f=fixture(env);const plan=await f.plan();const get=f.reader.get;const checks=rechecks();
  f.reader.get=async p=>{
   if(f.writes.length){
    if(kind==='denied')throw Object.assign(Error('HTTP 403'),{status:403});
    if(p.includes('/deployment-branch-policies?'))return {total_count:kind==='unexpected-tag'?1:0,branch_policies:kind==='unexpected-tag'?[{id:100,name:'main',type:'tag'}]:[]};
    if(p.endsWith('/environments/pypi'))return kind==='changed-reviewers'?{...clone(env),protection_rules:[]}:kind==='changed-selection'?{...clone(env),deployment_branch_policy:null}:clone(env);
   }return get(p);
  };
  await assert.rejects(applyPypi(f.api,f.reader,inventory,'package',plan,policy,undefined,plan,checks),/readback mismatch/);
  assert.equal(f.writes.length,1);assert.equal(checks.diagnostics[0].attempts.length,kind==='stale'?3:1);
  assert.equal(checks.diagnostics[0].outcome,kind==='stale'?'exhausted':kind==='denied'?'read-error':'unexpected-state');
 }
});
test('four stale successful creations each receive a bounded recheck without replay',async()=>{
 const f=mainFleet(11);const waits=[];f.wait=async ms=>waits.push(ms);
 for(const state of Object.values(f.states)){
  const get=state.reader.get;let stale=true;
  state.reader.get=async p=>{
   if(state.writes.length===2 && p.includes('/deployment-branch-policies?') && stale){stale=false;return {total_count:0,branch_policies:[]};}
   return get(p);
  };
 }
 const result=await f.reconcile();
 assert.equal(result.failures,0);assert.equal(f.writes.length,8);assert.equal(f.reads,50);
 assert.deepEqual(waits,[65000,65000,65000,65000]);
 assert.equal(result.repositories.flatMap(r=>r.pypiReadbacks??[]).filter(d=>d.outcome==='converged').length,4);
});
test('all-enrolled repair exceeding the public budget refuses before writing',async()=>{
 const f=mainFleet(9);await assert.rejects(f.reconcile(),/insufficient/);assert.equal(f.writes.length,0);
});

test('generated branch_policy metadata may change while the complete prior grant state persists',async()=>{
 const initial={...clone(env),protection_rules:[...clone(env.protection_rules),{id:10,type:'branch_policy'}]};
 const f=fixture(initial);const plan=await f.plan();const get=f.reader.get;let policyReads=0;
 f.reader.get=async p=>{
  if(f.writes.length && p.endsWith('/environments/pypi'))return {...clone(initial),protection_rules:[...clone(env.protection_rules),{id:11,node_id:'generated',type:'branch_policy'}]};
  if(f.writes.length && p.includes('/deployment-branch-policies?') && policyReads++===0)return {total_count:0,branch_policies:[]};
  return get(p);
 };
 const checks=rechecks();await applyPypi(f.api,f.reader,inventory,'package',plan,policy,undefined,plan,checks);
 assert.equal(f.writes.length,1);assert.equal(f.writes[0].method,'POST');
 assert.equal(checks.diagnostics[0].outcome,'converged');assert.equal(checks.diagnostics[0].attempts.length,2);
 assert.equal(checks.remaining,1);
 assert.deepEqual(checks.diagnostics[0].attempts[0].observed.branches,[]);
 assert.notDeepEqual(checks.diagnostics[0].attempts[0].observed.protections,plan.before.protections);
});

test('generated metadata never hides protection, identity, selection or grant changes',async()=>{
 for(const kind of ['reviewer','reviewer-role','wait-timer','bypass','selection','identity','grant']) {
  const f=fixture(env);const plan=await f.plan();const get=f.reader.get;
  f.reader.get=async p=>{
   if(f.writes.length && p.endsWith('/environments/pypi')){
    const observed=clone(env);observed.protection_rules.push({id:11,type:'branch_policy'});
    if(kind==='reviewer')observed.protection_rules[1].reviewers[0].reviewer.id=8;
    if(kind==='reviewer-role')observed.protection_rules[1].reviewers[0].type='User';
    if(kind==='wait-timer')observed.protection_rules[0].wait_timer=0;
    if(kind==='bypass')observed.can_admins_bypass=true;
    if(kind==='selection')observed.deployment_branch_policy=null;
    if(kind==='identity')observed.id=2;
    return observed;
   }
   if(f.writes.length && p.includes('/deployment-branch-policies?'))return {total_count:kind==='grant'?1:0,branch_policies:kind==='grant'?[{id:100,name:'*',type:'branch'}]:[]};
   return get(p);
  };
  const checks=rechecks();await assert.rejects(applyPypi(f.api,f.reader,inventory,'package',plan,policy,undefined,plan,checks),/readback mismatch/);
  assert.equal(f.writes.length,1,kind);assert.equal(checks.remaining,2,kind);
  assert.equal(checks.diagnostics[0].attempts.length,1,kind);assert.equal(checks.diagnostics[0].outcome,'unexpected-state',kind);
 }
});

test('public reads request ordinary cache revalidation and expose only bounded diagnostic headers',async()=>{
 const seen=[];const reader=publicEnvironmentReader(async(url,init)=>{
  seen.push({url,init});return new Response(JSON.stringify({total_count:0,branch_policies:[]}),{status:200,headers:{age:'3','x-github-request-id':'trace',authorization:'never-record',etag:'x'.repeat(300)}});
 });
 const observations=[];
 await reader.get('/repos/Living-Proof-Labs/package/environments/pypi/deployment-branch-policies?per_page=100&page=1',{observations});
 assert.equal(seen[0].init.headers['Cache-Control'],'no-cache');
 assert.equal(seen[0].init.headers.Authorization,undefined);
 assert.equal(observations[0].headers.age,'3');
 assert.equal(observations[0].headers.etag.length,256);
 assert.equal(observations[0].headers.authorization,undefined);
 assert.equal(seen.length,1);
});

test('Booster-style POST with prior empty state beyond three seconds converges within the same GET budget',async()=>{
 const f=fixture(),plan=await f.plan(),get=f.reader.get;
 const write=f.api.write;
 f.api.write=async(...args)=>{const result=await write(...args);if(args[0]==='POST'){f.branches[0].id=69295164;return clone(f.branches[0]);}return result;};
 let elapsed=0;const waits=[];
 f.reader.get=async p=>{
  if(f.writes.length===2 && p.includes('/deployment-branch-policies?') && elapsed<70000)return {total_count:0,branch_policies:[]};
  return get(p);
 };
 const checks={...pypiReadbacks(),wait:async ms=>{waits.push(ms);elapsed+=ms;}};
 await applyPypi(f.api,f.reader,inventory,'package',plan,policy,undefined,plan,checks);
 assert.deepEqual(waits,[65000,5000]);assert.equal(checks.remaining,0);
 assert.deepEqual(f.writes.map(w=>w.method),['PUT','POST']);
 assert.equal(checks.diagnostics[1].expected.branches[0].id,69295164);
 assert.equal(checks.diagnostics[1].outcome,'converged');
 assert.equal(checks.diagnostics[1].attempts.length,3);
 assert.deepEqual(checks.diagnostics[1].attempts.slice(0,2).map(a=>a.observed.branches),[[],[]]);
});

const mainContext = {repository:'Living-Proof-Labs/.github',ref:'refs/heads/main',sha:'a'.repeat(40),protected:'true',event:'workflow_dispatch',selection:{mode:'manual-repair'},workflow:'Living-Proof-Labs/.github/.github/workflows/reconcile-pypi.yml@refs/heads/main'};
function mainFleet(existing) {
 const f=fleet(existing),get=f.api.get;f.branchReads=0;
 f.api.get=async p=>{
  if(p==='/repos/Living-Proof-Labs/.github/branches/main'){
   f.branchReads++;return {protected:true,commit:{sha:f.moved && f.branchReads>1?'b'.repeat(40):f.revision}};
  }const r=await get(p);return {...r,id:1000+f.inventory.repositories.indexOf(p.split('/')[3])};
 };
 f.readSource=()=>({policy:f.policy,inventory:f.inventory,activation:null});
 f.reconcile=()=>runInventory({...f,dryRun:false,reconcileMain:true,sourceContext:mainContext});
 return f;
}
for(const existing of [11,12,15])test(`trusted main ${existing}/15: one live discovery, changed-only readbacks, no receipt`,async()=>{
 const f=mainFleet(existing);const result=await f.reconcile();
 assert.equal(result.failures,0);assert.equal(f.reads,75-3*existing);
 assert.equal(f.writes.length,2*(15-existing));assert.equal(f.branchReads,2+2*(15-existing));
 assert.ok(result.repositories.every(r=>r.status==='verified' && r.after.pypi.change===false));
 assert.ok(f.requested[1]<=60-(15+existing));
 f.reads=0;f.writes.length=0;f.remaining=60;
 await f.reconcile();assert.equal(f.reads,30);assert.equal(f.writes.length,0);
});
test('trusted main refuses changed protection/source, unexpected last grant and insufficient budget before any mutation',async()=>{
 for(const kind of ['moved','drift','quota','partial']){
  const f=mainFleet(12);
  if(kind==='moved')f.moved=true;
  if(kind==='quota')f.remaining=40;
  if(kind==='drift'){f.states['package-14'].env=clone(env);f.states['package-14'].branches=[{id:99,name:'*',type:'tag'}];}
  if(kind==='partial')f.states['package-14'].reader.get=async()=>({total_count:2,environments:[]});
  await assert.rejects(f.reconcile());assert.equal(f.writes.length,0,kind);
 }
});
test('main reconciliation cannot be used for PR, non-main, unrelated scope or unbound source',async()=>{
 for(const delta of [{event:'pull_request'},{ref:'refs/heads/topic'},{sha:'b'.repeat(40)},{protected:'false'},{workflow:'other'}]){
  const f=mainFleet(15);
  await assert.rejects(runInventory({...f,dryRun:false,reconcileMain:true,sourceContext:{...mainContext,...delta}}),/protected main|source event|push baseline/);
  assert.equal(f.writes.length,0);assert.equal(f.reads,0);
 }
 const f=mainFleet(15);await assert.rejects(runInventory({...f,pypiOnly:false,dryRun:false,reconcileMain:true,sourceContext:mainContext}),/explicit pypi/);
 assert.equal(f.writes.length,0);
});
test('required PR preview accepts safe planned changes but refuses unknown or destructive drift',async()=>{
 const text='Living-Proof-Labs/package\n0 difference(s) found; 0 error(s).';
 const f=fixture();assert.match(await annotatePypi(text,policy,inventory,f.reader,true),/environment.pypi: drift/);assert.equal(f.writes.length,0);
 f.fail=403;await assert.rejects(annotatePypi(text,policy,inventory,f.reader,true),/Required PyPI preview incomplete/);
 const g=fixture(env,[{id:8,name:'*',type:'branch'}]);await assert.rejects(annotatePypi(text,policy,inventory,g.reader,true),/Required PyPI preview incomplete/);assert.equal(g.writes.length,0);
});
test('main partial failure retains final receipts and stops subsequent writes without replay',async()=>{
 const f=mainFleet(12);f.wait=async()=>{};
 const state=f.states['package-13'],get=state.reader.get;
 state.reader.get=async p=>{if(state.writes.length && p.endsWith('/environments/pypi'))throw Error('unavailable');return get(p);};
 const report=await f.reconcile();
 assert.ok(report.failures>0);
 assert.equal(report.repositories[12].status,'verified');
 assert.equal(report.repositories[12].after.pypi.change,false);
 assert.equal(report.repositories[13].status,'unresolved');
 assert.equal(report.repositories[14].status,'unresolved');
 assert.equal(f.states['package-13'].writes.length,1);
 assert.equal(f.states['package-14'].writes.length,0);
});
test('activation binds exact committed entries and authenticated IDs; missing or subset selection cannot broaden',async()=>{
 for(const kind of ['valid','wrong-id','missing','empty','subset','wrong-mode']){
  const f=mainFleet(9),entries=f.inventory.repositories.slice(9).map((name,i)=>({name,id:1009+i}));
  const marker={version:1,operations:['create-restrictive','add-main-to-restrictive-empty'],repositories:entries};
  f.readSource=sha=>({policy:f.policy,inventory:f.inventory,activation:sha===f.revision?marker:null});
  let selection={mode:'activation',entries};
  if(kind==='missing')selection=undefined;
  if(kind==='empty')selection={mode:'activation',entries:[]};
  if(kind==='subset')selection={mode:'activation',entries:entries.slice(1)};
  if(kind==='wrong-mode')selection={mode:'policy-diff'};
  if(kind==='wrong-id'){const get=f.api.get;f.api.get=async p=>{const r=await get(p);return p.endsWith('/package-14')?{...r,id:42}:r;};}
  const run=()=>runInventory({...f,dryRun:false,reconcileMain:true,sourceContext:{...mainContext,event:'push',workflow:'Living-Proof-Labs/.github/.github/workflows/verify.yml@refs/heads/main',before:'b'.repeat(40),selection}});
  if(kind==='valid'){const r=await run();assert.equal(r.failures,0);assert.equal(f.reads,30);assert.equal(f.writes.length,12);assert.ok(f.writes.every(w=>entries.some(e=>w.resource.includes('/'+e.name+'/'))));}
  else {await assert.rejects(run());assert.equal(f.writes.length,0,kind);}
 }
});
test('main advancing during stabilization stops the next mutation without another discovery',async()=>{
 const f=mainFleet(12);const get=f.states['package-12'].reader.get;let stale=true;
 f.states['package-12'].reader.get=async p=>{if(f.states['package-12'].writes.length===1&&p.endsWith('/environments/pypi')&&stale){stale=false;throw Object.assign(Error('absent'),{status:404});}return get(p);};
 f.wait=async()=>{f.moved=true;};
 const r=await f.reconcile();assert.ok(r.failures>0);assert.equal(f.writes.length,1);assert.equal(f.writes[0].method,'PUT');
});
test('same-commit activation receipt replaces parallel public reads; invalid receipts cannot skip audit',async()=>{
 const f=mainFleet(9),entries=f.inventory.repositories.slice(9).map((name,i)=>({name,id:1009+i}));
 const marker={version:1,operations:['create-restrictive','add-main-to-restrictive-empty'],repositories:entries};
 f.readSource=sha=>({policy:f.policy,inventory:f.inventory,activation:sha===f.revision?marker:null});
 const context={...mainContext,event:'push',workflow:'Living-Proof-Labs/.github/.github/workflows/verify.yml@refs/heads/main',before:'b'.repeat(40),selection:{mode:'activation',entries}};
 const receipt=await runInventory({...f,dryRun:false,reconcileMain:true,sourceContext:context});
 const reader={requireBudget(){throw Error('duplicate public read');},get(){throw Error('duplicate public read');}};
 const text=f.inventory.repositories.map(n=>'Living-Proof-Labs/'+n).join('\n')+'\n0 difference(s) found; 0 error(s).';
 const out=await annotatePypi(text,f.policy,f.inventory,reader,false,{receipt,context,readSource:f.readSource});
 assert.equal(out.match(/environment.pypi: matches/g).length,6);
 assert.equal(out.match(/environment.pypi: deferred/g).length,9);
 for(const kind of ['revision','scope','failure','id']){
  const bad=clone(receipt);
  if(kind==='revision')bad.plan.revision='c'.repeat(40);
  if(kind==='scope')bad.selection.entries=[];
  if(kind==='failure')bad.failures=1;
  if(kind==='id')bad.plan.repositories[9].identity.id=42;
  await assert.rejects(annotatePypi(text,f.policy,f.inventory,reader,false,{receipt:bad,context,readSource:f.readSource}));
 }
});
test('bounded activation PR preview reads only declared activation entries, no second all-15 scan',async()=>{
 const f=fixture(),inv={owner:'Living-Proof-Labs',repositories:['package','other']},p={pypi_environments:['package','other']};
 let budget;f.reader.requireBudget=async n=>{budget=n;};
 const out=await annotatePypi('Living-Proof-Labs/package\nLiving-Proof-Labs/other\n0 difference(s) found; 0 error(s).',p,inv,f.reader,true,undefined,['package']);
 assert.equal(budget,3);assert.match(out,/environment.pypi: deferred/);assert.ok(f.reads.every(p=>!p.includes('/other')));assert.equal(f.writes.length,0);
});

const auditText = 'Living-Proof-Labs/package\n0 difference(s) found; 0 error(s).';
const jsonResponse = value => ({ ok: true, status: 200, json: async () => value });
test('reads send the auth header when a token is present', async () => {
  for (const env of [{ GH_TOKEN: 'job-token' }, { GITHUB_TOKEN: 'job-token' }]) {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url: String(url), authorization: init.headers.Authorization, method: init.method });
      const target = String(url);
      if (target.endsWith('/rate_limit')) return jsonResponse({ resources: { core: { remaining: 4800, limit: 5000, reset: 2000000000 } } });
      if (target.endsWith('/package')) return jsonResponse({ full_name: 'Living-Proof-Labs/package', visibility: 'public', archived: false, disabled: false, default_branch: 'main' });
      if (target.includes('/environments?')) return jsonResponse({ total_count: 0, environments: [] });
      throw new Error(target);
    };
    const out = await runPypiAudit(auditText, policy, inventory, { env, fetchImpl, requireComplete: true });
    assert.ok(calls.length >= 3);
    assert.ok(calls.every(call => call.method === 'GET' && call.authorization === 'Bearer job-token'));
    assert.match(out, /environment\.pypi: drift/);
  }
});
test('requireBudget reads the authenticated rate_limit', async () => {
  const calls = [];
  const reader = publicEnvironmentReader(async (url, init) => {
    calls.push({ url: String(url), authorization: init.headers.Authorization });
    return jsonResponse({ resources: { core: { remaining: 4800, limit: 5000, reset: 2000000000 } } });
  }, 'job-token');
  assert.deepEqual(await reader.requireBudget(57), { required: 57, remaining: 4800, reset: 2000000000 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.github.com/rate_limit');
  assert.equal(calls[0].authorization, 'Bearer job-token');
  const short = publicEnvironmentReader(async () => jsonResponse({ resources: { core: { remaining: 51, limit: 5000, reset: 2000000000 } } }), 'job-token');
  await assert.rejects(short.requireBudget(57), /Authenticated rate budget insufficient/);
});
test('with no token, a report that does not require a complete preview is deferred, not a failure', async () => {
  const calls = [];
  const fetchImpl = async (url) => { calls.push(String(url)); return jsonResponse({ resources: { core: { remaining: 51, limit: 60, reset: 2000000000 } } }); };
  const out = await runPypiAudit(auditText, policy, inventory, { env: {}, fetchImpl, requireComplete: false });
  assert.deepEqual(calls, []);
  assert.match(out, /environment\.pypi: deferred/);
  assert.match(out, /no token was available/);
  assert.doesNotMatch(out, /environment\.pypi: (unknown|drift)/);
  assert.equal(decide(out, true).status, 0);
});
test('a required preview with no token throws instead of deferring', async () => {
  const calls = [];
  const fetchImpl = async (url) => { calls.push(String(url)); return jsonResponse({ resources: { core: { remaining: 5000, limit: 5000, reset: 2000000000 } } }); };
  await assert.rejects(runPypiAudit(auditText, policy, inventory, { env: {}, fetchImpl, requireComplete: true }), /required PyPI preview refused because no token was available/);
  assert.deepEqual(calls, []);
});
test('authenticated environment reads name a denied GET as authenticated', async () => {
  await assert.rejects(publicEnvironmentReader(async () => ({ ok: false, status: 403 }), 'job-token').get('/repos/Living-Proof-Labs/package'), /Authenticated environment GET \/repos\/Living-Proof-Labs\/package: HTTP 403/);
  await assert.rejects(publicEnvironmentReader(async () => ({ ok: false, status: 403 })).get('/repos/Living-Proof-Labs/package'), /Public environment GET \/repos\/Living-Proof-Labs\/package: HTTP 403/);
});
test('anonymous reads do not send an ambient job token', async () => {
  const previous = process.env.GH_TOKEN;
  process.env.GH_TOKEN = 'ambient-must-not-be-sent';
  try {
    let seen;
    const reader = publicEnvironmentReader(async (_url, init) => { seen = init; return jsonResponse({ resources: { core: { remaining: 59, limit: 60, reset: 2000000000 } } }); });
    await reader.requireBudget(1);
    assert.equal(seen.headers.Authorization, undefined);
    await reader.get('/repos/Living-Proof-Labs/package/environments?per_page=100&page=1');
    assert.equal(seen.headers.Authorization, undefined);
  } finally {
    if (previous === undefined) delete process.env.GH_TOKEN; else process.env.GH_TOKEN = previous;
  }
});

test('one mutation cannot consume another operation allowance when prior state persists',async()=>{
 const f=fixture(),plan=await f.plan(),get=f.reader.get;
 f.reader.get=async p=>{if(f.writes.length && p.endsWith('/environments/pypi'))throw Object.assign(Error('absent'),{status:404});return get(p);};
 const checks=pypiReadbacks([plan]);const waits=[];checks.wait=async ms=>waits.push(ms);
 await assert.rejects(applyPypi(f.api,f.reader,inventory,'package',plan,policy,undefined,plan,checks),/readback mismatch/);
 assert.deepEqual(waits,[65000]);assert.equal(f.writes.length,1);assert.equal(checks.remaining,1);
});
test('changed-operation budgets bound six absent and three compliant plus three absent scopes',()=>{
 const absent={before:null,change:true},correct={before:{},change:false};
 assert.equal(pypiReadBudget(Array(6).fill(absent))+2,56);
 assert.equal(pypiReadBudget([...Array(3).fill(correct),...Array(3).fill(absent)])+2,35);
 assert.equal(pypiReadbacks(Array(15).fill(correct)).remaining,0);
});
