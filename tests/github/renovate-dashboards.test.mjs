// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { checkRenovateDashboards } from '../../tools/github/check-renovate-dashboards.mjs';

const NOW = Date.parse('2026-11-30T09:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const API = 'https://api.github.test';

function inventory(repositories) {
  const dir = mkdtempSync(path.join(tmpdir(), 'org-renovate-dashboards-'));
  mkdirSync(path.join(dir, 'config/github'), { recursive: true });
  writeFileSync(
    path.join(dir, 'config/github/repositories.json'),
    JSON.stringify({ schema_version: 1, owner: 'Living-Proof-Labs', repositories }),
  );
  return dir;
}

function dashboard(updatedAt, extra = {}) {
  return { number: 1, title: 'Dependency Dashboard', user: { login: 'renovate[bot]' }, updated_at: updatedAt, ...extra };
}

// repos: name -> { renovate: boolean, issues: [...] | number (HTTP status) }
function mockFetch(repos) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    const match = url.match(/\/repos\/Living-Proof-Labs\/([^/]+)\/(contents\/renovate\.json|issues\?.*)$/);
    assert.ok(match, `unexpected request ${url}`);
    const repo = repos[match[1]];
    if (match[2].startsWith('contents/')) return { ok: repo.renovate, status: repo.renovate ? 200 : 404, json: async () => ({}) };
    if (typeof repo.issues === 'number') return { ok: false, status: repo.issues, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => repo.issues };
  };
  return { fetchImpl, calls };
}

const run = (repos, options = {}) => {
  const root = inventory(Object.keys(repos));
  const { fetchImpl, calls } = mockFetch(repos);
  return checkRenovateDashboards(root, { fetchImpl, token: '', apiBase: API, now: NOW, ...options }).then((result) => ({ result, calls }));
};

test('a repository with renovate.json and a dashboard updated in the last 7 days is covered', async () => {
  const { result, calls } = await run({ covered: { renovate: true, issues: [dashboard(new Date(NOW - 2 * DAY).toISOString())] } });
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.covered, ['covered']);
  assert.ok(calls.some((url) => url.includes('/repos/Living-Proof-Labs/covered/issues?') && url.includes('state=open') && url.includes('creator=renovate%5Bbot%5D')));
});

test('a repository with renovate.json and no open Renovate dashboard fails, naming it', async () => {
  const { result } = await run({
    'verification-reports-action': {
      renovate: true,
      issues: [
        { number: 3, title: 'Dependency Dashboard', user: { login: 'someone' }, updated_at: new Date(NOW).toISOString() },
        dashboard(new Date(NOW).toISOString(), { pull_request: { url: 'x' } }),
      ],
    },
  });
  assert.deepEqual(result.covered, []);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], /^Living-Proof-Labs\/verification-reports-action: no open Renovate Dependency Dashboard issue/);
});

test('a repository whose dashboard was last updated more than 7 days ago fails, naming it', async () => {
  const { result } = await run({ stale: { renovate: true, issues: [dashboard(new Date(NOW - 8 * DAY).toISOString())] } });
  assert.deepEqual(result.covered, []);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], /^Living-Proof-Labs\/stale: Renovate Dependency Dashboard #1 was last updated 2026-11-22T09:00:00\.000Z, more than 7 days ago/);
});

test('every failing repository is named, repositories without renovate.json are skipped, and API errors fail', async () => {
  const { result, calls } = await run({
    ok: { renovate: true, issues: [dashboard(new Date(NOW).toISOString())] },
    plain: { renovate: false, issues: [] },
    missing: { renovate: true, issues: [] },
    broken: { renovate: true, issues: 403 },
  });
  assert.deepEqual(result.covered, ['ok']);
  assert.deepEqual(result.skipped, ['plain']);
  assert.ok(!calls.some((url) => url.includes('/plain/issues')));
  assert.equal(result.errors.length, 2);
  assert.match(result.errors[0], /^Living-Proof-Labs\/missing: no open Renovate Dependency Dashboard/);
  assert.match(result.errors[1], /^Living-Proof-Labs\/broken: issue lookup returned HTTP 403/);
});

test('Verify runs the dashboard check on schedule and manual dispatch with the workflow token', () => {
  const verify = readFileSync(new URL('../../.github/workflows/verify.yml', import.meta.url), 'utf8');
  const step = verify.match(/ {6}- name: Check Renovate Dependency Dashboards[\s\S]*?(?=\n {6}- |\n {2}[a-z])/);
  assert.ok(step, 'verify.yml has a Renovate dashboard step');
  assert.match(step[0], /run: task renovate:check:live/);
  assert.match(step[0], /if: github\.event_name == 'schedule' \|\| github\.event_name == 'workflow_dispatch'/);
  assert.match(step[0], /GH_TOKEN: \$\{\{ github\.token \}\}/);
  const taskfile = readFileSync(new URL('../../Taskfile.yml', import.meta.url), 'utf8');
  assert.match(taskfile, /renovate:check:live:[\s\S]*?node tools\/github\/check-renovate-dashboards\.mjs/);
});
