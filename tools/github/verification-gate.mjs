#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
export const verificationJobs = [
  'verify',
  'docs-preview',
  'repository-settings',
  'trusted-repository-settings',
  'app-bootstrap-tests',
  'settings-scenarios',
  'browser-development-changes',
  'browser-development',
  'pypi-reconcile',
];
export function verifyResults(needs, event, { imageChanged } = {}) {
  if (!['pull_request', 'merge_group', 'push', 'schedule', 'workflow_dispatch'].includes(event)) throw new Error('Unsupported verification event.');
  if (imageChanged !== 'true' && imageChanged !== 'false') throw new Error(`Missing or invalid browser-development image change state: ${String(imageChanged)}`);
  if (!needs || typeof needs !== 'object' || Array.isArray(needs) || Object.keys(needs).length !== verificationJobs.length || Object.keys(needs).some(k => !verificationJobs.includes(k))) throw new Error('Missing or unexpected verification job evidence.');
  for (const job of verificationJobs) {
    const prLike = event === 'pull_request' || event === 'merge_group';
    const expected =
      job === 'pypi-reconcile' ? (event === 'push' ? 'success' : 'skipped')
      : job === 'browser-development' ? (imageChanged === 'true' ? 'success' : 'skipped')
      : (job === 'trusted-repository-settings' && prLike) || (job === 'repository-settings' && !prLike) ? 'skipped'
      : 'success';
    if (needs[job]?.result !== expected) throw new Error(`Verification job ${job} must be ${expected}; observed ${needs[job]?.result ?? 'missing'}.`);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const imageChanged = process.env.BROWSER_IMAGE_CHANGED;
    verifyResults(JSON.parse(process.env.VERIFICATION_NEEDS ?? ''), process.env.VERIFICATION_EVENT, { imageChanged });
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `image-changed=${imageChanged}\n`, 'utf8');
  }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
