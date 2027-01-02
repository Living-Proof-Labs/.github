// SPDX-License-Identifier: Apache-2.0
// The release job may publish only a push to main whose complete verification passed on that commit.
// These checks read the real workflow and run the real verification gate; nothing here publishes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { verifyResults, verificationJobs } from '../../tools/github/verification-gate.mjs';

const read = path => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const verify = read('.github/workflows/verify.yml');
const workflowFiles = readdirSync(new URL('../../.github/workflows/', import.meta.url)).filter(f => /\.ya?ml$/.test(f));

function jobBlock(text, job) {
  const start = text.search(new RegExp(`^  ${job}:\\s*$`, 'm'));
  assert.ok(start >= 0, `job ${job} not found`);
  const after = text.indexOf('\n', start) + 1;
  const next = text.slice(after).match(/^  [A-Za-z0-9_-]+:\s*$/m);
  return text.slice(start, next ? after + next.index : text.length);
}
const jobNames = text => [...text.matchAll(/^  ([A-Za-z0-9_-]+):\s*$/gm)].map(m => m[1])
  .filter(name => text.indexOf(`\n  ${name}:`) > text.indexOf('\njobs:'));
const scalar = (block, key) => block.match(new RegExp(`^    ${key}:[ \\t]*(.*)$`, 'm'))?.[1].trim();
const mapping = (block, key, indent = 4) => {
  const pad = ' '.repeat(indent), inner = ' '.repeat(indent + 2);
  const found = block.match(new RegExp(`^${pad}${key}:\\s*\\n((?:${inner}\\S.*\\n?)*)`, 'm'));
  return Object.fromEntries([...(found?.[1] ?? '').matchAll(new RegExp(`^${inner}([\\w-]+):\\s*(.*)$`, 'gm'))].map(m => [m[1], m[2].trim()]));
};
const release = jobBlock(verify, 'release');
const gate = jobBlock(verify, 'verification-gate');
const stripComments = text => text.replace(/^\s*#.*$/gm, '');

// Evaluates only the expression shape this workflow may use: == and != against string literals, joined by && or ||.
function evaluate(expression, context) {
  const value = term => {
    if (term.trim() === 'always()') return true;
    if (term.trim() === '!cancelled()') return !context.cancelled;
    const gate = term.trim().match(/^needs\.verification-gate\.result\s*(==|!=)\s*'([^']*)'$/);
    if (gate) return (context.gate === gate[2]) === (gate[1] === '==');
    const m = term.trim().match(/^(github\.[a-z_]+)\s*(==|!=)\s*'([^']*)'$/);
    assert.ok(m, `unsupported condition term: ${term}`);
    const equal = context[m[1].replace('github.', '')] === m[3];
    return m[2] === '==' ? equal : !equal;
  };
  return expression.split('||').some(group => group.split('&&').every(value));
}
const condition = scalar(release, 'if').replace(/^\$\{\{\s*|\s*\}\}$/g, ''); // an expression starting with `!` must be written as ${{ ... }}: a bare `!` is a YAML tag
const events = ['pull_request', 'merge_group', 'schedule', 'workflow_dispatch', 'push'];
const refs = ['refs/heads/main', 'refs/heads/topic', 'refs/pull/1/merge', 'refs/heads/gh-readonly-queue/main/pr-1-abc'];
const goodNeeds = (event, imageChanged = 'true') => Object.fromEntries(verificationJobs.map(job => {
  const prLike = event === 'pull_request' || event === 'merge_group';
  const skipped = (job === 'pypi-reconcile' && event !== 'push')
    || (job === 'browser-development' && imageChanged !== 'true')
    || (job === 'trusted-repository-settings' && prLike)
    || (job === 'repository-settings' && !prLike);
  return [job, { result: skipped ? 'skipped' : 'success' }];
}));
const gatePasses = (needs, event, imageChanged = 'true') => {
  try { verifyResults(needs, event, { imageChanged }); return true; } catch { return false; }
};
// The condition names !cancelled(), so the gate result is read explicitly from needs.
// The ancestry rule (a skipped job anywhere upstream skips a job with no status function) is simulated in release-job-graph.test.mjs.
const releaseRuns = (event, ref, needs, imageChanged = 'true') =>
  evaluate(condition, { event_name: event, ref, gate: gatePasses(needs, event, imageChanged) ? 'success' : 'failure' });

test('release waits for the verification gate and nothing else', () => {
  assert.match(release, /^    needs: verification-gate\s*$/m);
  assert.equal(scalar(release, 'needs'), 'verification-gate');
});

