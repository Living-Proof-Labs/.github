// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, statSync, symlinkSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { plan, prepare, validateConfig, planExitCode } from '../../tools/github/bootstrap-apps.mjs';
import { loadManifestDirectory } from '../../tools/github/manifest-directory.mjs';
import { githubRead } from '../../tools/github/audit-app-access.mjs';
const enrolled = loadManifestDirectory();
const manifest = enrolled.manifests.cody;
function fixture() {
  return { config: {schema_version:1, owner:'Living-Proof-Labs', apps:[{...structuredClone(enrolled.config.apps.find(app=>app.agent==='cody')), identity:null}]}, manifests: {cody:structuredClone(manifest)} };
}
const registration = (overrides={}) => ({id:42, slug:'cody-agent-living-proof-labs', name:manifest.name, owner:{login:'Living-Proof-Labs', type:'Organization'}, permissions:manifest.default_permissions, events:[], ...overrides});
const installation = (overrides={}) => ({id:12, app_id:42, app_slug:'cody-agent-living-proof-labs', target_type:'Organization', account:{login:'Living-Proof-Labs'}, suspended_at:null, permissions:manifest.default_permissions, ...overrides});
function reader({registrations={}, installations=[], failList=false}={}) {
  return async endpoint => {
    if (endpoint.startsWith('/user/')) return {state:'active',role:'admin',organization:{login:'Living-Proof-Labs'},user:{login:'owner'}};
    if (endpoint.startsWith('/orgs/')) {
      if (failList) throw new Error('secret-body');
      return {total_count: installations.length, installations};
    }
    if (registrations[endpoint.slice(6)]) return registrations[endpoint.slice(6)];
    throw Object.assign(new Error('secret-body'), {httpStatus:404});
  };
}
const run = (f, read) => plan(f.config, f.manifests, read);

