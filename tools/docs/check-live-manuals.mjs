#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Verify that repositories listed in the organization directory are not archived
// on GitHub and that every listed manual URL resolves (no 404 or other error).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { directoryRows } from './check-docs.mjs';

const OWNER = 'Living-Proof-Labs';
const USER_AGENT = 'Living-Proof-Labs-docs-link-check';

function extractRepo(cell) {
  const match = (cell || '').match(/\]\(https:\/\/github\.com\/Living-Proof-Labs\/([^)]+)\)/);
  return match ? match[1] : null;
}

function extractUrls(cell) {
  return [...(cell || '').matchAll(/\]\((https:\/\/[^)\s]+)\)/g)].map((m) => m[1]);
}

// One retry for a transient failure: a network error or a 5xx. A 4xx is a real answer.
async function attempt(fetchImpl, url, init) {
  const once = async () => {
    try {
      const response = await fetchImpl(url, init);
      return response.status >= 500 ? { retry: true, response } : { response };
    } catch (error) {
      return { retry: true, error };
    }
  };
  const first = await once();
  const result = first.retry ? await once() : first;
  if (result.error) throw result.error;
  return result.response;
}

export function collectDirectoryTargets(root) {
  const directory = JSON.parse(readFileSync(path.join(root, 'docs/directory.json'), 'utf8'));
  const indexText = readFileSync(path.join(root, 'docs/index.md'), 'utf8');
  const repos = new Set();
  const manualUrls = new Set();

  for (const entry of [...(directory.manuals || []), ...(directory.projects || [])]) {
    if (entry.repository) repos.add(entry.repository);
    if (entry.url) manualUrls.add(entry.url);
    if (entry.documentation?.url) manualUrls.add(entry.documentation.url);
  }

  for (const row of directoryRows(indexText)) {
    const repo = extractRepo(row[2]);
    if (repo) repos.add(repo);
    for (const url of extractUrls(row[3])) manualUrls.add(url);
  }

  return { repos: [...repos], manualUrls: [...manualUrls] };
}

export async function checkLiveManuals(root, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const token = options.token ?? (process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '');
  const apiBase = options.apiBase || 'https://api.github.com';
  const { repos, manualUrls } = collectDirectoryTargets(root);
  const errors = [];

  const apiHeaders = {
    Accept: 'application/vnd.github+json',
    'User-Agent': USER_AGENT,
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };

  for (const repo of repos) {
    const endpoint = `${apiBase}/repos/${OWNER}/${repo}`;
    try {
      const response = await attempt(fetchImpl, endpoint, { headers: apiHeaders });
      if (!response.ok) {
        errors.push(`${OWNER}/${repo}: GitHub API returned HTTP ${response.status}`);
        continue;
      }
      const data = await response.json();
      if (data.archived === true) {
        errors.push(`${OWNER}/${repo}: repository is archived`);
      }
    } catch (error) {
      errors.push(`${OWNER}/${repo}: GitHub API check failed (${error.message})`);
    }
  }

  for (const url of manualUrls) {
    try {
      // HEAD is a cheap first try. Any HEAD failure (a 405, a 5xx such as
      // github.com's HEAD-only 503, any other error status or a network error)
      // falls back to GET, and only the GET result decides pass or fail.
      let response = null;
      try {
        response = await fetchImpl(url, { method: 'HEAD', headers: { 'User-Agent': USER_AGENT } });
      } catch {
        response = null;
      }
      if (!response || response.status >= 400) {
        response = await attempt(fetchImpl, url, { method: 'GET', headers: { 'User-Agent': USER_AGENT } });
      }
      if (response.status >= 400) {
        errors.push(`${url}: HTTP ${response.status}`);
      }
    } catch (error) {
      errors.push(`${url}: request failed (${error.message})`);
    }
  }

  return { repos, manualUrls, errors };
}

const MANUAL_HOST = /^https:\/\/docs\.livingprooflabs\.com\/([^/]+)\/$/;
// Every manual's build.json names the commit it was built from, under a key that
// depends on its generator. The first present key wins.
const COMMIT_KEYS = [['source_commit'], ['commit'], ['revision']];
const VERSION_KEYS = [
  ['release_tag'], ['tag'], ['release', 'tag'], ['release_version'], ['manual_version'], ['version'], ['package_version'],
];
const FULL_SHA = /^[0-9a-f]{40}$/;
// A manual whose generator publishes its identity as provenance.json instead of
// build.json (same commit and version, under `revision` and `version`).
const IDENTITY_FILES = ['build.json', 'provenance.json'];
// Repositories whose manual is known to be wrong, each with the issue that fixes it.
// The problem is reported as a note, not a failure, until the issue closes; then
// remove the entry. Every entry must link an issue.
export const KNOWN_GAPS = new Map([
  ['livingproof-evaluator-health', 'https://github.com/Living-Proof-Labs/livingproof-evaluator-health/issues/45'],
]);
// An in-flight deploy is not a failure for this long after the release is published.
export const DEPLOY_GRACE_MS = 30 * 60 * 1000;

const pick = (record, keys) => {
  for (const key of keys) {
    const value = key.reduce((node, part) => (node !== null && typeof node === 'object' ? node[part] : undefined), record);
    if (typeof value === 'string' && value) return { key: key.join('.'), value };
  }
  return null;
};

