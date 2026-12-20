// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  checkLiveManuals,
  checkLiveReleases,
  collectDirectoryTargets,
  collectPublishedPageRepos,
  KNOWN_GAPS,
  manualTargets,
} from '../../tools/docs/check-live-manuals.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function copyDocs() {
  const dir = mkdtempSync(path.join(tmpdir(), 'org-live-manuals-'));
  cpSync(path.join(ROOT, 'docs'), path.join(dir, 'docs'), { recursive: true });
  return dir;
}

function mockFetch({ archivedRepos = new Set(), statusByUrl = new Map() } = {}) {
  return async (url, init = {}) => {
    const repoMatch = url.match(/\/repos\/Living-Proof-Labs\/([^/]+)$/);
    if (repoMatch) {
      const repo = repoMatch[1];
      return {
        ok: true,
        status: 200,
        json: async () => ({ name: repo, archived: archivedRepos.has(repo) }),
      };
    }
    const status = statusByUrl.get(url) ?? 200;
    return { ok: status >= 200 && status < 400, status };
  };
}

test('collects livingproof-common and livingproof-evaluator-health and excludes livingproof-verification', () => {
  const { repos, manualUrls } = collectDirectoryTargets(ROOT);
  assert.ok(repos.includes('livingproof-evaluator-health'));
  assert.ok(repos.includes('livingproof-common'));
  assert.ok(!repos.includes('livingproof-verification'));
  for (const retired of ['capability-verifier', 'livingproof-capability-report', 'verification-reports-action']) {
    assert.ok(!repos.includes(retired));
    assert.ok(!manualUrls.includes(`https://docs.livingprooflabs.com/${retired}/`));
  }
  assert.ok(manualUrls.includes('https://docs.livingprooflabs.com/livingproof-evaluator-health/'));
  assert.ok(manualUrls.includes('https://docs.livingprooflabs.com/livingproof-common/'));
  assert.ok(!manualUrls.includes('https://docs.livingprooflabs.com/livingproof-verification/'));
});

test('passes when all listed repositories are active and all manual URLs return 200', async () => {
  const result = await checkLiveManuals(ROOT, { fetchImpl: mockFetch(), token: '' });
  assert.deepEqual(result.errors, []);
});

test('fails when an archived repository is listed in the directory', async () => {
  const dir = copyDocs();
  const indexPath = path.join(dir, 'docs/index.md');
  writeFileSync(
    indexPath,
    readFileSync(indexPath, 'utf8').replace(
      '- **Website**',
      '| Archived verification | Archived. | [livingproof-verification](https://github.com/Living-Proof-Labs/livingproof-verification) | [Manual](https://docs.livingprooflabs.com/livingproof-verification/) |\n- **Website**',
    ),
  );
  const result = await checkLiveManuals(dir, {
    fetchImpl: mockFetch({ archivedRepos: new Set(['livingproof-verification']) }),
    token: '',
  });
  assert.ok(result.errors.some((e) => e.includes('Living-Proof-Labs/livingproof-verification: repository is archived')));
});

test('fails when a listed manual URL returns 404', async () => {
  const result = await checkLiveManuals(ROOT, {
    fetchImpl: mockFetch({
      statusByUrl: new Map([['https://docs.livingprooflabs.com/livingproof-common/', 404]]),
    }),
    token: '',
  });
  assert.ok(result.errors.some((e) => e.includes('https://docs.livingprooflabs.com/livingproof-common/: HTTP 404')));
});

test('falls back to GET when HEAD returns 405', async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET' });
    if (url.includes('/repos/Living-Proof-Labs/')) {
      return { ok: true, status: 200, json: async () => ({ archived: false }) };
    }
    if (init.method === 'HEAD' && url === 'https://docs.livingprooflabs.com/livingproof-common/') {
      return { ok: false, status: 405 };
    }
    return { ok: true, status: 200 };
  };
  const result = await checkLiveManuals(ROOT, { fetchImpl, token: '' });
  assert.deepEqual(result.errors, []);
  assert.ok(calls.some((c) => c.method === 'GET' && c.url === 'https://docs.livingprooflabs.com/livingproof-common/'));
});

