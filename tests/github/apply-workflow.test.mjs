// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test, { describe } from 'node:test';
import { spawnSync } from 'node:child_process';

const workflow = readFileSync(path.resolve(import.meta.dirname, '../../.github/workflows/apply-repository-settings.yml'), 'utf8');
const previewJob = workflow.match(/  preview:[\s\S]*?(?=  apply:)/)?.[0];
const applyJob = workflow.match(/  apply:[\s\S]*?(?=  readback:)/)?.[0];
const readbackJob = workflow.match(/  readback:[\s\S]*/)?.[0];
const verification = readFileSync(path.resolve(import.meta.dirname, '../../.github/workflows/verify.yml'), 'utf8');

describe('Protected workflow contract', () => {

test('settings apply triggers on path-filtered protected main pushes and manual dispatch, environment-gated', () => {
  const triggerBlock = workflow.slice(workflow.indexOf('\non:'), workflow.indexOf('\npermissions:'));
  assert.match(triggerBlock, /\n  push:\n    branches: \[main\]\n    paths:\n      - 'config\/github\/\*\*'\n      - '\.github\/workflows\/apply-repository-settings\.yml'/);
  assert.match(triggerBlock, /\n  workflow_dispatch:\n    inputs:\n      scope:[\s\S]*\n      approved_pypi_digest:[\s\S]*\n      apply:/);
  assert.doesNotMatch(workflow, /pull_request:|pull_request_target:|merge_group:/);
  assert.match(workflow, /github\.ref == 'refs\/heads\/main' && github\.ref_protected/);
  assert.ok(applyJob);
  assert.match(applyJob, /environment: repository-administration/);
  assert.match(applyJob, /if: github\.ref == 'refs\/heads\/main' && github\.ref_protected && \(github\.event_name == 'push' \|\| inputs\.apply\)/);
  assert.ok(readbackJob);
  assert.match(readbackJob, /needs: \[preview, apply\]/);
  assert.match(readbackJob, /environment: repository-administration/);
  assert.match(readbackJob, /if: \$\{\{ !cancelled\(\) && \(needs\.apply\.result == 'success' \|\| needs\.apply\.result == 'failure'\) && github\.ref == 'refs\/heads\/main' && github\.ref_protected && \(github\.event_name == 'push' \|\| inputs\.apply\) \}\}/);
  assert.ok(previewJob);
  assert.match(previewJob, /environment: repository-administration/);
  assert.match(previewJob, /- name: Validate prior PyPI preview authorization\n        if: github\.event_name == 'workflow_dispatch' && inputs\.apply && inputs\.scope == 'pypi'/);
  assert.match(workflow, /actions\/create-github-app-token@[0-9a-f]{40}/);
  assert.match(workflow, /persist-credentials: false/);
  assert.match(workflow, /permission-administration: write/);
  assert.doesNotMatch(workflow, /^\s+repositories:/m);
});

test('readback runs only after apply succeeds or fails, never when preview fails or run is cancelled', () => {
  const condition = readbackJob.match(/\n    if: \$\{\{ (.*) \}\}/)?.[1];
  assert.ok(condition);
  const evalReadback = ({ cancelled, applyResult, ref = 'refs/heads/main', refProtected = true, eventName = 'push', inputsApply = false }) => {
    const terms = {
      '!cancelled()': !cancelled,
      "(needs.apply.result == 'success' || needs.apply.result == 'failure')": applyResult === 'success' || applyResult === 'failure',
      "github.ref == 'refs/heads/main'": ref === 'refs/heads/main',
      'github.ref_protected': refProtected,
      "(github.event_name == 'push' || inputs.apply)": eventName === 'push' || inputsApply,
    };
    const parts = condition.split(' && ');
    assert.deepEqual(parts, Object.keys(terms));
    return parts.every(part => terms[part]);
  };
  assert.equal(evalReadback({ cancelled: false, applyResult: 'success' }), true);
  assert.equal(evalReadback({ cancelled: false, applyResult: 'failure' }), true);
  assert.equal(evalReadback({ cancelled: false, applyResult: 'skipped' }), false);
  assert.equal(evalReadback({ cancelled: false, applyResult: 'cancelled' }), false);
  assert.equal(evalReadback({ cancelled: true, applyResult: 'success' }), false);
  assert.equal(evalReadback({ cancelled: true, applyResult: 'failure' }), false);
  assert.equal(evalReadback({ cancelled: false, applyResult: 'success', eventName: 'workflow_dispatch', inputsApply: false }), false);
  assert.equal(evalReadback({ cancelled: false, applyResult: 'success', eventName: 'workflow_dispatch', inputsApply: true }), true);
});

test('PR audit stays secret-free while trusted main audit waits for same-commit apply without deadlocking', () => {
  const prAudit = verification.match(/  repository-settings:[\s\S]*?(?=  pypi-reconcile:)/)?.[0];
  const trustedAudit = verification.match(/  trusted-repository-settings:[\s\S]*?(?=  app-bootstrap-tests:)/)?.[0];
  assert.ok(prAudit);
  assert.ok(trustedAudit);
  assert.match(prAudit, /name: Repository settings report\n    if: github\.event_name == 'pull_request' \|\| github\.event_name == 'merge_group'/);
  assert.doesNotMatch(prAudit, /create-github-app-token|environment: repository-administration|secrets\./);
  assert.match(trustedAudit, /name: Strict repository settings audit[\s\S]*environment: repository-audit/);
  assert.match(trustedAudit, /timeout-minutes: 30/);
  const permsBlock = trustedAudit.match(/\n    permissions:\n((?:      [a-z-]+: [a-z]+\n)+)/)?.[1] ?? '';
  const perms = Object.fromEntries(permsBlock.trim().split('\n').map(line => line.trim().split(/:\s+/)));
  assert.deepEqual(perms, { contents: 'read', actions: 'read' });
  assert.doesNotMatch(trustedAudit, /^\s+concurrency:/m, 'must not hold a job-level concurrency lock while waiting for apply');
  assert.match(trustedAudit, /fetch-depth: 0/);
  assert.match(trustedAudit, /actions\/create-github-app-token@[0-9a-f]{40}/);
  assert.match(verification, /github\.event_name != 'pull_request' && github\.event_name != 'merge_group' && github\.ref == 'refs\/heads\/main'/);
  const requireOutcomeIndex = trustedAudit.indexOf('Require same-commit reconciliation outcome');
  const waitIndex = trustedAudit.indexOf('Wait for matching repository settings apply');
  const tokenIndex = trustedAudit.indexOf('actions/create-github-app-token@');
  assert.ok(requireOutcomeIndex > 0 && waitIndex > requireOutcomeIndex && tokenIndex > waitIndex, 'must check reconcile outcome and wait for apply before minting admin token');
  const waitStep = trustedAudit.slice(waitIndex, tokenIndex);
  assert.match(waitStep, /if: github\.event_name == 'push'/);
  assert.match(waitStep, /run: node tools\/github\/wait-for-settings-apply\.mjs/);
  assert.match(waitStep, /GH_TOKEN: \$\{\{ github\.token \}\}/);
  assert.match(waitStep, /GITHUB_REPOSITORY: \$\{\{ github\.repository \}\}/);
  assert.match(waitStep, /GITHUB_EVENT_NAME: \$\{\{ github\.event_name \}\}/);
  assert.match(waitStep, /GITHUB_SHA: \$\{\{ github\.sha \}\}/);
  assert.match(waitStep, /BEFORE_SHA: \$\{\{ github\.event\.before \}\}/);
});

test('daily strict audit is unattended while apply uses the main-only administration environment', () => {
  assert.match(verification, /schedule:[\s\S]*cron: '17 16 \* \* \*'/);
  const trustedAudit = verification.match(/  trusted-repository-settings:[\s\S]*/)?.[0];
  assert.ok(trustedAudit);
  assert.match(trustedAudit, /environment: repository-audit/);
  assert.doesNotMatch(trustedAudit, /environment: repository-administration/);
  assert.ok(applyJob);
  assert.match(applyJob, /environment: repository-administration/);
  assert.ok(previewJob);
  assert.match(previewJob, /environment: repository-administration/);
  assert.ok(readbackJob);
  assert.match(readbackJob, /environment: repository-administration/);
});

test('normal workflow reconciles full inventory through a saved plan with no scope checkboxes', () => {
  assert.doesNotMatch(workflow, /apply_pages|apply_main_ruleset|include_release_immutability|inputs.repository|inputs.mode|https-only/);
  assert.match(previewJob, /--dry-run --plan-output artifacts\/settings-plan\.json/);
  assert.match(previewJob, /POLICY_SCOPE: \$\{\{ github\.event_name == 'push' && 'all' \|\| inputs\.scope \}\}/);
  assert.match(applyJob, /--apply --expected-plan artifacts\/preview\/settings-plan\.json/);
  assert.match(applyJob, /POLICY_SCOPE: \$\{\{ github\.event_name == 'push' && 'all' \|\| inputs\.scope \}\}/);
  assert.match(applyJob, /needs: preview/);
  assert.match(workflow, /ref: \$\{\{ github.sha \}\}/);
  assert.match(previewJob, /permission-administration: write/);
  assert.match(previewJob, /permission-pages: read/);
  assert.doesNotMatch(previewJob, /permission-pages: write|--apply|skip-token-revoke: true/);
  assert.match(previewJob, /if: github\.ref == 'refs\/heads\/main' && github\.ref_protected/);
  assert.match(applyJob, /permission-pages: write/);
  assert.match(readbackJob, /POLICY_SCOPE: \$\{\{ github\.event_name == 'push' && 'all' \|\| inputs\.scope \}\}/);
  assert.match(readbackJob, /Strictly verify every registered repository\n        if: always\(\)/);
  assert.match(readbackJob, /--dry-run --fail-on-drift/);
  assert.match(workflow, /concurrency:\n  group: repository-settings\n  queue: max\n  cancel-in-progress: false/);
});

});
