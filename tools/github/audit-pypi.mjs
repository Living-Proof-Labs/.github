// SPDX-License-Identifier: Apache-2.0
import { isDeepStrictEqual as equal } from 'node:util';
import { sourceMode, readGitSource, selectMode } from './pypi-policy-change.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { validatePypi, managesPypi, pypiPlan, publicEnvironmentReader } from './pypi-environment.mjs';

export function receiptPlans(receipt,policy,inventory,context,readSource=readGitSource) {
  if (context?.event !== 'push' || context.ref !== 'refs/heads/main' || context.protected !== 'true' ||
      context.workflow !== 'Living-Proof-Labs/.github/.github/workflows/verify.yml@refs/heads/main' ||
      receipt?.plan?.revision !== context.sha || receipt.authorization !== 'protected-main' || receipt.failures !== 0)
    throw Error('Untrusted or incomplete PyPI receipt');
  const committed=readSource(context.sha);
  if(!equal(committed.policy,policy)||!equal(committed.inventory,inventory))throw Error('Receipt policy source mismatch');
  const selection=sourceMode(context,readSource);
  if(selection.mode==='none'||!equal(selection,receipt.selection))throw Error('Receipt scope mismatch');
  const names=selection.mode==='activation'?selection.entries.map(e=>e.name):policy.pypi_environments;
  if(!equal(receipt.repositories?.map(r=>r.name),inventory.repositories))throw Error('Receipt inventory incomplete');
  const plans=new Map();
  for(const name of names){
    const result=receipt.repositories.find(r=>r.name===name), plan=receipt.plan.repositories.find(r=>r.name===name);
    const state=result?.after?.pypi?.before;
    if(result?.status!=='verified'||result.failures?.length!==0||result.after.pypi.change!==false||
       !Number.isSafeInteger(state?.id)||state.id<=0||!equal(state.selection,{protected_branches:false,custom_branch_policies:true})||
       !Array.isArray(state.branches)||state.branches.length!==1||state.branches[0].name!=='main'||state.branches[0].type!=='branch'||
       !Number.isSafeInteger(state.branches[0].id)||state.branches[0].id<=0||
       (selection.mode==='activation'&&plan?.identity?.id!==selection.entries.find(e=>e.name===name).id))throw Error('Receipt entry unverified');
    plans.set(name,result.after.pypi);
  }
  return plans;
}

export async function annotatePypi(text, policy, inventory, reader, requireComplete = false, receiptContext, previewNames = policy.pypi_environments ?? []) {
  validatePypi(policy, inventory);
  const matches = [...text.matchAll(/^(\d+) difference\(s\) found; (\d+) error\(s\)\.$/gm)];
  if (matches.length !== 1 || /^  environment\.pypi:/m.test(text)) throw new Error('Missing or duplicate pypi audit baseline.');
  let differences = Number(matches[0][1]);
  const retained=receiptContext ? receiptPlans(receiptContext.receipt,policy,inventory,receiptContext.context,receiptContext.readSource) : null;
  if (previewNames.some(n=>!policy.pypi_environments?.includes(n))) throw Error('Invalid preview scope');
  // Read-only audit: repository, first environment page, and one branch-policy
  // page per target. Extra pagination may fail on quota, but cannot cause writes.
  const perRepositoryReads = 3;
  if (!retained && previewNames.length) await reader.requireBudget(perRepositoryReads * previewNames.length);
  const lines = [], seen = new Set();
  for (const line of text.split('\n')) {
    lines.push(line);
    const heading = line.match(/^Living-Proof-Labs\/([^/\s]+)$/);
    if (!heading) continue;
    const name = heading[1];
    if (!inventory.repositories.includes(name) || seen.has(name)) throw new Error('Invalid audit repository identity.');
    seen.add(name);
    if (!managesPypi(policy, name)) continue;
    if(requireComplete && !previewNames.includes(name)){lines.push('  environment.pypi: deferred', '  environment.pypi evidence: Outside exact activation preview');continue;}
    if(retained){
      lines.push(`  environment.pypi: ${retained.has(name)?'matches':'deferred'}`);
      lines.push(`  environment.pypi evidence: ${JSON.stringify(retained.get(name)??'Outside exact activation; independent scheduled audit remains required')}`);
      continue;
    }
    try {
      const plan = await pypiPlan(reader, inventory, name);
      lines.push(`  environment.pypi: ${plan.change ? 'drift' : 'matches'}`);
      lines.push(`  environment.pypi evidence: ${JSON.stringify(plan)}`);
      differences += Number(plan.change);
      if (requireComplete && plan.blocked) throw new Error(plan.blocked);
    } catch (error) {
      if (requireComplete) throw new Error(`Required PyPI preview incomplete for ${name}: ${error.message}`);
      lines.push('  environment.pypi: unknown', `  environment.pypi evidence: ${JSON.stringify(error.message)}`);
    }
  }
  if (requireComplete && previewNames.some(name => !seen.has(name))) throw new Error('Required PyPI preview missing enrolled repository.');
  if (!seen.size) throw new Error('Missing repository audit coverage.');
  return lines.join('\n').replace(matches[0][0], `${differences} difference(s) found; ${matches[0][2]} error(s).`);
}