function counting(statusFor) {
  const calls = new Map();
  const methods = new Map();
  const fetchImpl = async (url, init = {}) => {
    const repoMatch = url.match(/\/repos\/Living-Proof-Labs\/([^/]+)$/);
    const n = (calls.get(url) || 0) + 1;
    calls.set(url, n);
    const method = init.method || 'GET';
    methods.set(url, [...(methods.get(url) || []), method]);
    if (repoMatch) return { ok: true, status: 200, json: async () => ({ archived: false }) };
    const status = statusFor(url, n, method);
    if (status === 'throw') throw new Error('socket hang up');
    return { ok: status >= 200 && status < 400, status };
  };
  return { fetchImpl, calls, methods };
}

const MANUAL = 'https://docs.livingprooflabs.com/livingproof-common/';

test('a transient 5xx or network failure on a manual URL is retried once', async () => {
  for (const first of [503, 'throw']) {
    const { fetchImpl, calls } = counting((url, n) => (url === MANUAL && n === 1 ? first : 200));
    const result = await checkLiveManuals(ROOT, { fetchImpl, token: '' });
    assert.deepEqual(result.errors, [], String(first));
    assert.equal(calls.get(MANUAL), 2);
  }
});

test('a manual URL whose HEAD fails and whose GET fails twice is reported', async () => {
  const { fetchImpl, methods } = counting((url) => (url === MANUAL ? 503 : 200));
  const result = await checkLiveManuals(ROOT, { fetchImpl, token: '' });
  assert.deepEqual(result.errors, [`${MANUAL}: HTTP 503`]);
  assert.deepEqual(methods.get(MANUAL), ['HEAD', 'GET', 'GET']);
});

test('a 404 is a real answer: GET confirms it once and it is not retried', async () => {
  const { fetchImpl, methods } = counting((url) => (url === MANUAL ? 404 : 200));
  const result = await checkLiveManuals(ROOT, { fetchImpl, token: '' });
  assert.deepEqual(result.errors, [`${MANUAL}: HTTP 404`]);
  assert.deepEqual(methods.get(MANUAL), ['HEAD', 'GET']);
});

test('any HEAD failure falls back to GET, and only the GET result decides', async () => {
  for (const head of [503, 500, 404, 403, 'throw']) {
    const { fetchImpl, methods } = counting((url, n, method) => (url === MANUAL && method === 'HEAD' ? head : 200));
    const result = await checkLiveManuals(ROOT, { fetchImpl, token: '' });
    assert.deepEqual(result.errors, [], `HEAD ${head}`);
    assert.deepEqual(methods.get(MANUAL), ['HEAD', 'GET'], `HEAD ${head}`);
  }
});

test('a HEAD 503 with a failing GET reports the GET status', async () => {
  const { fetchImpl } = counting((url, n, method) => (url === MANUAL ? (method === 'HEAD' ? 503 : 404) : 200));
  const result = await checkLiveManuals(ROOT, { fetchImpl, token: '' });
  assert.deepEqual(result.errors, [`${MANUAL}: HTTP 404`]);
});

test('a GitHub API 5xx for a listed repository is retried once', async () => {
  let hits = 0;
  const fetchImpl = async (url) => {
    if (url.endsWith('/repos/Living-Proof-Labs/livingproof-common')) {
      hits += 1;
      return hits === 1
        ? { ok: false, status: 502 }
        : { ok: true, status: 200, json: async () => ({ archived: false }) };
    }
    if (url.includes('/repos/')) return { ok: true, status: 200, json: async () => ({ archived: false }) };
    return { ok: true, status: 200 };
  };
  const result = await checkLiveManuals(ROOT, { fetchImpl, token: '' });
  assert.deepEqual(result.errors, []);
  assert.equal(hits, 2);
});

const API = 'https://api.github.com/repos/Living-Proof-Labs/livingproof-common';

