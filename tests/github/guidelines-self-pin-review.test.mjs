// SPDX-License-Identifier: Apache-2.0
// The guidelines Renovate preset pin, checked by shape and a floor rather than one
// frozen version (Vera review of #109; replaces the v9.4.0-only check from #105,
// which broke this bump). v9.5.0 is the first release with rebaseWhen: "conflicted"
// (.github#103). LIVINGPROOF_NETWORK=1 also reads the pinned release and its preset.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { GUIDELINES as REPO, guidelinesPresetVersion } from './preset-version.mjs';

const root = path.resolve(import.meta.dirname, '../..');
const FLOOR = [9, 5, 0];
const config = JSON.parse(readFileSync(path.join(root, 'renovate.json'), 'utf8'));
const skipNetwork = process.env.LIVINGPROOF_NETWORK ? false : 'set LIVINGPROOF_NETWORK=1';

function pinnedVersion() {
  return guidelinesPresetVersion(config).slice(1).split('.').map(Number);
}

function atLeast(version, floor) {
  for (let i = 0; i < 3; i += 1) {
    if (version[i] !== floor[i]) return version[i] > floor[i];
  }
  return true;
}

test('the only guidelines preset pin is a full release tag at or above v9.5.0', () => {
  const version = pinnedVersion();
  assert.ok(atLeast(version, FLOOR), `v${version.join('.')} is below v${FLOOR.join('.')}`);
  assert.equal(atLeast([9, 4, 9], FLOOR), false);
  assert.equal(atLeast([10, 0, 0], FLOOR), true);
});

test('one exact baseline or Leaves preset is required', () => {
  const prefix = `github>${REPO}:`;
  const baseline = prefix + 'renovate-preset#v9.21.0';
  const leaves = prefix + 'renovate-batching/leaves#v9.21.0';
  for (const pin of [baseline, leaves]) {
    assert.equal(guidelinesPresetVersion({ extends: ['config:recommended', pin] }), 'v9.21.0');
  }
  for (const extendsList of [
    [], [baseline, leaves], [leaves, leaves], [leaves, prefix + 'other#v9.21.0'],
    [leaves.replace('leaves', 'roots')], [leaves.replace('v9.21.0', 'main')],
    [leaves.replace('v9.21.0', 'v9.21')], [leaves.replace('v9.21.0', 'v09.21.0')],
    [leaves.replace('v9.21.0', 'v9.21.0-rc.1')], [leaves + '\n'],
  ]) {
    assert.throws(() => guidelinesPresetVersion({ extends: extendsList }), /shared Guidelines|exact stable tag/);
  }
});

test('this repository has no docs-brand lock, so the docs-brand manager extracts nothing here', () => {
  assert.equal(existsSync(path.join(root, 'docs-brand.lock.json')), false);
});

test('the pinned release is published and its preset rebases only on conflict', { skip: skipNetwork }, async () => {
  const tag = guidelinesPresetVersion(config);
  const headers = { Accept: 'application/vnd.github+json' };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const release = await (await fetch(`https://api.github.com/repos/${REPO}/releases/tags/${tag}`, { headers })).json();
  assert.equal(release.tag_name, tag);
  assert.equal(release.draft, false);
  assert.equal(release.prerelease, false);
  assert.equal(release.immutable, true);
  const readPreset = async name => {
    const response = await fetch(`https://api.github.com/repos/${REPO}/contents/${name}?ref=${tag}`, {
      headers: { ...headers, Accept: 'application/vnd.github.raw' },
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  if (config.extends.includes(`github>${REPO}:renovate-batching/leaves#${tag}`)) {
    const { leaves } = await readPreset('renovate-batching.json');
    assert.deepEqual(leaves.extends, ['./renovate-preset', './renovate-internal-batch(6-9,18-21)']);
  }
  const preset = await readPreset('renovate-preset.json');
  assert.equal(preset.rebaseWhen, 'conflicted');
  assert.equal(preset.automerge, true);
  assert.equal(preset.platformAutomerge, true);
});
