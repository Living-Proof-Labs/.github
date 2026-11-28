// SPDX-License-Identifier: Apache-2.0
// The reading guide explains the Run Integrity checks and their words (#196).
// The capability report's Run Integrity panel links to the anchor below, so it must not move.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { slugify } from '../../tools/docs/check-docs.mjs';

const guide = readFileSync(new URL('../../docs/reading-reports.md', import.meta.url), 'utf8');
const ANCHOR = 'run-integrity-checks-and-terms';

function section() {
  const lines = guide.split('\n');
  const start = lines.findIndex((line) => /^#{2,3} /.test(line) && slugify(line.replace(/^#+ /, '')) === ANCHOR);
  assert.notEqual(start, -1, `the guide needs a heading whose anchor is #${ANCHOR}`);
  const level = lines[start].match(/^#+/)[0].length;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => new RegExp(`^#{1,${level}} `).test(line));
  return (end === -1 ? rest : rest.slice(0, end)).join('\n').replace(/\s+/g, ' ');
}

test('the Run Integrity section has the stable anchor the report panel links to', () => {
  section();
});

test('each of the five checks is named in the words the panel uses', () => {
  const text = section();
  for (const check of [
    'Every trial has its data',
    'Set-up matches the verification lock',
    'Plan, trials and lock agree on the trial count',
    'Trials ended for allowed reasons',
    'Recordings are complete and usable',
  ]) {
    assert.match(text, new RegExp(`\\*\\*${check.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\*\\*`), check);
  }
});

test('Not checked is neither a pass nor a fail, and Default means the plan set none', () => {
  const text = section();
  assert.match(text, /\*\*Not checked\*\*/);
  assert.match(text, /not a pass and not a fail/);
  assert.match(text, /\*\*Settings used\*\*/);
  assert.match(text, /\*\*Default\*\*[^.]*plan (?:set|declared) none/);
});

test('the glossary defines every term the panel shows', () => {
  const text = section();
  for (const term of [
    'Verification lock', 'Observation file', 'MCAP recording', '`media.json`',
    'Stop reason', 'Channel', 'Gap',
  ]) {
    assert.ok(text.includes(`**${term}**`), `define ${term}`);
  }
  assert.match(text, /`simulation-broken`[^.]*never allowed/);
  assert.match(text, /`\/base_pose` and `\/joint_states`/);
});

test('a Run Integrity failure is about the test system, not the robot', () => {
  assert.match(section(), /about the test system, not the robot/);
});

test('the section quotes the panel verdicts and says a failure is inconclusive', () => {
  const text = section();
  assert.match(text, /This run can be trusted\./);
  assert.match(text, /This run can't be trusted\./);
  assert.match(text, /Treat that run as inconclusive/);
});
