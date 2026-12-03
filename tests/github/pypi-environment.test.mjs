// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { pypiPlan, applyPypi, publicEnvironmentReader, validatePypi } from '../../tools/github/pypi-environment.mjs';
import { annotatePypi } from '../../tools/github/audit-pypi.mjs';
import { decide } from '../../tools/github/audit-status.mjs';
const inventory = {owner:'Living-Proof-Labs',repositories:['package']};
const policy = {pypi_environments:['package']};
const selected = {protected_branches:false,custom_branch_policies:true};
const clone = x => structuredClone(x);
function fixture(env = null, branches = []) {
 const f = {env:clone(env),branches:clone(branches),writes:[],reads:[]};
 f.reader = {async get(p) {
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
  } else if (method==='POST') f.branches.push({id:100,...body});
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
test('remove wildcard branches and main tag before adding branch main',async()=>{
 const f=fixture(env,[{id:2,name:'*',type:'branch'},{id:3,name:'main',type:'tag'}]);
 await f.apply(await f.plan());assert.deepEqual(f.writes.map(w=>w.method),['DELETE','DELETE','POST']);assert.deepEqual(f.env,env);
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
test('pagination follows every page and rejects duplicate policy IDs',async()=>{
 const f=fixture(env,[main]);const get=f.reader.get;
 f.reader.get=async p=>{
  if(p.includes('/environments?')) return {total_count:101,environments:p.endsWith('page=1')?Array.from({length:100},(_,i)=>({id:i+2,name:`other-${i}`})):[clone(env)]};
  return get(p);
 };
 assert.equal((await f.plan()).change,false);
 f.branches.push({...main,name:'*'});await assert.rejects(f.plan(),/duplicate/);
});
test('changed protections during write fail readback before main is added',async()=>{
 const f=fixture(env,[{id:2,name:'*',type:'tag'}]);const write=f.api.write;
 f.api.write=async(...args)=>{await write(...args);f.env.protection_rules=[];};
 await assert.rejects(f.apply(await f.plan()),/readback/);assert.equal(f.writes.length,1);
});
