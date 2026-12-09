// SPDX-License-Identifier: Apache-2.0
// Guards the enrollment rows Vera's N1 on PR 231 asked to correct.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const guide = readFileSync(new URL('../../docs/repository-operations.md', import.meta.url), 'utf8');

const COVERED = [
  'livingproof-reporter',
  'livingproof-results',
  'livingproof-results-github-actions',
  'livingproof-robot',
  'livingproof-sim',
];

function publicationSection(text) {
  const start = text.indexOf('## Python publication environments\n');
  assert.notEqual(start, -1);
  const rest = text.slice(start);
  const end = rest.indexOf('\n### Public read budgets');
  assert.notEqual(end, -1);
  return rest.slice(0, end);
}

test('Reporter, Results, Results GitHub Actions, Robot, and Sim link pyproject.toml', () => {
  const section = publicationSection(guide);
  const rows = section.split('\n').filter((line) => line.startsWith('| livingproof-'));
  for (const name of COVERED) {
    const row = rows.find((line) => line.startsWith(`| ${name} |`));
    assert.ok(row, name);
    const link = row.match(/\[([0-9a-f]{7})\]\(https:\/\/github\.com\/Living-Proof-Labs\/([^/]+)\/blob\/([0-9a-f]{40})\/pyproject\.toml\)/);
    assert.ok(link, row);
    assert.equal(link[2], name);
    assert.equal(link[3].startsWith(link[1]), true, row);
    assert.match(row, /\| `pyproject\.toml` \|/);
    assert.doesNotMatch(row, /README\.md|#readme|Planned|no manifest yet/);
  }
});

test('the publication section does not call those packages pre-provisioned', () => {
  const section = publicationSection(guide);
  assert.equal(section.includes('pre-provisioned'), false);
  for (const name of COVERED) assert.match(section, new RegExp(name));
});
