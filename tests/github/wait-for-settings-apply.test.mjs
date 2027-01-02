// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { describe } from 'node:test';
import { isSettingsApplyPath, main, shouldWaitForSettingsApply, waitForSettingsApply } from '../../tools/github/wait-for-settings-apply.mjs';

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const ZERO = '0'.repeat(40);
const REPO = 'Living-Proof-Labs/.github';
const TOKEN = 'ghs_secret_test_token_value';

function fakeExec(changedPaths, { fail = false } = {}) {
  return (cmd, args) => {
    assert.equal(cmd, 'git');
    if (args[0] === 'cat-file') {
      if (fail) throw new Error('missing commit');
      return '';
    }
    if (args[0] === '-c' && args[2] === 'diff') {
      assert.deepEqual(args, ['-c', 'core.quotepath=false', 'diff', '--no-renames', '--name-only', '-z', SHA_A, SHA_B]);
      if (fail) throw new Error('diff failed');
      return changedPaths.length ? `${changedPaths.join('\0')}\0` : '';
    }
    throw new Error(`Unexpected git command: ${args.join(' ')}`);
  };
}

function response(status, body, headerMap = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: key => headerMap[key.toLowerCase()] ?? null },
    async json() { return body; },
  };
}

describe('isSettingsApplyPath', () => {
  test('matches only apply-repository-settings.yml push trigger paths', () => {
    assert.equal(isSettingsApplyPath('config/github/repositories.json'), true);
    assert.equal(isSettingsApplyPath('config/github/nested/policy.json'), true);
    assert.equal(isSettingsApplyPath('.github/workflows/apply-repository-settings.yml'), true);
    assert.equal(isSettingsApplyPath('.github/workflows/verify.yml'), false);
    assert.equal(isSettingsApplyPath('config/other/file.json'), false);
    assert.equal(isSettingsApplyPath('docs/repository-operations.md'), false);
  });
});