test('repeated verified identity runs are identical and only read', async()=>{
  const f=fixture(); f.config.apps[0].identity={app_id:42,app_slug:'cody-agent-living-proof-labs'};
  const read=reader({registrations:{'cody-agent-living-proof-labs':registration()},installations:[installation()]});
  const first=await run(f,read); assert.deepEqual(await run(f,read),first);
  assert.equal(first.results[0].status,'verified'); assert.equal(first.results[0].installation,'permissions-verified');
});
test('discovery adopts an existing registration and a persisted identity becomes a no-op', async()=>{
  const f=fixture(), read=reader({registrations:{'cody-agent-living-proof-labs':registration()}});
  const first=(await run(f,read)).results[0]; assert.equal(first.status,'adopt');
  f.config.apps[0].identity=first.identity; assert.equal((await run(f,read)).results[0].status,'verified');
});
test('installation discovery finds a non-default slug, but never equates installation ownership to registration ownership', async()=>{
  const f=fixture();
  let result=await run(f,reader({registrations:{renamed:registration({slug:'renamed'})},installations:[installation({app_slug:'renamed'})]}));
  assert.equal(result.results[0].identity.app_slug,'renamed');
  result=await run(f,reader({registrations:{renamed:registration({slug:'renamed',owner:{login:'Other',type:'Organization'}})},installations:[installation({app_slug:'renamed'})]}));
  assert.equal(result.results[0].identity,undefined);
});
for(const status of [401,403,404,429,500]) test(`HTTP ${status} never proves absence or prints the API error body`,async()=>{
  const report=await run(fixture(),async()=>{throw Object.assign(new Error('SECRET_SENTINEL'),{httpStatus:status,visibilityLimited:status===403});});
  assert.equal(report.results[0].status,'unverified'); assert.equal(report.discovery,'unverified'); assert.doesNotMatch(JSON.stringify(report),/SECRET_SENTINEL/);
});
test('empty, inaccessible, malformed and incomplete installation lists do not authorize creation',async()=>{
  for(const read of [reader(),reader({failList:true}),async()=>({total_count:2,installations:[installation()]}),async()=>({})]) {
    const report=await run(fixture(),read); assert.ok(['unverified','ambiguous'].includes(report.results[0].status));
  }
});
test('identity mismatch, wrong owner and missing registration never fall back to creating',async()=>{
  for(const found of [registration({id:7}),registration({slug:'other'}),registration({owner:{login:'Other',type:'Organization'}}),registration({owner:{login:'Living-Proof-Labs',type:'User'}}),null]) {
    const f=fixture(); f.config.apps[0].identity={app_id:42,app_slug:'cody-agent-living-proof-labs'};
    assert.equal((await run(f,reader({registrations:{'cody-agent-living-proof-labs':found}}))).results[0].status,found ? 'conflict' : 'unverified');
  }
});
test('multiple matching Apps or occupied candidate slug require owner resolution',async()=>{
  const f=fixture();
  assert.equal((await run(f,reader({registrations:{'cody-agent-living-proof-labs':registration(),renamed:registration({id:43,slug:'renamed'})},installations:[installation({id:13,app_id:43,app_slug:'renamed'})]}))).results[0].status,'ambiguous');
  assert.equal((await run(f,reader({registrations:{'cody-agent-living-proof-labs':registration({name:'Someone else'})}}))).results[0].status,'ambiguous');
});
test('permission and event drift preserve identity; installation acceptance remains separate',async()=>{
  const f=fixture();f.config.apps[0].identity={app_id:42,app_slug:'cody-agent-living-proof-labs'};
  for(const overrides of [{permissions:{metadata:'read'}},{events:['push']},{permissions:{...manifest.default_permissions,administration:'write'}}]) assert.equal((await run(f,reader({registrations:{'cody-agent-living-proof-labs':registration(overrides)}}))).results[0].status,'drift');
  assert.equal((await run(f,reader({registrations:{'cody-agent-living-proof-labs':registration()},installations:[installation({permissions:{metadata:'read'}})]}))).results[0].installation,'review-required');
  assert.equal((await run(f,reader({registrations:{'cody-agent-living-proof-labs':registration()},failList:true}))).results[0].installation,'unverified');
});
test('scope validation rejects permission expansion, events, webhook, public and callback changes',()=>{
  for(const mutate of [m=>m.default_permissions.administration='write',m=>m.default_permissions.contents='read',m=>m.default_events=['push'],m=>m.hook_attributes={url:'https://attacker.invalid'},m=>m.public=true,m=>m.redirect_url='https://attacker.invalid']) {
    const f=fixture();mutate(f.manifests.cody);assert.throws(()=>validateConfig(f.config,f.manifests));
  }
  assert.deepEqual(enrolled.manifests.art.default_permissions,{actions: 'write', checks:'read',contents:'write',discussions:'write',issues:'write',metadata:'read',pull_requests:'write',statuses:'read',workflows:'write',organization_projects:'write'});
});
test('fixed-origin GET transport rejects redirects and never uses mutating requests',async()=>{
  await githubRead('/apps/example','SENTINEL',async(url,options)=>{assert.equal(url,'https://api.github.com/apps/example');assert.equal(options.method,'GET');assert.equal(options.redirect,'error');return {ok:true,json:async()=>({})};});
  for(const endpoint of ['//evil.invalid','https://evil.invalid','/\\evil.invalid']) await assert.rejects(githubRead(endpoint,'SENTINEL',()=>{throw new Error('must not fetch');}));
});
function local(t) { const base=mkdtempSync(path.join(os.tmpdir(),'bootstrap-test-')); t.after(()=>rmSync(base,{recursive:true,force:true}));return base; }
test('only fresh interactive owner confirmation creates a private local form; repeats cannot overwrite it',async t=>{
  const base=local(t), f=fixture(), directory=path.join(base,'registration');
  const options={...f,agent:'cody',directory,read:reader(),interactive:true,confirm:async question=>question.trim().split('\n').at(-1)};
  await prepare(options);
  assert.equal(statSync(directory).mode&0o777,0o700);
  for(const name of ['registration.html','state','owner-confirmation.json']) assert.equal(statSync(path.join(directory,name)).mode&0o777,0o600);
  const html=readFileSync(path.join(directory,'registration.html'),'utf8');
  assert.match(html,/organizations\/Living-Proof-Labs\/settings\/apps\/new/);assert.match(html,/Cody Agent - Living Proof Labs/);assert.doesNotMatch(html,/SECRET_SENTINEL/);
  await assert.rejects(prepare(options));assert.equal(readFileSync(path.join(directory,'registration.html'),'utf8'),html);
});
test('noninteractive, nonowner, rejected confirmation, bound identity and discovered Apps cannot prepare',async t=>{
  const base=local(t), f=fixture();
  const options={...f,agent:'cody',directory:path.join(base,'registration'),read:reader(),interactive:true,confirm:async()=>''};
  await assert.rejects(prepare(options));
  await assert.rejects(prepare({...options,interactive:false}));
  await assert.rejects(prepare({...options,read:async()=>({state:'active',role:'member'})}));
  await assert.rejects(prepare({...options,read:reader({registrations:{'cody-agent-living-proof-labs':registration()}})}));
  f.config.apps[0].identity={app_id:42,app_slug:'cody-agent-living-proof-labs'};await assert.rejects(prepare(options));
  assert.deepEqual(readdirSync(base),[]);
});
test('local preparation rejects destinations inside checkout, including symlink aliases',async t=>{
  const base=local(t),root=path.join(base,'checkout');mkdirSync(root);symlinkSync(root,path.join(base,'alias'));
  const f=fixture();for(const directory of [path.join(root,'secret'),path.join(base,'alias','secret')]) await assert.rejects(prepare({...f,agent:'cody',directory,root,interactive:true,read:reader(),confirm:async()=>''}));
});
test('adding a manifest alone enrolls it, while conflicting stored identities fail closed',t=>{
  const root=local(t);mkdirSync(path.join(root,'config/github/apps'),{recursive:true});
  const save=(file,value)=>writeFileSync(path.join(root,file),JSON.stringify(value));
  save('config/github/agents.json',{owner:'Living-Proof-Labs',agents:[]});save('config/github/app-access.json',{owner:'Living-Proof-Labs',apps:[]});
  save('config/github/apps/new-role.manifest.json',{...manifest,name:'New role',default_permissions:{metadata:'read'}});
  assert.deepEqual(loadManifestDirectory(root).config.apps.map(x=>x.agent),['new-role']);
  save('config/github/agents.json',{owner:'Living-Proof-Labs',agents:[{manifest:'config/github/apps/new-role.manifest.json',github_identity:{app_id:'42',app_slug:'one'}}]});
  save('config/github/app-access.json',{owner:'Living-Proof-Labs',apps:[{manifest:'config/github/apps/new-role.manifest.json',app_id:43,app_slug:'two'}]});
  assert.throws(()=>loadManifestDirectory(root));
});
test('audit automatically covers every manifest and explicitly reports missing installation policy',async()=>{
  const {auditManifestDirectory}=await import('../../tools/github/audit-app-access.mjs');
  const policy=JSON.parse(readFileSync('config/github/app-access.json','utf8'));
  const report=await auditManifestDirectory(policy,{read:reader(),revision:'fixture',configDigest:'fixture',now:()=> '2026-11-13T00:00:00Z'});
  assert.deepEqual(report.registrations.results.map(app=>app.agent),enrolled.config.apps.map(app=>app.agent));
  assert.deepEqual(report.missing_installation_policy, []);
  for (const agent of ['art', 'cody', 'rivet', 'vera']) assert.equal(report.missing_installation_policy.includes(agent), false);
  assert.equal(report.status,'incomplete-or-drift');
  const withoutArt = {...policy, apps: policy.apps.filter(app => app.agent !== 'art')};
  const missing = await auditManifestDirectory(withoutArt,{read:reader(),revision:'fixture',configDigest:'fixture',now:()=> '2026-11-13T00:00:00Z'});
  assert.deepEqual(missing.missing_installation_policy, ['art']);
});

