// SPDX-License-Identifier: Apache-2.0
// The Renovate dashboard check sends the token only as a Bearer header to the
// GitHub API base, makes only read (GET) requests, and never puts the token in
// what it reports (.github#208).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { checkRenovateDashboards } from '../../tools/github/check-renovate-dashboards.mjs';

const API = 'https://api.github.test';
const TOKEN = 'test-token-value-0123456789';

function inventory(repositories) {
  const dir = mkdtempSync(path.join(tmpdir(), 'org-renovate-token-'));
  mkdirSync(path.join(dir, 'config/github'), { recursive: true });
  writeFileSync(path.join(dir, 'config/github/repositories.json'), JSON.stringify({ schema_version: 1, owner: 'Living-Proof-Labs', repositories }));
  return dir;
}

test('the token goes only to the API base as a Bearer header, every request is a GET, and no report line contains it', async () => {
  const requests = [];
  const fetchImpl = async (url, init = {}) => {
    requests.push({ url, init });
    if (url.includes('/thrower/')) throw new Error(`connect failed for ${url}`);
    if (url.includes('/denied/')) return { ok: false, status: 403, json: async () => ({}) };
    if (url.endsWith('/contents/renovate.json')) return { ok: true, status: 200, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => [] };
  };
  const result = await checkRenovateDashboards(inventory(['empty', 'denied', 'thrower']), { fetchImpl, token: TOKEN, apiBase: API, now: Date.now() });
  assert.equal(result.errors.length, 3);
  assert.ok(requests.length > 0);
  for (const { url, init } of requests) {
    assert.ok(url.startsWith(`${API}/repos/Living-Proof-Labs/`), url);
    assert.ok(!url.includes(TOKEN), url);
    assert.ok(init.method === undefined || init.method === 'GET', `${url} ${init.method}`);
    assert.equal(init.headers.Authorization, `Bearer ${TOKEN}`);
  }
  const reported = JSON.stringify(result);
  assert.ok(!reported.includes(TOKEN), 'the token is not in any reported line');
});

test('with no token no Authorization header is sent', async () => {
  const seen = [];
  const fetchImpl = async (url, init = {}) => {
    seen.push(init.headers);
    return { ok: false, status: 404, json: async () => ({}) };
  };
  await checkRenovateDashboards(inventory(['plain']), { fetchImpl, token: '', apiBase: API, now: Date.now() });
  assert.ok(seen.length && seen.every((headers) => !('Authorization' in headers)));
});