test('release condition is exactly a push to main whose gate result is success', () => {
  assert.equal(condition, "!cancelled() && needs.verification-gate.result == 'success' && github.event_name == 'push' && github.ref == 'refs/heads/main'");
  assert.doesNotMatch(condition, /always\(|failure\(|success\(/, '!cancelled() is the only status function allowed, with the explicit gate result');
});

test('the gate stays an unconditional aggregate of exactly the verification jobs and is not downstream of release', () => {
  assert.equal(scalar(gate, 'if'), 'always()');
  const needs = scalar(gate, 'needs').match(/^\[(.*)\]$/)?.[1].split(',').map(s => s.trim());
  assert.deepEqual([...needs].sort(), [...verificationJobs].sort());
  assert.ok(!needs.includes('release'));
  assert.match(gate, /run: node tools\/github\/verification-gate\.mjs/);
  assert.match(gate, /VERIFICATION_NEEDS: \$\{\{ toJSON\(needs\) \}\}/);
  assert.match(gate, /VERIFICATION_EVENT: \$\{\{ github\.event_name \}\}/);
  assert.match(gate, /BROWSER_IMAGE_CHANGED: \$\{\{ needs\.browser-development-changes\.outputs\.changed \}\}/);
});

test('only a push to main with a passing gate runs the release job', () => {
  for (const event of events) for (const ref of refs) {
    const expected = event === 'push' && ref === 'refs/heads/main';
    for (const imageChanged of ['true', 'false']) {
      assert.equal(releaseRuns(event, ref, goodNeeds(event, imageChanged), imageChanged), expected, `${event} ${ref} imageChanged=${imageChanged}`);
    }
  }
});

test('pull requests, merge queue runs, schedules and manual runs never publish', () => {
  for (const event of ['pull_request', 'merge_group', 'schedule', 'workflow_dispatch']) {
    for (const ref of refs) assert.equal(releaseRuns(event, ref, goodNeeds(event)), false, `${event} ${ref}`);
  }
  const on = verify.slice(verify.indexOf('\non:'), verify.indexOf('\npermissions:'));
  assert.doesNotMatch(on, /pull_request_target/);
  assert.match(on, /^  push:\n    branches: \[main\]$/m);
});

test('a failed, cancelled or skipped verification job fails the gate, so the release is skipped', () => {
  for (const job of verificationJobs) for (const result of ['failure', 'cancelled', 'skipped', 'neutral', undefined]) {
    const needs = goodNeeds('push', 'true');
    if (result === undefined) delete needs[job]; else needs[job] = { result };
    if (result === 'skipped' && job === 'repository-settings') continue; // expected to be skipped on a push
    assert.equal(releaseRuns('push', 'refs/heads/main', needs, 'true'), false, `${job}: ${result ?? 'missing'}`);
  }
  const unskippedImage = goodNeeds('push', 'false');
  unskippedImage['browser-development'] = { result: 'success' };
  assert.equal(releaseRuns('push', 'refs/heads/main', unskippedImage, 'false'), false, 'browser-development must be skipped when image did not change');
  assert.equal(releaseRuns('push', 'refs/heads/main', { ...goodNeeds('push'), extra: { result: 'success' } }), false);
  assert.equal(releaseRuns('push', 'refs/heads/main', goodNeeds('push')), true);
  assert.equal(releaseRuns('push', 'refs/heads/main', goodNeeds('push', 'false'), 'false'), true);
  const strict = goodNeeds('push');
  strict['trusted-repository-settings'] = { result: 'skipped' };
  assert.equal(releaseRuns('push', 'refs/heads/main', strict), false, 'the strict settings audit is required on a push');
});

test('release calls the shared workflow at one published tag and passes only draft-release state', () => {
  const uses = scalar(release, 'uses');
  const tagMatch = uses.match(/^Living-Proof-Labs\/release-action\/\.github\/workflows\/semantic-release\.yml@(v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*))$/);
  assert.ok(tagMatch, `unexpected release uses: ${uses}`);
  assert.deepEqual(mapping(release, 'with'), {
    'draft-release': "${{ needs.verification-gate.outputs.image-changed == 'true' }}",
  });
  for (const key of ['secrets', 'environment', 'runs-on', 'steps', 'continue-on-error', 'strategy']) {
    assert.equal(new RegExp(`^    ${key}:`, 'm').test(release), false, `release must not set ${key}`);
  }
  assert.doesNotMatch(release, /inherit|expected-version|expected-commit/);
  const publishImage = jobBlock(verify, 'publish-browser-development');
  const verifyImage = jobBlock(verify, 'verify-browser-development');
  const publishImageRelease = jobBlock(verify, 'publish-browser-development-release');
  assert.match(
    publishImageRelease,
    new RegExp(`Living-Proof-Labs/release-action/\\.github/actions/publish-draft-release@${tagMatch[1].replace(/\./g, '\\.')}`),
    'publish-draft-release action must match semantic-release workflow tag',
  );
  assert.match(publishImageRelease, /needs: \[verification-gate, release, publish-browser-development, verify-browser-development\]/);
  assert.match(publishImage, /concurrency:\n {6}group: publish-browser-development\n {6}cancel-in-progress: false/);
  assert.match(publishImageRelease, /concurrency:\n {6}group: publish-browser-development\n {6}cancel-in-progress: false/);
  assert.match(verifyImage, /docker logout ghcr\.io/);
  assert.doesNotMatch(stripComments(publishImage), /\b(environment|secrets\.)\b/);
  assert.doesNotMatch(stripComments(publishImageRelease), /\b(environment|secrets\.)\b/);
});

test('only release and publish-browser-development-release may write contents and workflow default stays read-only', () => {
  assert.deepEqual(mapping(release, 'permissions'), { contents: 'write' });
  const publishImage = jobBlock(verify, 'publish-browser-development');
  const publishImageRelease = jobBlock(verify, 'publish-browser-development-release');
  assert.deepEqual(mapping(publishImage, 'permissions'), { contents: 'read', packages: 'write' });
  assert.deepEqual(mapping(publishImageRelease, 'permissions'), { contents: 'write' });
  assert.match(verify, /^permissions:\n  contents: read\njobs:/m);
  for (const job of jobNames(verify).filter(name => name !== 'release' && name !== 'publish-browser-development-release')) {
    const perms = mapping(jobBlock(verify, job), 'permissions');
    assert.notEqual(perms.contents, 'write', `${job} must not write contents`);
    if (job !== 'publish-browser-development') {
      assert.notEqual(perms.packages, 'write', `${job} must not write packages`);
    }
  }
});

test('only the shared engine tags or publishes; no other workflow reacts to a release or a tag', () => {
  for (const file of workflowFiles) {
    const text = stripComments(read(`.github/workflows/${file}`));
    assert.doesNotMatch(text, /\bgit\s+(tag|push)\b|gh\s+release\b|gh\s+api[^\n]*(releases|git\/refs)|softprops|create-release/, `${file} must not tag or publish itself`);
    const on = text.slice(text.indexOf('\non:'), text.indexOf('\njobs:'));
    assert.doesNotMatch(on, /^\s+(release|create):/m, `${file} must not trigger on release or create events`);
    assert.doesNotMatch(on, /^\s+tags(-ignore)?:/m, `${file} must not trigger on tags`);
    if (file !== 'verify.yml') assert.doesNotMatch(text, /semantic-release/, `${file} must not call the release engine`);
  }
});

test('publishing a release cannot reach the settings apply or any approval environment', () => {
  const apply = stripComments(read('.github/workflows/apply-repository-settings.yml'));
  const applyOn = apply.slice(apply.indexOf('\non:'), apply.indexOf('\npermissions:'));
  assert.match(applyOn, /^on:\n  push:\n    branches: \[main\]\n    paths:\n      - 'config\/github\/\*\*'\n      - '\.github\/workflows\/apply-repository-settings\.yml'\n  workflow_dispatch:/m);
  assert.doesNotMatch(applyOn, /\n  (pull_request|pull_request_target|merge_group|release|create|workflow_run|workflow_call|schedule):/);
  assert.doesNotMatch(applyOn, /^\s+tags(-ignore)?:/m);
  assert.doesNotMatch(stripComments(release), /environment|secrets|token/i);
  assert.doesNotMatch(stripComments(verify), /workflow_run|workflow_call:/);
});

test('RELEASING.md states the version identity and that a release applies nothing and approves nothing', () => {
  const doc = read('RELEASING.md');
  for (const heading of ['## What a version identifies', '## What publishing does not do', '## How a release is cut', '### First release', '## Pinning a release from the documentation publisher']) {
    assert.ok(doc.includes(`\n${heading}\n`), heading);
  }
  const identifies = doc.slice(doc.indexOf('## What a version identifies'), doc.indexOf('## What publishing does not do'));
  for (const word of ['Policy', 'Tools', 'Documentation source', 'does **not** identify', 'live state']) assert.ok(identifies.includes(word), word);
  assert.match(doc, /does not run `apply-repository-settings`/);
  assert.match(doc, /implies no environment approval/);
  assert.match(doc, /no secrets, no\s+environment/);
  assert.match(doc, /Published tags are not retargeted/);
  assert.match(doc, /documentation-only, no-automated-release exception/);
  assert.match(read('README.md'), /\]\(RELEASING\.md\)/, 'README links the release guide');
});

test('PRs and main pushes validate live directory links; scheduled runs check deployed manual freshness informationally', () => {
  const directory = jobBlock(verify, 'verify');
  const dry = directory.match(/if: (.+)\n        run: task docs:check:live -- --directory-only\n/)?.[1];
  const full = directory.match(/if: (.+)\n        continue-on-error: true\n        run: task docs:check:live\n/)?.[1];
  assert.ok(dry && full);
  for (const event_name of events) {
    const scheduled = event_name === 'schedule';
    assert.equal(evaluate(dry, { event_name }), !scheduled);
    assert.equal(evaluate(full, { event_name }), scheduled);
  }
  assert.match(read('Taskfile.yml'), /node tools\/docs\/check-live-manuals\.mjs \{\{\.CLI_ARGS\}\}/);
});