function apiCounting(statusFor) {
  const calls = new Map();
  const fetchImpl = async (url) => {
    const n = (calls.get(url) || 0) + 1;
    calls.set(url, n);
    if (url.endsWith('/repos/Living-Proof-Labs/livingproof-common')) {
      const status = statusFor(n);
      if (status === 'throw') throw new Error('socket hang up');
      if (status === 200) return { ok: true, status: 200, json: async () => ({ archived: false }) };
      return { ok: false, status };
    }
    if (url.includes('/repos/')) return { ok: true, status: 200, json: async () => ({ archived: false }) };
    return { ok: true, status: 200 };
  };
  return { fetchImpl, calls };
}

test('a 4xx on a manual URL or the GitHub API is not retried', async () => {
  for (const status of [400, 403, 429]) {
    const { fetchImpl, methods } = counting((url) => (url === MANUAL ? status : 200));
    const result = await checkLiveManuals(ROOT, { fetchImpl, token: '' });
    assert.deepEqual(result.errors, [`${MANUAL}: HTTP ${status}`], `manual ${status}`);
    assert.deepEqual(methods.get(MANUAL), ['HEAD', 'GET'], `manual ${status}`);
  }
  for (const status of [401, 403, 404]) {
    const { fetchImpl, calls } = apiCounting(() => status);
    const result = await checkLiveManuals(ROOT, { fetchImpl, token: '' });
    assert.deepEqual(
      result.errors,
      [`Living-Proof-Labs/livingproof-common: GitHub API returned HTTP ${status}`],
      `api ${status}`,
    );
    assert.equal(calls.get(API), 1, `api ${status}`);
  }
});

test('a GitHub API network failure is retried once', async () => {
  const { fetchImpl, calls } = apiCounting((n) => (n === 1 ? 'throw' : 200));
  const result = await checkLiveManuals(ROOT, { fetchImpl, token: '' });
  assert.deepEqual(result.errors, []);
  assert.equal(calls.get(API), 2);
});

test('a persistent 5xx or network failure on the GitHub API is reported', async () => {
  for (const first of [502, 'throw']) {
    const { fetchImpl, calls } = apiCounting(() => first);
    const result = await checkLiveManuals(ROOT, { fetchImpl, token: '' });
    const expected =
      first === 'throw'
        ? 'Living-Proof-Labs/livingproof-common: GitHub API check failed (socket hang up)'
        : 'Living-Proof-Labs/livingproof-common: GitHub API returned HTTP 502';
    assert.deepEqual(result.errors, [expected], String(first));
    assert.equal(calls.get(API), 2, String(first));
  }
});

test('a persistent network failure on a manual URL is reported', async () => {
  const { fetchImpl, methods } = counting((url) => (url === MANUAL ? 'throw' : 200));
  const result = await checkLiveManuals(ROOT, { fetchImpl, token: '' });
  assert.deepEqual(result.errors, [`${MANUAL}: request failed (socket hang up)`]);
  assert.deepEqual(methods.get(MANUAL), ['HEAD', 'GET', 'GET']);
});

// Latest release currency: the live manual is the build of the latest release.
const NOW = Date.parse('2026-11-29T07:00:00Z');
const OLD = '2026-11-28T00:00:00Z';
const sha = (n) => n.toString(16).padStart(4, '0').padEnd(40, 'f');
const REPOS = manualTargets(ROOT).map((target) => target.repo);