describe('shouldWaitForSettingsApply', () => {
  test('skips non-push events without invoking git', () => {
    const execFile = () => { throw new Error('must not run git'); };
    for (const event of ['pull_request', 'merge_group', 'schedule', 'workflow_dispatch']) {
      assert.deepEqual(shouldWaitForSettingsApply({ event, beforeSha: SHA_A, headSha: SHA_B, execFile }), {
        wait: false,
        reason: 'not-push',
        matchedPaths: [],
      });
    }
  });

  test('skips push events that do not touch config/github/** or apply workflow', () => {
    assert.deepEqual(shouldWaitForSettingsApply({
      event: 'push',
      beforeSha: SHA_A,
      headSha: SHA_B,
      execFile: fakeExec(['README.md', 'docs/index.md']),
    }), { wait: false, reason: 'no-matching-paths', matchedPaths: [] });
  });

  test('waits when diff includes config/github/** or apply-repository-settings.yml', () => {
    assert.deepEqual(shouldWaitForSettingsApply({
      event: 'push',
      beforeSha: SHA_A,
      headSha: SHA_B,
      execFile: fakeExec(['README.md', 'config/github/repositories.json']),
    }), { wait: true, reason: 'matched-paths', matchedPaths: ['config/github/repositories.json'] });

    assert.deepEqual(shouldWaitForSettingsApply({
      event: 'push',
      beforeSha: SHA_A,
      headSha: SHA_B,
      execFile: fakeExec(['.github/workflows/apply-repository-settings.yml']),
    }), { wait: true, reason: 'matched-paths', matchedPaths: ['.github/workflows/apply-repository-settings.yml'] });
  });

  test('detects moves out of config/github/ and non-ASCII filenames in a real git repo', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'wait-settings-git-'));
    try {
      const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
      git('init');
      git('config', 'user.name', 'Test User');
      git('config', 'user.email', 'test@example.com');
      mkdirSync(path.join(dir, 'config/github'), { recursive: true });
      const original = path.join(dir, 'config/github/caf\u00e9.json');
      writeFileSync(original, '{}\n', 'utf8');
      git('add', '.');
      git('commit', '-m', 'add file');
      const beforeSha = git('rev-parse', 'HEAD');
      renameSync(original, path.join(dir, 'caf\u00e9.json'));
      git('add', '-A');
      git('commit', '-m', 'move out');
      const headSha = git('rev-parse', 'HEAD');
      assert.deepEqual(shouldWaitForSettingsApply({ event: 'push', beforeSha, headSha, cwd: dir }), {
        wait: true,
        reason: 'matched-paths',
        matchedPaths: ['config/github/caf\u00e9.json'],
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('falls back to API discovery when beforeSha is missing, zero, or unavailable', () => {
    for (const beforeSha of ['', undefined, ZERO, 'not-a-sha']) {
      assert.deepEqual(shouldWaitForSettingsApply({ event: 'push', beforeSha, headSha: SHA_B }), {
        wait: true,
        reason: 'unknown-before-sha',
        matchedPaths: [],
      });
    }
    assert.deepEqual(shouldWaitForSettingsApply({
      event: 'push',
      beforeSha: SHA_A,
      headSha: SHA_B,
      execFile: fakeExec([], { fail: true }),
    }), { wait: true, reason: 'unknown-before-sha', matchedPaths: [] });
  });
});

describe('waitForSettingsApply', () => {
  test('makes zero API calls when no matching paths changed', async () => {
    let calls = 0;
    const logs = [];
    const result = await waitForSettingsApply({
      repository: REPO,
      sha: SHA_B,
      event: 'push',
      beforeSha: SHA_A,
      token: TOKEN,
      execFile: fakeExec(['docs/index.md']),
      fetchImpl: async () => { calls++; throw new Error('must not fetch'); },
      log: line => logs.push(line),
    });
    assert.equal(calls, 0);
    assert.equal(result.waited, false);
    assert.equal(result.reason, 'no-matching-paths');
  });

  test('validates GITHUB_REPOSITORY and GH_TOKEN and redacts token in direct throws', async () => {
    await assert.rejects(() => waitForSettingsApply({
      repository: `invalid repo/${TOKEN}`,
      sha: SHA_B,
      event: 'push',
      beforeSha: SHA_A,
      token: TOKEN,
      execFile: fakeExec(['config/github/repositories.json']),
      fetchImpl: async () => { throw new Error('must not fetch'); },
    }), err => !err.message.includes(TOKEN) && err.message.includes('[redacted]'));

    await assert.rejects(() => waitForSettingsApply({
      repository: REPO,
      sha: SHA_B,
      event: 'push',
      beforeSha: SHA_A,
      token: '',
      execFile: fakeExec(['config/github/repositories.json']),
    }), /GH_TOKEN with actions: read is required/);
  });

  test('waits until all matching push runs on head_sha complete and writes summary', async () => {
    let now = 0;
    let poll = 0;
    const sleeps = [];
    const logs = [];
    const dir = mkdtempSync(path.join(tmpdir(), 'wait-settings-'));
    const summaryPath = path.join(dir, 'summary.md');
    try {
      const replies = [
        response(200, { workflow_runs: [] }),
        response(200, {
          workflow_runs: [
            { id: 101, head_sha: SHA_B, event: 'push', status: 'queued', conclusion: null, html_url: 'https://github.com/r/101' },
            { id: 102, head_sha: SHA_A, event: 'push', status: 'in_progress', conclusion: null, html_url: 'https://github.com/r/102' },
            { id: 103, head_sha: SHA_B, event: 'workflow_dispatch', status: 'in_progress', conclusion: null, html_url: 'https://github.com/r/103' },
          ],
        }),
        response(200, {
          workflow_runs: [
            { id: 101, head_sha: SHA_B, event: 'push', status: 'completed', conclusion: 'success', html_url: 'https://github.com/r/101' },
            { id: 104, head_sha: SHA_B, event: 'push', status: 'in_progress', conclusion: null, html_url: 'https://github.com/r/104' },
          ],
        }),
        response(200, {
          workflow_runs: [
            { id: 101, head_sha: SHA_B, event: 'push', status: 'completed', conclusion: 'success', html_url: 'https://github.com/r/101' },
            { id: 104, head_sha: SHA_B, event: 'push', status: 'completed', conclusion: 'success', html_url: 'https://github.com/r/104' },
          ],
        }),
      ];
      const result = await waitForSettingsApply({
        repository: REPO,
        sha: SHA_B,
        event: 'push',
        beforeSha: SHA_A,
        token: TOKEN,
        execFile: fakeExec(['config/github/repository-policy.json']),
        fetchImpl: async (url, init) => {
          assert.equal(url, `https://api.github.com/repos/${REPO}/actions/workflows/apply-repository-settings.yml/runs?event=push&head_sha=${SHA_B}&per_page=100`);
          assert.equal(init.headers.Authorization, `Bearer ${TOKEN}`);
          assert.equal(init.redirect, 'error');
          return replies[poll++];
        },
        nowImpl: () => now,
        sleepImpl: async ms => { sleeps.push(ms); now += ms; },
        pollIntervalMs: 15_000,
        matchedDiscoveryMs: 60_000,
        timeoutMs: 300_000,
        log: line => logs.push(line),
        summaryPath,
      });
      assert.equal(result.waited, true);
      assert.equal(result.reason, 'completed');
      assert.equal(result.runs.length, 2);
      assert.deepEqual(sleeps, [15_000, 15_000, 15_000]);
      const summary = readFileSync(summaryPath, 'utf8');
      assert.match(summary, /101 \(success/);
      assert.match(summary, /104 \(success/);
      assert.ok(!logs.join('\n').includes(TOKEN));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('times out cleanly without busy-looping if a previously observed run disappears', async () => {
    let now = 0;
    let calls = 0;
    const sleeps = [];
    const logs = [];
    await assert.rejects(() => waitForSettingsApply({
      repository: REPO,
      sha: SHA_B,
      event: 'push',
      beforeSha: SHA_A,
      token: TOKEN,
      execFile: fakeExec(['config/github/repositories.json']),
      fetchImpl: async () => {
        calls++;
        if (calls === 1) {
          return response(200, {
            workflow_runs: [{ id: 505, head_sha: SHA_B, event: 'push', status: 'in_progress', conclusion: null, html_url: 'https://github.com/r/505' }],
          });
        }
        return response(200, { workflow_runs: [] });
      },
      nowImpl: () => now,
      sleepImpl: async ms => { sleeps.push(ms); now += ms; },
      pollIntervalMs: 10_000,
      timeoutMs: 20_000,
      log: line => logs.push(line),
    }), /Timed out after 20s waiting for previously observed apply-repository-settings\.yml run.*no longer listed/);
    assert.equal(calls, 3);
    assert.deepEqual(sleeps, [10_000, 10_000]);
    assert.match(logs.join('\n'), /temporarily absent/);
  });

  test('warns and proceeds to strict audit when matching apply run ends without success', async () => {
    const logs = [];
    const result = await waitForSettingsApply({
      repository: REPO,
      sha: SHA_B,
      event: 'push',
      beforeSha: SHA_A,
      token: TOKEN,
      execFile: fakeExec(['config/github/repositories.json']),
      fetchImpl: async () => response(200, {
        workflow_runs: [{ id: 202, head_sha: SHA_B, event: 'push', status: 'completed', conclusion: 'failure', html_url: 'https://github.com/r/202' }],
      }),
      log: line => logs.push(line),
    });
    assert.equal(result.waited, true);
    assert.equal(result.runs[0].conclusion, 'failure');
    assert.match(logs.join('\n'), /::warning::apply-repository-settings\.yml finished without success/);
  });

  test('returns after discovery window with warning for matched paths and quietly for unknown beforeSha', async () => {
    for (const [beforeSha, shouldWarn] of [[SHA_A, true], [ZERO, false]]) {
      let now = 0;
      const logs = [];
      const result = await waitForSettingsApply({
        repository: REPO,
        sha: SHA_B,
        event: 'push',
        beforeSha,
        token: TOKEN,
        execFile: fakeExec(['config/github/repositories.json']),
        fetchImpl: async () => response(200, { workflow_runs: [] }),
        nowImpl: () => now,
        sleepImpl: async ms => { now += ms; },
        pollIntervalMs: 15_000,
        matchedDiscoveryMs: 30_000,
        unknownDiscoveryMs: 15_000,
        log: line => logs.push(line),
      });
      assert.equal(result.waited, false);
      assert.equal(result.reason, 'no-matching-run-found');
      assert.equal(logs.some(line => line.startsWith('::warning::')), shouldWarn);
    }
  });

  test('retries transient 5xx, 429, rate-limit 403, malformed 200, and network errors then succeeds', async () => {
    let now = 0;
    let attempt = 0;
    const logs = [];
    const result = await waitForSettingsApply({
      repository: REPO,
      sha: SHA_B,
      event: 'push',
      beforeSha: SHA_A,
      token: TOKEN,
      execFile: fakeExec(['config/github/repositories.json']),
      fetchImpl: async () => {
        attempt++;
        if (attempt === 1) return response(502, {});
        if (attempt === 2) return response(429, {});
        if (attempt === 3) return response(403, {}, { 'x-ratelimit-remaining': '0' });
        if (attempt === 4) return response(200, {});
        if (attempt === 5) throw new Error(`network blip with ${TOKEN}`);
        return response(200, {
          workflow_runs: [{ id: 303, head_sha: SHA_B, event: 'push', status: 'completed', conclusion: 'success', html_url: 'https://github.com/r/303' }],
        });
      },
      nowImpl: () => now,
      sleepImpl: async ms => { now += ms; },
      pollIntervalMs: 10_000,
      log: line => logs.push(line),
    });
    assert.equal(result.waited, true);
    assert.equal(attempt, 6);
    assert.ok(!logs.join('\n').includes(TOKEN), 'must redact token from transient error logs');
  });

  test('bounds transient retry exhaustion by timeoutMs for matched paths and unknownDiscoveryMs for unknown beforeSha', async () => {
    for (const [beforeSha, expectedTimeoutS] of [[SHA_A, 30], [ZERO, 15]]) {
      let now = 0;
      await assert.rejects(() => waitForSettingsApply({
        repository: REPO,
        sha: SHA_B,
        event: 'push',
        beforeSha,
        token: TOKEN,
        execFile: fakeExec(['config/github/repositories.json']),
        fetchImpl: async () => { throw new Error(`timeout error ${TOKEN}`); },
        nowImpl: () => now,
        sleepImpl: async ms => { now += ms; },
        pollIntervalMs: 10_000,
        unknownDiscoveryMs: 15_000,
        timeoutMs: 30_000,
        log: () => {},
      }), err => !err.message.includes(TOKEN) && new RegExp(`Timed out after ${expectedTimeoutS}s while polling`).test(err.message));
    }
  });

  test('fails clearly on 401/403/404/422 and on timeout while run stays incomplete', async () => {
    for (const status of [401, 403, 404, 422]) {
      await assert.rejects(() => waitForSettingsApply({
        repository: REPO,
        sha: SHA_B,
        event: 'push',
        beforeSha: SHA_A,
        token: TOKEN,
        execFile: fakeExec(['config/github/repositories.json']),
        fetchImpl: async () => response(status, {}),
        log: () => {},
      }), new RegExp(`HTTP ${status}`));
    }
    let now = 0;
    await assert.rejects(() => waitForSettingsApply({
      repository: REPO,
      sha: SHA_B,
      event: 'push',
      beforeSha: SHA_A,
      token: TOKEN,
      execFile: fakeExec(['config/github/repositories.json']),
      fetchImpl: async () => response(200, {
        workflow_runs: [{ id: 404, head_sha: SHA_B, event: 'push', status: 'in_progress', conclusion: null, html_url: 'https://github.com/r/404' }],
      }),
      nowImpl: () => now,
      sleepImpl: async ms => { now += ms; },
      pollIntervalMs: 10_000,
      timeoutMs: 20_000,
      log: () => {},
    }), /Timed out after 20s waiting for apply-repository-settings\.yml.*404/);
  });

  test('CLI supports --help, rejects unknown options, and redacts token on errors', async () => {
    let out = '';
    let err = '';
    const io = { stdout: { write: s => { out += s; } }, stderr: { write: s => { err += s; } } };
    assert.equal(await main(['--help'], { env: {}, io }), 0);
    assert.match(out, /Usage: node tools\/github\/wait-for-settings-apply\.mjs/);
    assert.equal(await main(['--unknown'], { env: { GH_TOKEN: TOKEN }, io }), 1);
    assert.match(err, /Unknown option: --unknown/);
    err = '';
    assert.equal(await main([], { env: { GH_TOKEN: TOKEN, GITHUB_EVENT_NAME: 'push', GITHUB_SHA: TOKEN }, io }), 1);
    assert.ok(!err.includes(TOKEN));
    assert.match(err, /\[redacted\]/);
  });
});