export function readJobToken(env = process.env) {
  return env.GH_TOKEN || env.GITHUB_TOKEN || '';
}

function deferPypiAudit(text, policy, inventory) {
  validatePypi(policy, inventory);
  const matches = [...text.matchAll(/^(\d+) difference\(s\) found; (\d+) error\(s\)\.$/gm)];
  if (matches.length !== 1 || /^  environment\.pypi:/m.test(text)) throw new Error('Missing or duplicate pypi audit baseline.');
  const lines = [], seen = new Set();
  for (const line of text.split('\n')) {
    lines.push(line);
    const heading = line.match(/^Living-Proof-Labs\/([^/\s]+)$/);
    if (!heading) continue;
    const name = heading[1];
    if (!inventory.repositories.includes(name) || seen.has(name)) throw new Error('Invalid audit repository identity.');
    seen.add(name);
    if (!managesPypi(policy, name)) continue;
    lines.push('  environment.pypi: deferred', '  environment.pypi evidence: Deferred because no token was available');
  }
  if (!seen.size) throw new Error('Missing repository audit coverage.');
  return lines.join('\n');
}

// The settings report passes the job token (GH_TOKEN, or GITHUB_TOKEN when that
// is the token the job already has). Reads then use the authenticated budget.
// With neither token nor a receipt, a required preview throws so the gate cannot
// pass on an all-deferred result. A report that does not require a complete
// preview records the PyPI check as deferred.
export async function runPypiAudit(text, policy, inventory, { env = process.env, fetchImpl = globalThis.fetch, requireComplete = false, receiptContext, previewNames } = {}) {
  const token = readJobToken(env);
  if (!token && !receiptContext) {
    if (requireComplete) throw new Error('No job token; required PyPI preview refused because no token was available.');
    return deferPypiAudit(text, policy, inventory);
  }
  return annotatePypi(text, policy, inventory, publicEnvironmentReader(fetchImpl, token || undefined), requireComplete, receiptContext, previewNames);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [policy, inventory, output] = process.argv.slice(2);
  const read = file => JSON.parse(readFileSync(file, 'utf8'));
  const complete=process.env.REQUIRE_PYPI_PREVIEW === 'true';
  let previewNames=read(policy).pypi_environments??[];
  if(complete){
    const selected=selectMode('push',readGitSource(process.env.PYPI_PREVIEW_BASE),readGitSource(process.env.GITHUB_SHA));
    if(selected.mode==='activation')previewNames=selected.entries.map(e=>e.name);
  }
  writeFileSync(output, await runPypiAudit(readFileSync(output, 'utf8'), read(policy), read(inventory), { requireComplete: complete, receiptContext: process.env.PYPI_RECEIPT ? {receipt:read(process.env.PYPI_RECEIPT),context:{event:process.env.GITHUB_EVENT_NAME,ref:process.env.GITHUB_REF,protected:process.env.GITHUB_REF_PROTECTED,workflow:process.env.GITHUB_WORKFLOW_REF,sha:process.env.GITHUB_SHA,before:process.env.BEFORE_SHA}} : undefined, previewNames }));
}