// One consistent world: every listed repository released v1.2.3 at one commit and its
// manual shows exactly that. `changes` replaces a repository's build.json or release.
function releaseWorld({ builds = {}, releases = {}, provenance = {} } = {}) {
  const commits = new Map(REPOS.map((repo, index) => [repo, sha(index + 1)]));
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    const manual = url.match(/^https:\/\/docs\.livingprooflabs\.com\/([^/]+)\/build\.json\?live-check=/);
    if (manual) {
      const build = manual[1] in builds ? builds[manual[1]] : { source_commit: commits.get(manual[1]), release_tag: 'v1.2.3' };
      if (typeof build === 'number') return { ok: false, status: build, text: async () => '' };
      return { ok: true, status: 200, text: async () => (typeof build === 'string' ? build : JSON.stringify(build)) };
    }
    const identity = url.match(/^https:\/\/docs\.livingprooflabs\.com\/([^/]+)\/provenance\.json\?live-check=/);
    if (identity) {
      if (!(identity[1] in provenance)) return { ok: false, status: 404, text: async () => '' };
      return { ok: true, status: 200, text: async () => JSON.stringify(provenance[identity[1]]) };
    }
    const latest = url.match(/\/repos\/Living-Proof-Labs\/([^/]+)\/releases\/latest$/);
    if (latest) {
      const release = releases[latest[1]] ?? { tag_name: 'v1.2.3', published_at: OLD };
      if (typeof release === 'number') return { ok: false, status: release };
      return { ok: true, status: 200, json: async () => release };
    }
    const commit = url.match(/\/repos\/Living-Proof-Labs\/([^/]+)\/commits\/v1\.2\.3$/);
    if (commit) return { ok: true, status: 200, json: async () => ({ sha: commits.get(commit[1]) }) };
    throw new Error(`unexpected request ${url}`);
  };
  return { fetchImpl, calls, commits };
}

const releaseCheck = (world) => checkLiveReleases(ROOT, { fetchImpl: world.fetchImpl, token: '', now: NOW });
const REPO = 'livingproof-evaluator';

test('only manuals under docs.livingprooflabs.com/<repository>/ are paired with a repository', () => {
  const dir = copyDocs();
  const index = path.join(dir, 'docs/index.md');
  const row = (name, gitHubRepo, manualUrl) =>
    `| ${name} | Fixture | [${gitHubRepo}](https://github.com/Living-Proof-Labs/${gitHubRepo}) | [Manual](${manualUrl}) |`;
  writeFileSync(index, readFileSync(index, 'utf8').replace('- **Website**', [
    row('Matching manual', 'paired-test', 'https://docs.livingprooflabs.com/paired-test/'),
    row('Wrong host', 'wrong-host-test', 'https://example.com/wrong-host-test/'),
    row('Wrong path', 'wrong-path-test', 'https://docs.livingprooflabs.com/not-a-directory-repo/'),
    '- **Website**',
  ].join('\n')));
  const targets = manualTargets(dir);
  assert.ok(targets.some(({ repo, url }) => repo === 'paired-test' && url === 'https://docs.livingprooflabs.com/paired-test/'));
  for (const repo of ['wrong-host-test', 'wrong-path-test', 'not-a-directory-repo']) {
    assert.ok(!targets.some((target) => target.repo === repo));
  }
  assert.ok(REPOS.includes('livingproof-sim-mujoco'));
  assert.ok(!REPOS.includes('livingproof'.concat('.github.io')));
  assert.equal(new Set(REPOS).size, REPOS.length);
});

test('every manual that shows its latest release passes', async () => {
  const result = await releaseCheck(releaseWorld());
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.pending, []);
  assert.equal(result.checked.length, REPOS.length);
});

test('a manual built from another commit than the latest release fails and names the repository', async () => {
  const result = await releaseCheck(releaseWorld({ builds: { [REPO]: { source_commit: sha(999), release_tag: 'v1.2.3' } } }));
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], new RegExp(`^Living-Proof-Labs/${REPO}: the live manual was built from 03e7ffffffff, but the latest release v1.2.3 is `));
});

test('a manual that states an older version fails even at the release commit', async () => {
  const world = releaseWorld();
  const build = { source_commit: world.commits.get(REPO), release_tag: 'v1.2.2' };
  const result = await releaseCheck(releaseWorld({ builds: { [REPO]: build } }));
  assert.match(result.errors.join('\n'), /release_tag is v1\.2\.2, not the latest release v1\.2\.3/);
});

test('a development version string is not the release', async () => {
  const world = releaseWorld();
  const build = { source_commit: world.commits.get(REPO), package_version: '1.2.3.dev2' };
  const result = await releaseCheck(releaseWorld({ builds: { [REPO]: build } }));
  assert.match(result.errors.join('\n'), /package_version is 1\.2\.3\.dev2, not the latest release v1\.2\.3/);
});

