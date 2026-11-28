// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  CheckError, checkAssets, checkBump, checkManual, checkRelease, commitLevel, expandTemplate, gitMessages,
  manualOrSuperseded, newer, parseArgs, peelTag, pollManual, previousVersion, run,
} from '../../tools/release/post-release-check.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const COMMIT = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);

// Semantic-release bump rules.
for (const [messages, previous, version] of [
  [['fix: a'], '3.22.0', '3.22.1'],
  [['docs: a', 'ci: b'], '3.22.0', '3.22.1'],
  [['refactor(x): a'], '3.22.0', '3.22.1'],
  [['fix: a', 'feat: b'], '3.22.0', '3.23.0'],
  [['feat!: a'], '3.22.0', '4.0.0'],
  [['fix: a\n\nBREAKING CHANGE: b'], '3.22.0', '4.0.0'],
]) {
  test(`the version ${version} matches ${JSON.stringify(messages)}`, () => {
    assert.match(checkBump(version, previous, messages), /bump of 3\.22\.0/);
  });
}

for (const [messages, version] of [
  [['fix: a'], '3.23.0'],
  [['feat: a'], '3.22.1'],
  [['fix: a'], '4.0.0'],
]) {
  test(`a version that does not match ${JSON.stringify(messages)} is refused`, () => {
    assert.throws(() => checkBump(version, '3.22.0', messages), /bump of 3\.22\.0/);
  });
}

for (const messages of [[], ['Merge pull request #1'], ['wip: x'], ['Feat: x']]) {
  test(`a release with no releasing commit is refused: ${JSON.stringify(messages)}`, () => {
    assert.throws(() => checkBump('3.22.1', '3.22.0', messages), /no commit/);
  });
}

for (const version of ['v3.22.0', '3.22', '3.22.0-rc.1', '03.1.0']) {
  test(`only stable versions are accepted: ${version}`, () => {
    assert.throws(() => checkBump(version, '3.22.0', ['fix: a']), /stable semantic version/);
  });
}

test('newer compares numerically, not as text', () => {
  assert.equal(newer('v3.10.0', '3.9.0'), true);
  assert.equal(newer('v3.9.0', '3.10.0'), false);
  assert.equal(newer('v3.9.0', '3.9.0'), false);
  assert.equal(newer('nightly', '3.9.0'), false);
  assert.equal(commitLevel('feat(scope)!: x'), 'major');
});

// A real repository: previous tag and the commits since it.
function repository() {
  const dir = mkdtempSync(path.join(tmpdir(), 'post-release-git-'));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  const commit = (message) => { git('commit', '-q', '--allow-empty', '-m', message); return git('rev-parse', 'HEAD'); };
  commit('feat: first');
  git('tag', 'v1.9.0');
  commit('fix: second');
  git('tag', 'v1.10.0');
  commit('docs: third');
  const head = commit('feat: fourth\n\nBody text');
  return { dir, head };
}

test('the previous release tag and the commits since it come from git history', () => {
  const { dir, head } = repository();
  assert.equal(previousVersion('1.11.0', head, dir), '1.10.0');
  assert.deepEqual(gitMessages('1.10.0', head, dir), ['feat: fourth\n\nBody text', 'docs: third']);
});

// The GitHub API.
function fakeApi(changes = {}) {
  const base = {
    [`git/ref/tags/v3.22.0`]: { ref: 'refs/tags/v3.22.0', object: { type: 'commit', sha: COMMIT } },
    [`releases/tags/v3.22.0`]: { tag_name: 'v3.22.0', draft: false, prerelease: false, published_at: '2026-11-28T00:00:00Z', assets: [] },
    'releases/latest': { tag_name: 'v3.22.0' },
    'branches/main': { commit: { sha: COMMIT } },
    ...changes,
  };
  return async (apiPath) => {
    if (!(apiPath in base)) throw new CheckError(`unexpected ${apiPath}`);
    return base[apiPath];
  };
}

test('a published stable Latest release at the released commit passes', async () => {
  const release = await checkRelease(fakeApi(), '3.22.0', COMMIT);
  assert.equal(release.tag_name, 'v3.22.0');
});

