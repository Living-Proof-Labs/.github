#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const WATCHED_PATHS = ['Dockerfile', 'tools/browser-development'];
const ZERO_SHA = /^0+$/;
const SHA_RE = /^[0-9a-f]{40}$/;

export function detectImageChanged({
  eventName,
  prBase = '',
  prHead = '',
  mergeBase = '',
  beforeSha = '',
  headSha = 'HEAD',
  watchedPaths = WATCHED_PATHS,
  git = (args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }),
}) {
  if (eventName === 'schedule' || eventName === 'workflow_dispatch') {
    return false;
  }
  let base = '';
  let target = headSha;
  if (eventName === 'pull_request') {
    base = prBase;
    if (prHead) target = prHead;
  } else if (eventName === 'merge_group') {
    base = mergeBase;
  } else if (eventName === 'push') {
    base = beforeSha;
  } else {
    throw new Error(`Unsupported event for image change detection: ${String(eventName)}`);
  }

  if (!SHA_RE.test(base) || ZERO_SHA.test(base)) {
    return true;
  }
  try {
    git(['cat-file', '-e', `${base}^{commit}`]);
    if (target !== 'HEAD') {
      git(['cat-file', '-e', `${target}^{commit}`]);
    }
  } catch {
    return true;
  }

  try {
    git(['diff', '--quiet', base, target, '--', ...watchedPaths]);
    return false;
  } catch (error) {
    if (error?.status === 1) return true;
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const changed = detectImageChanged({
    eventName: process.env.EVENT_NAME ?? process.env.GITHUB_EVENT_NAME ?? '',
    prBase: process.env.PR_BASE ?? '',
    prHead: process.env.PR_HEAD ?? '',
    mergeBase: process.env.MERGE_BASE ?? '',
    beforeSha: process.env.BEFORE_SHA ?? '',
    headSha: process.env.HEAD_SHA || 'HEAD',
  });
  const outputPath = process.env.GITHUB_OUTPUT;
  if (outputPath) {
    appendFileSync(outputPath, `changed=${String(changed)}\n`, 'utf8');
  }
  process.stdout.write(`changed=${String(changed)}\n`);
}