test('a manual with no build.json, bad JSON, no commit or no version is an error, not a pass', async () => {
  const world = releaseWorld();
  const commit = world.commits.get(REPO);
  const cases = [
    [404, /build\.json returned HTTP 404, so the live version cannot be read/],
    ['<!doctype html>', /is not readable JSON/],
    [{ release_tag: 'v1.2.3' }, /names no commit/],
    [{ source_commit: 'abc123', release_tag: 'v1.2.3' }, /names no commit/],
    [{ source_commit: commit }, /states no version/],
  ];
  for (const [build, message] of cases) {
    const result = await releaseCheck(releaseWorld({ builds: { [REPO]: build } }));
    assert.equal(result.errors.length, 1, JSON.stringify(build));
    assert.match(result.errors[0], message);
    assert.ok(result.errors[0].startsWith(`Living-Proof-Labs/${REPO}: `));
  }
});

test('the commit and version keys of each generator are understood', async () => {
  const world = releaseWorld();
  const shapes = [
    (commit) => ({ commit, version: 'v1.2.3' }),
    (commit) => ({ revision: commit, version: '1.2.3' }),
    (commit) => ({ source_commit: commit, release: { tag: 'v1.2.3' } }),
    (commit) => ({ source_commit: commit, manual_version: '1.2.3' }),
    (commit) => ({ source_commit: commit, release_version: '1.2.3', version: 'unrelated' }),
  ];
  for (const shape of shapes) {
    const result = await releaseCheck(releaseWorld({ builds: { [REPO]: shape(world.commits.get(REPO)) } }));
    assert.deepEqual(result.errors, [], JSON.stringify(shape(world.commits.get(REPO))));
  }
});

test('a release published within the grace window is pending, not a failure', async () => {
  const published = new Date(NOW - 29 * 60 * 1000).toISOString();
  const builds = { [REPO]: { source_commit: sha(999), release_tag: 'v1.2.2' } };
  const young = await releaseCheck(releaseWorld({ builds, releases: { [REPO]: { tag_name: 'v1.2.3', published_at: published } } }));
  assert.deepEqual(young.errors, []);
  assert.match(young.pending[0], new RegExp(`^Living-Proof-Labs/${REPO}: v1\\.2\\.3 was published less than 30 minutes ago`));
  const aged = new Date(NOW - 31 * 60 * 1000).toISOString();
  const late = await releaseCheck(releaseWorld({ builds, releases: { [REPO]: { tag_name: 'v1.2.3', published_at: aged } } }));
  assert.equal(late.errors.length, 1);
  assert.deepEqual(late.pending, []);
});

test('a repository with no latest release or an unreadable API answer is an error', async () => {
  const result = await releaseCheck(releaseWorld({ releases: { [REPO]: 404 } }));
  assert.deepEqual(result.errors, [`Living-Proof-Labs/${REPO}: latest release lookup returned HTTP 404`]);
});

test('the build.json read bypasses caches and one transient 5xx is retried', async () => {
  const world = releaseWorld();
  let first = true;
  const fetchImpl = async (url, init) => {
    if (url.includes(`/${REPO}/build.json`) && first) {
      first = false;
      return { ok: false, status: 503 };
    }
    return world.fetchImpl(url, init);
  };
  const result = await checkLiveReleases(ROOT, { fetchImpl, token: '', now: NOW });
  assert.deepEqual(result.errors, []);
  assert.ok(world.calls.some((url) => url.includes(`/${REPO}/build.json?live-check=${NOW}`)));
});

