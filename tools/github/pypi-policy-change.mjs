#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
export function pypiDeclaration(policy, inventory) {
  const names = [...(policy.pypi_environments ?? [])].sort();
  return { owner: inventory.owner, packages: names.map(name => ({name, enrolled: inventory.repositories.includes(name)})) };
}
export function changed(before, after) { return JSON.stringify(before) !== JSON.stringify(after); }
export function activationScope(before, after, declaration) {
  if (!changed(before, after)) return null;
  if (after?.version !== 1 || JSON.stringify(after.operations) !== JSON.stringify(['create-restrictive','add-main-to-restrictive-empty']) ||
      !Array.isArray(after.repositories) || !after.repositories.length || new Set(after.repositories.map(e=>e.name)).size !== after.repositories.length ||
      new Set(after.repositories.map(e=>e.id)).size !== after.repositories.length ||
      after.repositories.some(e => Object.keys(e).sort().join(',') !== 'id,name' || !Number.isSafeInteger(e.id) || e.id<=0 || !declaration.packages.some(p => p.name === e.name && p.enrolled))) throw Error('Invalid bounded activation');
  return after.repositories;
}
export function selectMode(event, before, after) {
  if (event === 'workflow_dispatch') return {mode:'manual-repair'};
  if (event !== 'push' || !before) throw Error('Verified push baseline required');
  const current=pypiDeclaration(after.policy,after.inventory);
  const entries=activationScope(before.activation,after.activation,current);
  if(entries) return {mode:'activation',entries};
  if(changed(pypiDeclaration(before.policy,before.inventory),current)) return {mode:'policy-diff'};
  return {mode:'none'};
}
export function readGitSource(revision) {
  if (!/^[0-9a-f]{40}$/.test(revision ?? '') || /^0+$/.test(revision)) throw Error('Exact existing source required');
  const git = args=>execFileSync('git',['--no-replace-objects',...args],{encoding:'utf8'});
  const read=file=>JSON.parse(git(['show',`${revision}:${file}`]));
  const file='config/github/pypi-activation.json';
  return {policy:read('config/github/repository-policy.json'),inventory:read('config/github/repositories.json'),
    activation:git(['ls-tree',revision,'--',file]).trim()?read(file):null};
}
export function sourceMode(context, readSource=readGitSource) {
  return selectMode(context.event,context.event==='push'?readSource(context.before):null,readSource(context.sha));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env;
  if (env.GITHUB_REF !== 'refs/heads/main' || env.GITHUB_REF_PROTECTED !== 'true') throw Error('Protected main only');
  const selection=sourceMode({event:env.GITHUB_EVENT_NAME,before:env.BEFORE_SHA,sha:env.GITHUB_SHA});
  appendFileSync(env.GITHUB_OUTPUT,`run=${selection.mode!=='none'}\nselection=${JSON.stringify(selection)}\n`);
}
