#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const WATCHED_PATHS = ['Dockerfile', 'tools/browser-development'];
const ZERO_SHA = /^0+$/;
const SHA_RE = /^[0-9a-f]{40}$/;

const STABLE_TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const RECEIPT_ASSETS = ['browser-development-image.json', 'SHA256SUMS'];

// A docs-only release is not proof that a changed image was published.
// Use the latest stable release that actually attached a verified image receipt.
export function selectPublishedImageTag(pages) {
  if (!Array.isArray(pages) || pages.some(page => !Array.isArray(page))) {
    throw new Error('Expected arrays of GitHub releases');
  }
  return pages.flat()
    .filter(release => release?.draft === false && release.prerelease === false
      && release.published_at && STABLE_TAG.test(release.tag_name)
      && Array.isArray(release.assets)
      && RECEIPT_ASSETS.every(name => release.assets.some(asset => asset?.name === name && asset.state === 'uploaded')))
    .map(release => release.tag_name)
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    .at(-1) ?? '';
}

function readPublishedImageTag(repository) {
  if (!repository) throw new Error('GITHUB_REPOSITORY is required on push');
  const pages = [];
  for (let page = 1; ; page += 1) {
    const endpoint = 'repos/' + repository + '/releases?per_page=100&page=' + page;
    const releases = JSON.parse(execFileSync('gh', ['api', endpoint], {
      encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
    }));
    if (!Array.isArray(releases)) throw new Error('Expected an array of GitHub releases');
    pages.push(releases);
    if (releases.length < 100) break;
  }
  return selectPublishedImageTag(pages);
}

export function detectImageChanged({
  eventName,
  prBase = '',
  prHead = '',
  mergeBase = '',
  publishedImageTag = '',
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
    if (!publishedImageTag) return true; // The image has never been published.
    if (!STABLE_TAG.test(publishedImageTag)) throw new Error('Invalid published browser image tag');
    try {
      base = git(['rev-parse', '--verify', 'refs/tags/' + publishedImageTag + '^{commit}']).trim();
    } catch (error) {
      throw new Error('Published browser image tag is unavailable: ' + publishedImageTag, { cause: error });
    }
    if (!SHA_RE.test(base)) throw new Error('Published browser image tag did not resolve to a commit');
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
  const eventName = process.env.EVENT_NAME ?? process.env.GITHUB_EVENT_NAME ?? '';
  const changed = detectImageChanged({
    eventName,
    prBase: process.env.PR_BASE ?? '',
    prHead: process.env.PR_HEAD ?? '',
    mergeBase: process.env.MERGE_BASE ?? '',
    publishedImageTag: eventName === 'push' ? readPublishedImageTag(process.env.GITHUB_REPOSITORY) : '',
    headSha: process.env.HEAD_SHA || 'HEAD',
  });
  const outputPath = process.env.GITHUB_OUTPUT;
  if (outputPath) {
    appendFileSync(outputPath, `changed=${String(changed)}\n`, 'utf8');
  }
  process.stdout.write(`changed=${String(changed)}\n`);
}