test('settings reference manifests are validated examples, never bootstrap targets', async t => {
  assert.equal(enrolled.config.apps.some(app => app.agent.startsWith('repository-settings-')), false);
  const base = local(t);
  await assert.rejects(prepare({ ...enrolled, agent: 'repository-settings-apply', directory: path.join(base, 'registration'), interactive: true, read: reader(), confirm: async () => { throw new Error('must not ask'); } }));
  assert.deepEqual(readdirSync(base), []);
});

test('the workflow report task keeps failing-plan artifacts pure JSON under GitHub Actions', t => {
  const root = path.resolve(import.meta.dirname, '../..');
  const temporary = local(t);
  for (const directory of ['tools', 'config']) cpSync(path.join(root, directory), path.join(temporary, directory), { recursive: true });
  cpSync(path.join(root, 'Taskfile.yml'), path.join(temporary, 'Taskfile.yml'));
  // Exercise the real pinned Task binary and the real planner without network
  // or credentials. The local Node wrapper avoids copying an entire runtime.
  const toolsDir = path.join(root, '.tools');
  const task = (existsSync(toolsDir)
    ? readdirSync(toolsDir).map(name => path.join(toolsDir, name, 'task')).find(existsSync)
    : undefined)
    ?? (process.env.PATH ?? '').split(path.delimiter).map(dir => path.join(dir, 'task')).find(existsSync);
  assert.ok(task, 'Install Task or run inside the devcontainer before testing the workflow entry point.');
  const bin = path.join(temporary, '.tools', 'fixture', 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, 'node'), `#!/bin/sh\nexec '${process.execPath}' "$@"\n`, { mode: 0o700 });
  const mock = path.join(temporary, 'deny-network.mjs');
  writeFileSync(mock, "globalThis.fetch = async () => new Response(JSON.stringify({message:'Resource not accessible by integration'}),{status:403});\n");
  const workflow = readFileSync(path.join(root, '.github/workflows/bootstrap-agent-apps.yml'), 'utf8');
  assert.match(workflow, /run: task github:apps:bootstrap:report/);
  assert.doesNotMatch(workflow, /task github:apps:bootstrap[^\n]*>/);
  const result = spawnSync(task, ['github:apps:bootstrap:report'], {
    cwd: temporary,
    env: { PATH: process.env.PATH, CI: 'true', GITHUB_ACTIONS: 'true', NODE_OPTIONS: `--import=${mock}` },
    encoding: 'utf8'
  });
  assert.equal(result.error, undefined);
  assert.notEqual(result.status, 0, 'Unavailable evidence must still fail the task.');
  const artifact = readFileSync(path.join(temporary, 'artifacts/app-bootstrap-plan.json'), 'utf8');
  const report = JSON.parse(artifact);
  assert.equal(report.mode, 'read-only');
  assert.equal(report.discovery, 'unverified');
  assert.ok(report.results.length > 0);
  assert.ok(report.results.every(app => app.status === 'unverified'));
  assert.doesNotMatch(artifact, /::error|task: Failed/);
  assert.match(result.stdout + result.stderr, /Failed to run task/);
  for(const [mockSource, expected] of [
    ["globalThis.fetch = async () => new Response(JSON.stringify({message:'Resource not accessible by integration'}),{status:403});",0],
    ["globalThis.fetch = async () => ({ok:false,status:404});",0],
    ["globalThis.fetch = async () => ({ok:false,status:401});",1],
    ["globalThis.fetch = async () => ({ok:false,status:500});",1],
    ["globalThis.fetch = async () => ({ok:true,json:async()=>({})});",1],
    ["globalThis.fetch = async () => {throw Error('SECRET');};",1]
  ]) {
    writeFileSync(mock,mockSource);
    const informational=spawnSync(task,['github:apps:bootstrap:report','--','--allow-incomplete-visibility'],{cwd:temporary,env:{PATH:process.env.PATH,CI:'true',GITHUB_ACTIONS:'true',NODE_OPTIONS:`--import=${mock}`},encoding:'utf8'});
    assert.equal(informational.status===0,expected===0);
    const artifact=readFileSync(path.join(temporary,'artifacts/app-bootstrap-plan.json'),'utf8');
    const report=JSON.parse(artifact);
    assert.equal(report.outcome,expected===0?'incomplete-visibility':'failure');
    assert.doesNotMatch(artifact,/SECRET|::error|task: Failed/);
  }
  // Configuration errors must still fail; no valid evidence artifact is fabricated.
  writeFileSync(path.join(temporary,'config/github/agents.json'),'invalid json');
  const invalid=spawnSync(task,['github:apps:bootstrap:report','--','--allow-incomplete-visibility'],{cwd:temporary,env:{PATH:process.env.PATH,NODE_OPTIONS:`--import=${mock}`},encoding:'utf8'});
  assert.notEqual(invalid.status,0);

});