test('an annotated tag is peeled to its commit', async () => {
  const api = fakeApi({
    'git/ref/tags/v3.22.0': { ref: 'refs/tags/v3.22.0', object: { type: 'tag', sha: 't1' } },
    'git/tags/t1': { object: { type: 'commit', sha: COMMIT } },
  });
  assert.equal(await peelTag(api, 'v3.22.0'), COMMIT);
});

for (const [name, changes, message] of [
  ['a tag at another commit', { 'git/ref/tags/v3.22.0': { ref: 'refs/tags/v3.22.0', object: { type: 'commit', sha: OTHER } } }, /not the released commit/],
  ['a release that is not Latest', { 'releases/latest': { tag_name: 'v3.21.9' } }, /Latest release is "v3.21.9"/],
  ['a draft', { 'releases/tags/v3.22.0': { tag_name: 'v3.22.0', draft: true, prerelease: false, published_at: 'x' } }, /still a draft/],
  ['a pre-release', { 'releases/tags/v3.22.0': { tag_name: 'v3.22.0', draft: false, prerelease: true, published_at: 'x' } }, /pre-release/],
  ['an unpublished release', { 'releases/tags/v3.22.0': { tag_name: 'v3.22.0', draft: false, prerelease: false, published_at: null } }, /no publication time/],
]) {
  test(`${name} is refused`, async () => {
    await assert.rejects(checkRelease(fakeApi(changes), '3.22.0', COMMIT), message);
  });
}

test('a later release may already be Latest', async () => {
  await checkRelease(fakeApi({ 'releases/latest': { tag_name: 'v3.22.1' } }), '3.22.0', COMMIT);
});

// Assets and checksums.
const digest = (data) => createHash('sha256').update(data).digest('hex');
const sums = (files) => Object.entries(files).map(([name, data]) => `${digest(data)}  ${name}\n`).join('');

function releaseDirectory() {
  const dir = mkdtempSync(path.join(tmpdir(), 'post-release-assets-'));
  const reports = { 'report.html': 'html', 'report.json': 'json' };
  const bundles = { 'bundle-one.zip': 'one', 'bundle-two.zip': 'two', 'CATALOG.md': 'catalog' };
  for (const [name, data] of Object.entries({ ...reports, ...bundles })) writeFileSync(path.join(dir, name), data);
  writeFileSync(path.join(dir, 'SHA256SUMS'), sums(reports));
  writeFileSync(path.join(dir, 'BUNDLE-SHA256SUMS'), sums(bundles));
  return dir;
}
const githubRelease = (dir) => ({
  assets: ['report.html', 'report.json', 'bundle-one.zip', 'bundle-two.zip', 'CATALOG.md', 'SHA256SUMS', 'BUNDLE-SHA256SUMS'].map((name) => ({
    name, digest: `sha256:${digest(readFileSync(path.join(dir, name)))}`,
  })),
});

test('matching checksums across both checksum files pass', () => {
  const dir = releaseDirectory();
  assert.deepEqual(checkAssets(dir, githubRelease(dir)), ['BUNDLE-SHA256SUMS: 3 of 3 OK', 'SHA256SUMS: 2 of 2 OK']);
});

test('a changed asset is refused', () => {
  const dir = releaseDirectory();
  writeFileSync(path.join(dir, 'bundle-two.zip'), 'tampered');
  assert.throws(() => checkAssets(dir), /bundle-two.zip does not match/);
});

test('an asset missing from every checksum file is refused', () => {
  const dir = releaseDirectory();
  writeFileSync(path.join(dir, 'extra.deb'), 'x');
  assert.throws(() => checkAssets(dir), /missing from the checksum files: extra.deb/);
});

test('a listed file that was not released is refused', () => {
  const dir = releaseDirectory();
  writeFileSync(path.join(dir, 'SHA256SUMS'), `${'0'.repeat(64)}  gone.zip\n`);
  assert.throws(() => checkAssets(dir), /lists gone.zip/);
});

test('a duplicate line is refused', () => {
  const dir = releaseDirectory();
  writeFileSync(path.join(dir, 'SHA256SUMS'), sums({ 'report.html': 'html' }).repeat(2) + sums({ 'report.json': 'json' }));
  assert.throws(() => checkAssets(dir), /more than once: report.html/);
});

