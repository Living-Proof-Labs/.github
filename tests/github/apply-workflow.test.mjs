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
  assert.match(readbackJob, /environment: repository-administration/);
  assert.match(readbackJob, /if: always\(\) && github\.ref == 'refs\/heads\/main' && github\.ref_protected && \(github\.event_name == 'push' \|\| inputs\.apply\)/);
  assert.ok(previewJob);
  assert.match(previewJob, /environment: repository-administration/);
  assert.match(previewJob, /- name: Validate prior PyPI preview authorization\n        if: github\.event_name == 'workflow_dispatch' && inputs\.apply && inputs\.scope == 'pypi'/);
  assert.match(workflow, /actions\/create-github-app-token@[0-9a-f]{40}/);
  assert.match(workflow, /persist-credentials: false/);
  assert.match(workflow, /permission-administration: write/);
  assert.doesNotMatch(workflow, /^\s+repositories:/m);
});

test('PR audit stays secret-free while trusted main audit is environment-gated', () => {
  const prAudit = verification.match(/  repository-settings:[\s\S]*?(?=  trusted-repository-settings:)/)?.[0];
  const trustedAudit = verification.match(/  trusted-repository-settings:[\s\S]*/)?.[0];
  assert.ok(prAudit);
  assert.ok(trustedAudit);
  assert.match(prAudit, /name: Repository settings report\n    if: github\.event_name == 'pull_request' \|\| github\.event_name == 'merge_group'/);
  assert.doesNotMatch(prAudit, /create-github-app-token|environment: repository-administration|secrets\./);
  assert.match(trustedAudit, /name: Strict repository settings audit[\s\S]*environment: repository-audit/);
  assert.match(trustedAudit, /actions\/create-github-app-token@[0-9a-f]{40}/);
  assert.match(verification, /github\.event_name != 'pull_request' && github\.event_name != 'merge_group' && github\.ref == 'refs\/heads\/main'/);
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
  assert.match(previewJob, /--dry-run --plan-output artifacts\/settings-plan.json/);
  assert.match(previewJob, /POLICY_SCOPE: \$\{\{ github\.event_name == 'push' && 'all' \|\| inputs\.scope \}\}/);
  assert.match(applyJob, /--apply --expected-plan artifacts\/preview\/settings-plan.json/);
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
  assert.match(workflow, /concurrency:\n  group: repository-settings\n  cancel-in-progress: false/);
});

});
