// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (name) => readFileSync(new URL(`../../docs/${name}.md`, import.meta.url), 'utf8');
const vision = read('vision');
const quickstart = read('quickstart');

test('vision keeps the five historical teaching cases without dead private-repo download links', () => {
  assert.doesNotMatch(
    vision + quickstart,
    /https?:\/\/github\.com\/Living-Proof-Labs\/(?:capability-verifier|livingproof-capability-report|verification-reports-action|livingproof-verification|unitree-foxglove-sdk|example-fauna-sprout)(?:[/?#)"'>\s]|$)/i,
  );
  for (const heading of ['Baseline pass', 'Stricter requirement', 'Required behavior fails', 'Missing measurement', 'Compatibility comparison']) {
    assert.ok(vision.includes(`**${heading}**`), `missing teaching case ${heading}`);
  }
  assert.match(vision, /no longer publicly downloadable\s+because that repository is now private/);
  assert.ok(vision.includes('https://docs.livingprooflabs.com/livingproof-reporter/examples/pass/'));
  assert.doesNotMatch(vision + quickstart, /capability-verifier[^\s)]*v1\.3\.0/);
});

test('the supported quickstart does not require checking out an archived repo', () => {
  assert.match(vision, /No simulator,\nrobot, model call, or live human review is involved/);
  assert.match(quickstart, /Living-Proof-Labs\/verification-report-template/);
  assert.match(quickstart, /conceptual example is separate from the report your workflow produces/);
  assert.doesNotMatch(quickstart, /livingproof-verification|capability-verifier/);
});