for (const line of ['garbage\n', `${'0'.repeat(64)} \n`, `${'A'.repeat(64)}  x\n`]) {
  test(`a malformed checksum line is refused: ${JSON.stringify(line)}`, () => {
    const dir = releaseDirectory();
    writeFileSync(path.join(dir, 'BUNDLE-SHA256SUMS'), line);
    assert.throws(() => checkAssets(dir), /BUNDLE-SHA256SUMS line 1/);
  });
}

test('a missing or empty checksum file is refused', () => {
  const dir = releaseDirectory();
  writeFileSync(path.join(dir, 'BUNDLE-SHA256SUMS'), '');
  assert.throws(() => checkAssets(dir), /BUNDLE-SHA256SUMS is empty/);
  const bare = mkdtempSync(path.join(tmpdir(), 'post-release-bare-'));
  writeFileSync(path.join(bare, 'report.html'), 'html');
  assert.throws(() => checkAssets(bare), /no SHA256SUMS/);
});

test("GitHub's asset digest must match the download", () => {
  const dir = releaseDirectory();
  const release = githubRelease(dir);
  release.assets[0].digest = `sha256:${'1'.repeat(64)}`;
  assert.throws(() => checkAssets(dir, release), /GitHub's digest for report.html/);
});

test('every release asset must be downloaded and counted', () => {
  const dir = releaseDirectory();
  const release = githubRelease(dir);
  release.assets.push({ name: 'late.deb' });
  assert.throws(() => checkAssets(dir, release), /late.deb was not downloaded/);
});

// The live site.
const record = { version: '3.22.0', release_tag: 'v3.22.0', source_commit: COMMIT, content: { commit: OTHER } };
const site = (changes = {}, page = '<footer>Docs: v3.22.0</footer>') => async (url) => (url.endsWith('build.json') ? JSON.stringify({ ...record, ...changes }) : page);
const expectation = { version: '3.22.0', release_tag: 'v3.22.0', source_commit: COMMIT, 'content.commit': OTHER };

test('the live site of this release passes, including dotted fields and the page label', async () => {
  const result = await checkManual(site(), 'https://docs.example/x', { expect: expectation, pageContains: 'Docs: v3.22.0' });
  assert.match(result, /matches 4 expected field/);
});

for (const changes of [{ version: '3.21.0' }, { source_commit: OTHER }, { content: { commit: COMMIT } }, { release_tag: undefined }]) {
  test(`a live site from another build is refused: ${JSON.stringify(changes)}`, async () => {
    await assert.rejects(checkManual(site(changes), 'https://docs.example/x/', { expect: expectation }), /differs from the release/);
  });
}

test('the page must show the label and build.json must be JSON', async () => {
  await assert.rejects(checkManual(site({}, 'old'), 'https://docs.example/x', { expect: {}, pageContains: 'Docs: v3.22.0' }), /does not show/);
  await assert.rejects(checkManual(async () => '<html>', 'https://docs.example/x', { expect: {} }), /not JSON/);
});

test('a later release may already be live', async () => {
  const result = await checkManual(site({ version: '3.23.0' }), 'https://docs.example/x', { expect: expectation, version: '3.22.0', versionField: 'version' });
  assert.match(result, /already shows the later v3.23.0/);
});

test('the live site is retried, then fails loudly', async () => {
  let calls = 0;
  const sleeps = [];
  const failing = async () => { calls += 1; throw new CheckError('stale'); };
  await assert.rejects(pollManual(failing, { attempts: 3, delay: 7, sleep: async (s) => sleeps.push(s), log: () => {} }), /never matched after 3 attempts: stale/);
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [7, 7]);
});

test('a site that catches up passes on a retry', async () => {
  let calls = 0;
  const check = async () => { calls += 1; if (calls < 3) throw new CheckError('stale'); return 'ok'; };
  assert.equal(await pollManual(check, { attempts: 5, delay: 0, sleep: async () => {}, log: () => {} }), 'ok');
});

test('a miss fails while main is still this commit and is a warning once main has moved on', async () => {
  const miss = async () => { throw new CheckError('never matched'); };
  await assert.rejects(manualOrSuperseded(miss, fakeApi(), COMMIT, () => {}), /never matched/);
  const logged = [];
  const moved = await manualOrSuperseded(miss, fakeApi({ 'branches/main': { commit: { sha: OTHER } } }), COMMIT, (line) => logged.push(line));
  assert.match(moved, /main moved on/);
  assert.match(logged[0], /^::warning/);
});