for (const status of [403, 404]) test(`only HTTP ${status} visibility can be informational; strict plan still fails`, async () => {
  const f=fixture(); f.config.apps[0].identity={app_id:42,app_slug:'cody-agent-living-proof-labs'};
  const report=await run(f,async()=>{throw Object.assign(new Error('SECRET'),{httpStatus:status,visibilityLimited:status===403});});
  assert.equal(report.outcome,'incomplete-visibility');
  assert.equal(report.results[0].reason_code,'incomplete-visibility');
  assert.equal(planExitCode(report),1); assert.equal(planExitCode(report,true),0);
  assert.doesNotMatch(JSON.stringify(report),/SECRET|absent/);
});
for (const error of [new Error('SECRET'), Object.assign(new Error('SECRET'),{httpStatus:401}), Object.assign(new Error('SECRET'),{httpStatus:429}), Object.assign(new Error('SECRET'),{httpStatus:500}), Object.assign(new Error('SECRET'),{httpStatus:403,rateLimited:true})]) test(`execution error ${error.httpStatus ?? 'network'} cannot be informational`, async () => {
  const report=await run(fixture(),async()=>{throw error;});
  assert.equal(report.outcome,'failure'); assert.equal(planExitCode(report,true),1);
  assert.doesNotMatch(JSON.stringify(report),/SECRET/);
});
test('malformed pagination fails even with hidden registrations',async()=>{
  for(const response of [{},null,{total_count:2,installations:[installation()]},{total_count:1,installations:[installation({app_id:null})]}]) {
    const report=await run(fixture(),async endpoint=>{if(endpoint.startsWith('/orgs/')) return response; throw Object.assign(Error(),{httpStatus:404});});
    assert.equal(report.outcome,'failure');assert.equal(planExitCode(report,true),1);
  }
});
test('known conflicts and drift override incomplete installation visibility',async()=>{
  for(const found of [null,{},registration({id:7}),registration({permissions:{metadata:'read'}}),registration({events:['push']})]) {
    const f=fixture(); f.config.apps[0].identity={app_id:42,app_slug:'cody-agent-living-proof-labs'};
    const report=await run(f,async endpoint=>{if(endpoint.startsWith('/apps/')) return found; throw Object.assign(Error(),{httpStatus:403,visibilityLimited:true});});
    assert.equal(report.outcome,'failure');assert.equal(planExitCode(report,true),1);
  }
});
test('missing, suspended and mismatched installations never pass informational mode',async()=>{
  const f=fixture();f.config.apps[0].identity={app_id:42,app_slug:'cody-agent-living-proof-labs'};
  for(const installations of [[],[installation({suspended_at:'today'})],[installation({permissions:{}})],[installation(),installation({id:13})]]) {
    const report=await run(f,reader({registrations:{'cody-agent-living-proof-labs':registration()},installations}));
    assert.equal(planExitCode(report,true),1);
  }
});
test('adoption needs owner action; verified registration with denied installation list is incomplete',async()=>{
  const f=fixture();
  let report=await run(f,reader({registrations:{'cody-agent-living-proof-labs':registration()},installations:[installation()]}));
  assert.equal(report.outcome,'owner-action-required');assert.equal(planExitCode(report,true),1);
  f.config.apps[0].identity={app_id:42,app_slug:'cody-agent-living-proof-labs'};
  report=await run(f,async endpoint=>{if(endpoint.startsWith('/apps/')) return registration();throw Object.assign(Error(),{httpStatus:403,visibilityLimited:true});});
  assert.equal(report.outcome,'incomplete-visibility');assert.equal(planExitCode(report,true),0);
  report=await run(f,reader({registrations:{'cody-agent-living-proof-labs':registration()},installations:[installation()]}));
  assert.equal(report.outcome,'complete');assert.equal(planExitCode(report),0);
});
test('rate-limit headers mark forbidden reads as execution errors without response body disclosure',async()=>{
  for(const headers of [new Map([['x-ratelimit-remaining','0']]),new Map([['retry-after','60']])]) {
    await assert.rejects(githubRead('/apps/example','secret',async()=>({ok:false,status:403,headers})),error=>error.rateLimited===true);
  }
});
test('execution failures block owner preparation before confirmation',async t=>{
  let confirmed=false;
  await assert.rejects(prepare({...fixture(),agent:'cody',directory:path.join(local(t),'registration'),interactive:true,read:reader({failList:true}),confirm:async()=>{confirmed=true;return '';}}));
  assert.equal(confirmed,false);
});