// Each listed manual URL on docs.livingprooflabs.com/<repository>/ with its repository.
export function manualTargets(root) {
  const { repos, manualUrls } = collectDirectoryTargets(root);
  return manualUrls.flatMap((url) => {
    const repo = MANUAL_HOST.exec(url)?.[1];
    return repo && repos.includes(repo) ? [{ repo, url }] : [];
  });
}

// The live manual must be the build of its repository's latest release: the commit in
// its build.json is the commit the latest release tag resolves to, and a version the
// build.json states is that tag. Unreadable, versionless or stale manuals are errors.
export async function checkLiveReleases(root, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const token = options.token ?? (process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '');
  const apiBase = options.apiBase || 'https://api.github.com';
  const now = options.now ?? Date.now();
  const graceMs = options.graceMs ?? DEPLOY_GRACE_MS;
  const apiHeaders = {
    Accept: 'application/vnd.github+json',
    'User-Agent': USER_AGENT,
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  const errors = [];
  const pending = [];
  const known = [];
  const checked = [];

  for (const { repo, url } of manualTargets(root)) {
    let build = `${url}build.json`;
    let record;
    try {
      for (const name of IDENTITY_FILES) {
        build = `${url}${name}`;
        const response = await attempt(fetchImpl, `${build}?live-check=${now}`, {
          headers: { 'User-Agent': USER_AGENT, 'Cache-Control': 'no-cache' },
        });
        if (response.status === 404 && name !== IDENTITY_FILES.at(-1)) continue;
        if (!response.ok) {
          build = `${url}${IDENTITY_FILES[0]}`;
          errors.push(`${OWNER}/${repo}: ${build} returned HTTP ${response.status}, so the live version cannot be read`);
          record = null;
          break;
        }
        record = JSON.parse(await response.text());
        break;
      }
      if (record === null) continue;
    } catch (error) {
      errors.push(`${OWNER}/${repo}: ${build} is not readable JSON (${error.message})`);
      continue;
    }
    const live = pick(record, COMMIT_KEYS);
    if (!live || !FULL_SHA.test(live.value)) {
      errors.push(`${OWNER}/${repo}: ${build} names no commit (expected a full commit hash in source_commit, commit or revision)`);
      continue;
    }
    let latest;
    let tagCommit;
    try {
      const release = await attempt(fetchImpl, `${apiBase}/repos/${OWNER}/${repo}/releases/latest`, { headers: apiHeaders });
      if (!release.ok) {
        errors.push(`${OWNER}/${repo}: latest release lookup returned HTTP ${release.status}`);
        continue;
      }
      latest = await release.json();
      const commit = await attempt(fetchImpl, `${apiBase}/repos/${OWNER}/${repo}/commits/${encodeURIComponent(latest.tag_name)}`, { headers: apiHeaders });
      if (!commit.ok) {
        errors.push(`${OWNER}/${repo}: commit lookup for ${latest.tag_name} returned HTTP ${commit.status}`);
        continue;
      }
      tagCommit = (await commit.json()).sha;
    } catch (error) {
      errors.push(`${OWNER}/${repo}: release lookup failed (${error.message})`);
      continue;
    }
    const problems = [];
    if (live.value !== tagCommit) {
      problems.push(`the live manual was built from ${live.value.slice(0, 12)}, but the latest release ${latest.tag_name} is ${tagCommit.slice(0, 12)}`);
    }
    const version = pick(record, VERSION_KEYS);
    if (!version) {
      problems.push(`${build} states no version (expected release_tag, tag, release_version, manual_version, version or package_version)`);
    } else if (version.value.replace(/^v/, '') !== latest.tag_name.replace(/^v/, '')) {
      problems.push(`${build} ${version.key} is ${version.value}, not the latest release ${latest.tag_name}`);
    }
    if (!problems.length) {
      checked.push(repo);
    } else if (KNOWN_GAPS.has(repo)) {
      known.push(`${OWNER}/${repo}: ${problems.join('; ')} (known gap, tracked in ${KNOWN_GAPS.get(repo)})`);
    } else if (now - Date.parse(latest.published_at) < graceMs) {
      pending.push(`${OWNER}/${repo}: ${latest.tag_name} was published less than ${graceMs / 60000} minutes ago; ${problems.join('; ')}`);
    } else {
      errors.push(`${OWNER}/${repo}: ${problems.join('; ')}`);
    }
  }
  return { checked, pending, known, errors };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const directoryOnly = args.includes('--directory-only');
  const roots = args.filter(arg => arg !== '--directory-only');
  if (roots.length > 1 || roots.some(arg => arg.startsWith('-'))) {
    console.error('Usage: check-live-manuals.mjs [root] [--directory-only]');
    process.exit(2);
  }
  const root = roots[0] || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const { repos, manualUrls, errors } = await checkLiveManuals(root);
  if (directoryOnly) {
    for (const error of errors) console.error(error);
    if (errors.length) process.exit(1);
    console.log(`live directory check: ${repos.length} repositories active, ${manualUrls.length} manual URLs reachable`);
    process.exit(0);
  }
  const releases = await checkLiveReleases(root);
  for (const note of releases.known) console.log(`known gap: ${note}`);
  for (const note of releases.pending) console.log(`pending: ${note}`);
  for (const error of [...errors, ...releases.errors]) console.error(error);
  if (errors.length || releases.errors.length) process.exit(1);
  console.log(`live manual check: ${repos.length} repositories active, ${manualUrls.length} manual URLs reachable, ${releases.checked.length} manuals show their latest release`);
}
