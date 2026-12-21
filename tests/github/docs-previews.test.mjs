// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

function jobBlock(text, job) {
  const start = text.search(new RegExp(`^  ${job}:\\s*$`, 'm'));
  assert.ok(start >= 0, `job ${job} not found`);
  const after = text.indexOf('\n', start) + 1;
  const next = text.slice(after).match(/^  [A-Za-z0-9_-]+:\s*$/m);
  return text.slice(start, next ? after + next.index : text.length);
}

test('verify.yml docs-preview packages pr-preview-site and summarizes the live preview URL for same-repo PRs', () => {
  const verify = read('.github/workflows/verify.yml');
  const docsPreview = jobBlock(verify, 'docs-preview');

  assert.match(docsPreview, /name: organization-docs-preview/);
  assert.match(
    docsPreview,
    /if: success\(\) && github\.event_name == 'pull_request' && github\.event\.pull_request\.head\.repo\.full_name == github\.repository\n        run: tar --directory publisher\/artifacts\/site --create --file "\$\{RUNNER_TEMP\}\/pr-preview\.tar" \./,
  );
  assert.match(
    docsPreview,
    /Upload pull request preview site\n        if: success\(\) && github\.event_name == 'pull_request' && github\.event\.pull_request\.head\.repo\.full_name == github\.repository/,
  );
  assert.match(
    docsPreview,
    /Summarize live pull request preview URL\n        if: success\(\) && github\.event_name == 'pull_request' && github\.event\.pull_request\.head\.repo\.full_name == github\.repository/,
  );
  assert.match(docsPreview, /name: pr-preview-site/);
  assert.match(docsPreview, /path: \$\{\{ runner\.temp \}\}\/pr-preview\.tar/);
  assert.match(docsPreview, /retention-days: 14/);
  assert.match(docsPreview, /https:\/\/docs\.livingprooflabs\.com\/\.github\/pr\/\$\{PR_NUMBER\}\//);
  assert.match(docsPreview, /https:\/\/docs\.livingprooflabs\.com\/\.github\/pr\//);
  assert.doesNotMatch(docsPreview, /github\.event\.pull_request\.title/);
});

test('docs-preview-cleanup.yml triggers only on closed pull requests with read-only permissions', () => {
  const cleanup = read('.github/workflows/docs-preview-cleanup.yml');

  assert.match(cleanup, /^name: Organization docs preview cleanup$/m);
  assert.match(cleanup, /^on:\n  pull_request:\n    types: \[closed\]$/m);
  assert.match(cleanup, /if: github\.event\.pull_request\.head\.repo\.full_name == github\.repository/);
  assert.match(cleanup, /^permissions:\n  contents: read$/m);
  assert.doesNotMatch(cleanup, /pull_request_target|pages:\s*write|contents:\s*write|actions\/checkout|secrets\.|secrets:|id-token:|uses:/);
});

test('docs-previews.yml deploys same-repo PR previews over a minimal redirect root with pinned publisher actions', () => {
  const previews = read('.github/workflows/docs-previews.yml');

  assert.match(previews, /^name: Organization docs PR previews$/m);
  assert.match(previews, /workflows:\n      - Verify group directory\n      - Organization docs preview cleanup\n    types:\n      - completed/);
  assert.match(previews, /workflow_dispatch:/);
  assert.match(previews, /^permissions:\n  contents: read$/m);
  assert.doesNotMatch(previews, /pull_request_target|actions\/checkout|contents:\s*write|secrets\./);

  assert.match(previews, /github\.repository == 'Living-Proof-Labs\/\.github'/);
  assert.match(previews, /github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main'/);
  assert.match(previews, /github\.event\.workflow_run\.event == 'pull_request'/);
  assert.match(previews, /github\.event\.workflow_run\.conclusion != 'cancelled'/);
  assert.match(previews, /github\.event\.workflow_run\.head_repository\.full_name == github\.repository/);
  assert.match(previews, /github\.event\.workflow_run\.head_repository\.id == github\.event\.repository\.id/);

  assert.match(previews, /group: repository-manual-pages\n      cancel-in-progress: false/);
  assert.match(previews, /environment:\n      name: github-pages\n      url: \$\{\{ steps\.deployment\.outputs\.page_url \}\}/);

  const assemblePin = previews.match(/Living-Proof-Labs\/living-proof-labs\.github\.io\/\.github\/actions\/publish-pr-previews@([0-9a-f]{40})/)?.[1];
  const deployPin = previews.match(/Living-Proof-Labs\/living-proof-labs\.github\.io\/\.github\/actions\/deploy-pages@([0-9a-f]{40})/)?.[1];
  assert.ok(assemblePin, 'publish-pr-previews must be pinned to a 40-char commit SHA');
  assert.equal(assemblePin, deployPin, 'publish-pr-previews and deploy-pages must share one commit SHA');

  assert.match(previews, /preview-workflow: verify\.yml/);
  assert.match(previews, /artifact-name: github-pages-\$\{\{ github\.run_attempt \}\}/);
  assert.match(previews, /artifact_name: github-pages-\$\{\{ github\.run_attempt \}\}/);
  assert.match(previews, /http-equiv="refresh" content="0; url=https:\/\/docs\.livingprooflabs\.com\/"/);
  assert.match(previews, /\[\[ "\$\{PAGE_URL\}" != https:\/\/\* \]\]/);
  assert.match(previews, /\[\[ "\$\{entry\}" =~ \^\[1-9\]\[0-9\]\*\$ \]\]/);
});