test('hidden registration cannot mask observable installation drift',async()=>{
  const f=fixture();f.config.apps[0].identity={app_id:42,app_slug:'cody-agent-living-proof-labs'};
  const report=await run(f,reader({installations:[installation({permissions:{metadata:'read'}})]}));
  assert.equal(report.results[0].reason_code,'incomplete-visibility');
  assert.equal(report.results[0].installation,'review-required');
  assert.equal(report.outcome,'failure');assert.equal(planExitCode(report,true),1);
});
test('one conflicting App makes a mixed visibility fleet fail',async()=>{
  const f=fixture();f.config.apps[0].identity={app_id:42,app_slug:'cody-agent-living-proof-labs'};
  f.config.apps.push(structuredClone(enrolled.config.apps.find(app=>app.agent==='art')));
  f.manifests.art=structuredClone(enrolled.manifests.art);
  const report=await run(f,reader({registrations:{'cody-agent-living-proof-labs':registration({id:7})}}));
  assert.equal(report.results[1].reason_code,'incomplete-visibility');
  assert.equal(report.outcome,'failure');assert.equal(planExitCode(report,true),1);
});

for(const message of ['You have exceeded a secondary rate limit.', 'API rate limit exceeded', 'Unexpected forbidden response', 'SECRET_SENTINEL']) test(`unclassified403 remains failing: ${message}`,async()=>{
  const report=await run(fixture(),endpoint=>githubRead(endpoint,'secret',async()=>new Response(JSON.stringify({message}),{status:403,headers:{'x-ratelimit-remaining':'100'}})));
  assert.equal(report.outcome,'failure');assert.equal(planExitCode(report,true),1);
  assert.doesNotMatch(JSON.stringify(report),/SECRET_SENTINEL|secondary rate limit/);
});
test('bounded access-denial classification rejects malformed and oversized bodies',async()=>{
  for(const body of ['invalid',JSON.stringify({message:'Resource not accessible by integration',padding:'x'.repeat(9000)})]) {
    await assert.rejects(githubRead('/apps/example','secret',async()=>new Response(body,{status:403})),error=>error.visibilityLimited===false);
  }
  await assert.rejects(githubRead('/apps/example','secret',async()=>new Response(JSON.stringify({message:'Resource not accessible by integration'}),{status:403})),error=>error.visibilityLimited===true);
});