// The command line.
test('arguments are validated with a usable message', () => {
  assert.throws(() => parseArgs(['release', '--repository', 'o/r', '--commit', 'abc', '--version', '1.0.0']), /Not a full commit SHA/);
  assert.throws(() => parseArgs(['release', '--repository', 'o/r', '--commit', COMMIT]), /--version is required/);
  assert.throws(() => parseArgs(['live', '--repository', 'o/r', '--commit', COMMIT]), /--manual-url is required/);
  assert.throws(() => parseArgs(['release', '--bogus', 'x']), /Unknown option --bogus/);
  assert.throws(() => parseArgs(['live', '--expect', 'novalue']), /--expect needs <field>=<value>/);
  assert.throws(() => parseArgs(['other']), /release or live/);
  const options = parseArgs(['live', '--repository', 'o/r', '--commit', COMMIT, '--manual-url', 'https://x/', '--expect', 'a.b={commit}', '--expect', 'c=d=e']);
  assert.deepEqual(options.expect, { 'a.b': '{commit}', c: 'd=e' });
  assert.equal(expandTemplate('{tag} {version} {commit}', { version: '1.2.3', commit: COMMIT }), `v1.2.3 1.2.3 ${COMMIT}`);
});

test('a release run checks the release, the bump, the assets and the live site', async () => {
  const dir = releaseDirectory();
  const text = await run(
    ['release', '--repository', 'o/r', '--version', '3.22.0', '--commit', COMMIT, '--assets', dir, '--manual-url', 'https://docs.example/x/', '--expect', 'version={version}', '--expect', 'source_commit={commit}', '--page-contains', 'Docs: {tag}'],
    {},
    {
      api: fakeApi({ 'releases/tags/v3.22.0': { tag_name: 'v3.22.0', draft: false, prerelease: false, published_at: 'x', assets: githubRelease(dir).assets } }),
      fetchText: site(), previousVersion: () => '3.21.0', gitMessages: () => ['feat: a'], sleep: async () => {}, log: () => {},
    },
  );
  assert.match(text, /Version: minor bump of 3.21.0 -> 3.22.0/);
  assert.match(text, /SHA256SUMS: 2 of 2 OK/);
  assert.match(text, /Live site: https:\/\/docs.example\/x\/ matches 2 expected field/);
});

test('a live run checks the deployed site without a release', async () => {
  const text = await run(
    ['live', '--repository', 'o/r', '--commit', COMMIT, '--manual-url', 'https://docs.example/', '--expect', 'source_commit={commit}', '--expect', 'content.commit=' + OTHER],
    {}, { api: fakeApi(), fetchText: site(), sleep: async () => {}, log: () => {} },
  );
  assert.match(text, /Live check at/);
  await assert.rejects(run(
    ['live', '--repository', 'o/r', '--commit', COMMIT, '--manual-url', 'https://docs.example/', '--expect', 'source_commit=' + OTHER, '--attempts', '2'],
    {}, { api: fakeApi(), fetchText: site(), sleep: async () => {}, log: () => {} },
  ), /never matched after 2 attempts/);
});

// The shared action.
test('the shared action uses only the job token, pins its actions and runs the tool from its own tag', () => {
  const text = readFileSync(path.join(ROOT, 'actions/post-release-check/action.yml'), 'utf8');
  assert.match(text, /using: composite/);
  assert.doesNotMatch(text, /secrets\./);
  for (const [, ref] of text.matchAll(/uses: (\S+)/g)) assert.match(ref, /@[0-9a-f]{40}$/);
  assert.match(text, /node "\$ACTION_PATH\/\.\.\/\.\.\/tools\/release\/post-release-check\.mjs"/);
  for (const input of ['mode', 'repository', 'version', 'commit', 'assets', 'manual-url', 'expect', 'version-field', 'page-contains', 'attempts', 'delay', 'checkout', 'token']) {
    assert.match(text, new RegExp(`^  ${input}:`, 'm'));
  }
});
