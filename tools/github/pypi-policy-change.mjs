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
      !Array.isArray(after.repositories) || !after.repositories.length || new Set(after.repositories).size !== after.repositories.length ||
      after.repositories.some(name => !declaration.packages.some(p => p.name === name && p.enrolled))) throw Error('Invalid bounded activation');
  return after.repositories;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env;
  if (env.GITHUB_REF !== 'refs/heads/main' || env.GITHUB_REF_PROTECTED !== 'true' || !['push','workflow_dispatch'].includes(env.GITHUB_EVENT_NAME)) throw Error('Protected main only');
  const declaration = revision => {
    if (!/^[0-9a-f]{40}$/.test(revision ?? '') || /^0+$/.test(revision)) throw Error('Exact existing source required');
    const read = file => JSON.parse(execFileSync('git',['show',`${revision}:${file}`],{encoding:'utf8'}));
    return pypiDeclaration(read('config/github/repository-policy.json'),read('config/github/repositories.json'));
  };
  const activation = revision => {
    const file='config/github/pypi-activation.json';
    const exists=execFileSync('git',['ls-tree',revision,'--',file],{encoding:'utf8'}).trim();
    return exists ? JSON.parse(execFileSync('git',['show',`${revision}:${file}`],{encoding:'utf8'})) : null;
  };
  const scope=env.GITHUB_EVENT_NAME === 'push' ? activationScope(activation(env.BEFORE_SHA),activation(env.GITHUB_SHA),declaration(env.GITHUB_SHA)) : null;
  const run = Boolean(scope) || env.GITHUB_EVENT_NAME === 'workflow_dispatch' || changed(declaration(env.BEFORE_SHA),declaration(env.GITHUB_SHA));
  appendFileSync(env.GITHUB_OUTPUT,`run=${run}\nrepositories=${scope ? JSON.stringify(scope) : ''}\n`);
}