test('a manual that publishes provenance.json instead of build.json is read from it', async () => {
  const world = releaseWorld();
  const provenance = { [REPO]: { revision: world.commits.get(REPO), version: '1.2.3', channel: 'stable' } };
  const ok = await releaseCheck(releaseWorld({ builds: { [REPO]: 404 }, provenance }));
  assert.deepEqual(ok.errors, []);
  const stale = { [REPO]: { revision: world.commits.get(REPO), version: '1.2.2' } };
  const old = await releaseCheck(releaseWorld({ builds: { [REPO]: 404 }, provenance: stale }));
  assert.match(old.errors.join('\n'), /provenance\.json version is 1\.2\.2, not the latest release v1\.2\.3/);
  const none = await releaseCheck(releaseWorld({ builds: { [REPO]: 404 } }));
  assert.deepEqual(none.errors, [`Living-Proof-Labs/${REPO}: https://docs.livingprooflabs.com/${REPO}/build.json returned HTTP 404, so the live version cannot be read`]);
});

test('configured known gaps link to issues in their own repositories', () => {
  for (const [repo, issue] of KNOWN_GAPS) {
    assert.match(issue, new RegExp(`^https://github\\.com/Living-Proof-Labs/${repo}/issues/[0-9]+$`));
  }
});

test('a configured gap is a note that links its issue, not a failure', async (t) => {
  const issue = `https://github.com/Living-Proof-Labs/${REPO}/issues/9999`;
  const previous = KNOWN_GAPS.get(REPO);
  KNOWN_GAPS.set(REPO, issue);
  t.after(() => {
    if (previous === undefined) KNOWN_GAPS.delete(REPO);
    else KNOWN_GAPS.set(REPO, previous);
  });

  const stale = { source_commit: sha(999), release_tag: 'v1.2.2' };
  const result = await releaseCheck(releaseWorld({ builds: { [REPO]: stale } }));
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.pending, []);
  assert.equal(result.known.length, 1);
  assert.ok(result.known[0].startsWith(`Living-Proof-Labs/${REPO}: `));
  assert.ok(result.known[0].endsWith(`(known gap, tracked in ${issue})`));
});

test('a stale evaluator-health manual fails after the deploy grace period', async () => {
  const repo = 'livingproof-evaluator-health';
  const stale = { source_commit: sha(999), release_tag: 'v1.2.2' };
  const result = await releaseCheck(releaseWorld({ builds: { [repo]: stale } }));
  assert.deepEqual(result.known, []);
  assert.deepEqual(result.pending, []);
  assert.equal(result.errors.length, 1);
  assert.ok(result.errors[0].startsWith(`Living-Proof-Labs/${repo}: `));
  assert.match(result.errors[0], /release_tag is v1\.2\.2, not the latest release v1\.2\.3/);
});

test('the scenario manual is no longer a known gap, so a version mismatch there fails', async () => {
  const repo = 'livingproof-evaluator-scenario';
  assert.ok(!KNOWN_GAPS.has(repo));
  const result = await releaseCheck(releaseWorld({ builds: { [repo]: { source_commit: sha(999), package_version: '1.2.3.dev2' } } }));
  assert.ok(result.errors.some((e) => e.startsWith(`Living-Proof-Labs/${repo}: `)), result.errors.join('\n'));
  assert.deepEqual(result.known, []);
});

test('collectPublishedPageRepos finds no retired or private repo links in current site.json pages', () => {
  const pageRepos = collectPublishedPageRepos(ROOT).map((entry) => entry.repo);
  for (const privateRepo of [
    'capability-verifier',
    'livingproof-capability-report',
    'verification-reports-action',
    'livingproof-verification',
    'unitree-foxglove-sdk',
    'example-fauna-sprout',
  ]) {
    assert.ok(!pageRepos.includes(privateRepo), `unexpected link to ${privateRepo}`);
  }
});

test('fails when a published page links to a private, internal, unreachable, or malformed repository', async () => {
  const dir = copyDocs();
  const visionPath = path.join(dir, 'docs/vision.md');
  writeFileSync(
    visionPath,
    readFileSync(visionPath, 'utf8')
      + '\n[private-ref](https://github.com/Living-Proof-Labs/capability-verifier/releases/tag/v1.16.3?foo=1#bar)\n'
      + '[missing-ref](https://github.com/Living-Proof-Labs/nonexistent-repo/issues/1)\n'
      + '[internal-ref](http://github.com/living-proof-labs/internal-repo.git)\n'
      + '<a href="https://github.com/Living-Proof-Labs/html-private-repo">private</a>\n',
  );
  const contributePath = path.join(dir, 'docs/contribute.md');
  writeFileSync(
    contributePath,
    readFileSync(contributePath, 'utf8')
      + '\n[malformed-ref](https://github.com/Living-Proof-Labs/malformed-repo)\n',
  );
  const calls = new Map();
  const fetchImpl = async (url) => {
    const repoMatch = url.match(/\/repos\/Living-Proof-Labs\/([^/]+)$/);
    if (repoMatch) {
      const repo = repoMatch[1];
      calls.set(repo, (calls.get(repo) || 0) + 1);
      if (repo === 'capability-verifier' || repo === 'html-private-repo') {
        return { ok: true, status: 200, json: async () => ({ name: repo, archived: true, private: true, visibility: 'private' }) };
      }
      if (repo === 'nonexistent-repo') {
        return { ok: false, status: 404 };
      }
      if (repo === 'internal-repo') {
        return { ok: true, status: 200, json: async () => ({ name: repo, archived: false, private: false, visibility: 'internal' }) };
      }
      if (repo === 'malformed-repo') {
        return { ok: true, status: 200, json: async () => null };
      }
      return { ok: true, status: 200, json: async () => ({ name: repo, archived: false, private: false, visibility: 'public' }) };
    }
    return { ok: true, status: 200 };
  };
  const result = await checkLiveManuals(dir, { fetchImpl, token: '' });
  assert.ok(result.pageRepos.includes('capability-verifier'));
  assert.ok(result.pageRepos.includes('html-private-repo'));
  assert.ok(result.pageRepos.includes('malformed-repo'));
  assert.ok(result.errors.some((e) => e.includes('Living-Proof-Labs/capability-verifier: linked from docs/vision.md:') && e.includes('not public')));
  assert.ok(result.errors.some((e) => e.includes('Living-Proof-Labs/nonexistent-repo: linked from docs/vision.md:') && e.includes('HTTP 404')));
  assert.ok(result.errors.some((e) => e.includes('Living-Proof-Labs/internal-repo: linked from docs/vision.md:') && e.includes('not public')));
  assert.ok(result.errors.some((e) => e.includes('Living-Proof-Labs/html-private-repo: linked from docs/vision.md:') && e.includes('not public')));
  assert.ok(result.errors.some((e) => e.includes('Living-Proof-Labs/malformed-repo: linked from docs/contribute.md:') && e.includes('malformed JSON')));
  assert.equal(calls.get('livingproof-common'), 1, 'directory entry is skipped in the published-page loop');
});

test('allows a published page link to a public archived repository outside the directory, while failing private directory entries', async () => {
  const dir = copyDocs();
  const visionPath = path.join(dir, 'docs/vision.md');
  writeFileSync(
    visionPath,
    readFileSync(visionPath, 'utf8') + '\n[public-archive](https://github.com/Living-Proof-Labs/public-archive)\n',
  );
  const fetchImpl = async (url) => {
    const repoMatch = url.match(/\/repos\/Living-Proof-Labs\/([^/]+)$/);
    if (repoMatch) {
      const repo = repoMatch[1];
      if (repo === 'public-archive') {
        return { ok: true, status: 200, json: async () => ({ name: repo, archived: true, private: false, visibility: 'public' }) };
      }
      if (repo === 'livingproof-common') {
        return { ok: true, status: 200, json: async () => ({ name: repo, archived: false, private: true, visibility: 'private' }) };
      }
      return { ok: true, status: 200, json: async () => ({ name: repo, archived: false, private: false, visibility: 'public' }) };
    }
    return { ok: true, status: 200 };
  };
  const result = await checkLiveManuals(dir, { fetchImpl, token: '' });
  assert.deepEqual(result.errors, ['Living-Proof-Labs/livingproof-common: repository is not public']);
});
