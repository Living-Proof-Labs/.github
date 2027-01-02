// SPDX-License-Identifier: Apache-2.0
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { validateRequiredChecks, repositoryRuleset, validateMergeQueue } from '../../tools/github/required-checks.mjs';
import { run as legacyRun, readPolicyFile, validatePolicy } from '../../tools/github/apply-repo-policy.mjs';
import { run as legacySync } from '../../tools/github/repository-settings.mjs';
import { writeSettings } from '../../tools/github/reconcile-inventory.mjs';
import { runPages } from '../../tools/github/setup-pages.mjs';

const root = path.resolve(import.meta.dirname, '../..');
const policy = readPolicyFile();
const inventory = JSON.parse(readFileSync(path.join(root, 'config/github/repositories.json'), 'utf8'));
const verification = readFileSync(path.join(root, '.github/workflows/verify.yml'), 'utf8');
const workflowDir = path.join(root, '.github/workflows');

describe('Merge-queue review contracts', () => {
  test('desired policy enrolls canonical queues and only selected verification contracts', () => {
    assert.deepEqual(inventory.repositories, [
      '.github',
      'collaboration-guidelines',
      'example-robotis-burger',
      'living-proof-labs.github.io',
      'livingproof',
      'livingproof-booster-t1',
      'livingproof-common',
      'livingproof-evaluator',
      'livingproof-evaluator-health',
      'livingproof-evaluator-mcp',
      'livingproof-evaluator-run',
      'livingproof-evaluator-scenario',
      'livingproof-health',
      'livingproof-reporter',
      'livingproof-results',
      'livingproof-results-github-actions',
      'livingproof-robot',
      'livingproof-sim',
      'livingproof-sim-gazebo',
      'livingproof-sim-mujoco',
      'livingproof-template',
      'livingproof-unitree-g1',
      'livingproof-unitree-go1',
      'livingproof-venue-auditorium',
      'livingproof-verifier',
      'livingproof-worlds',
      'pypi-action',
      'release-qualification',
      'release-action',
      'report-action',
      'robot-capability-specs',
      'verification-report-template',
      'verify-action',
      'website',
    ]);
    assert.equal(inventory.repositories.length, 34);
    validatePolicy(policy);
    validateRequiredChecks(policy, inventory);
    assert.deepEqual(Object.keys(policy.required_checks_by_repository), [
      '.github',
      'collaboration-guidelines',
      'living-proof-labs.github.io',
      'livingproof',
      'livingproof-booster-t1',
      'livingproof-common',
      'livingproof-evaluator',
      'livingproof-evaluator-health',
      'livingproof-evaluator-mcp',
      'livingproof-evaluator-run',
      'livingproof-evaluator-scenario',
      'livingproof-reporter',
      'livingproof-results',
      'livingproof-results-github-actions',
      'livingproof-robot',
      'livingproof-sim',
      'livingproof-sim-gazebo',
      'livingproof-sim-mujoco',
      'livingproof-template',
      'livingproof-unitree-g1',
      'livingproof-unitree-go1',
      'livingproof-venue-auditorium',
      'livingproof-verifier',
      'livingproof-worlds',
      'pypi-action',
      'release-action',
      'report-action',
      'robot-capability-specs',
      'verification-report-template',
      'verify-action',
      'website',
    ]);
    assert.deepEqual(Object.keys(policy.merge_queue_by_repository), inventory.repositories);
    assert.equal(policy.required_checks_by_repository['.github'].strict_required_status_checks_policy, false);
    assert.deepEqual(
      policy.required_checks_by_repository['.github'].required_status_checks,
      [{ context: 'Repository verification gate', integration_id: 15368 }],
    );
    assert.deepEqual(
      policy.required_checks_by_repository['livingproof-sim-gazebo'].required_status_checks,
      [{ context: 'Gazebo verification gate', integration_id: 15368 }],
    );
    assert.deepEqual(
      policy.required_checks_by_repository['livingproof-evaluator-health'].required_status_checks,
      [
        { context: 'Repository verification gate', integration_id: 15368 },
        { context: 'Documentation verification gate', integration_id: 15368 },
      ],
    );
    assert.equal(policy.required_checks_by_repository['livingproof-sim-gazebo'].strict_required_status_checks_policy, false);
    assert.equal(policy.required_checks_by_repository['livingproof-sim-gazebo'].do_not_enforce_on_create, false);
    const queue = policy.merge_queue_by_repository['.github'];
    assert.equal(queue.merge_method, 'MERGE');
    assert.equal(queue.grouping_strategy, 'ALLGREEN');
    validateMergeQueue(queue);
    const pullRequest = policy.main_ruleset.rules.find(rule => rule.type === 'pull_request');
    assert.ok(pullRequest.parameters.allowed_merge_methods.includes('merge'));
    assert.ok(!policy.main_ruleset.rules.some(rule => rule.type === 'merge_queue' || rule.type === 'required_status_checks'));
    for (const name of inventory.repositories) {
      const types = repositoryRuleset(policy, name).rules.map(rule => rule.type);
      if (Object.hasOwn(policy.required_checks_by_repository, name)) {
        assert.ok(types.includes('required_status_checks'));
        assert.ok(types.includes('merge_queue'));
      } else {
        assert.deepEqual(types, [...policy.main_ruleset.rules.map(rule => rule.type), 'merge_queue']);
        assert.ok(types.includes('merge_queue'));
        assert.ok(!types.includes('required_status_checks'));
      }
    }
  });

  test('a merge-queue repository without required checks is recorded as pending a merge_group gate', () => {
    // A required context that does not run on merge_group stalls the queue, so
    // these repositories stay unenrolled until a completeness gate exists there.
    // Every other queued repository is enrolled with its always-running gate.
    const pendingGate = {
      'example-robotis-burger': 'no merge_group trigger or completeness gate yet',
      // The separate Health library still has no merge-group gate.
      'livingproof-health': 'left to Keel: no merge_group trigger and no completeness gate',
      'release-qualification': 'qualification publishing has no merge_group completeness gate yet',
    };
    const queued = Object.keys(policy.merge_queue_by_repository);
    const enrolled = Object.keys(policy.required_checks_by_repository);
    const pending = Object.keys(pendingGate);
    assert.deepEqual([...enrolled, ...pending].sort(), [...queued].sort());
    for (const name of queued) {
      const hasChecks = Object.hasOwn(policy.required_checks_by_repository, name);
      const isPending = Object.hasOwn(pendingGate, name);
      assert.equal(hasChecks, !isPending, `${name} must have required checks or a recorded merge_group-gate gap, not both or neither`);
      if (hasChecks) {
        const parameters = policy.required_checks_by_repository[name];
        assert.equal(parameters.strict_required_status_checks_policy, false);
        assert.equal(parameters.do_not_enforce_on_create, false);
        assert.ok(parameters.required_status_checks.length);
        assert.ok(parameters.required_status_checks.every(check => check.integration_id === 15368));
      } else {
        assert.equal(typeof pendingGate[name], 'string');
        assert.ok(pendingGate[name].trim());
      }
    }
  });

  test('the archived unitree-foxglove-sdk cannot be targeted by settings commands', async () => {
    const repo = 'unitree-foxglove-sdk';
    const forbidden = () => { assert.fail('Retired repository reached the GitHub transport.'); };
    const api = { get: forbidden, write: forbidden, graphql: forbidden };
    assert.throws(() => legacySync({ policy, inventory, flags: { repository: repo, apply: true }, api }),
      /Repository is not declared/);
    await assert.rejects(legacyRun({ policy, inventory, org: inventory.owner, repo, dryRun: false, httpsOnly: true, api }),
      /not in the canonical inventory/);
    await assert.rejects(runPages({ policy, inventory, repo, dryRun: false, fullInventory: true, api }),
      /excluded/);
    await assert.rejects(writeSettings(api, inventory, repo, policy, { method: 'PATCH' }),
      /Unregistered write refused/);
    const indexDoc = readFileSync(path.join(root, 'docs/index.md'), 'utf8');
    assert.match(indexDoc,
      /Archived reference: `unitree-foxglove-sdk`, a robot visualization example, is\s+archived and private/);
    assert.doesNotMatch(indexDoc, /https:\/\/github\.com\/Living-Proof-Labs\/unitree-foxglove-sdk/i);
  });

  test('the required verification workflow reports the same gate on merge_group', () => {
    assert.match(verification, /^on:\n(?:  .+\n)*  merge_group:\n/m);
    const gate = verification.split('  verification-gate:')[1];
    assert.match(gate, /^    name: Repository verification gate$/m);
    assert.match(gate, /if: always\(\)/);
    assert.match(gate, /VERIFICATION_EVENT: \$\{\{ github\.event_name \}\}/);
    const trusted = verification.split('  trusted-repository-settings:')[1];
    assert.match(trusted, /github\.event_name != 'pull_request' && github\.event_name != 'merge_group' && github\.ref == 'refs\/heads\/main'/);
    const report = verification.split('  repository-settings:')[1];
    assert.match(report, /github\.event_name == 'pull_request' \|\| github\.event_name == 'merge_group'/);
  });

  test('privileged workflows are not triggered by merge_group or pull_request', () => {
    const names = readdirSync(workflowDir).filter(name => name.endsWith('.yml') || name.endsWith('.yaml')).sort();
    assert.deepEqual(names, [
      'apply-repository-settings.yml',
      'bootstrap-agent-apps.yml',
      'collect-classic-protections.yml',
      'docs-preview-cleanup.yml',
      'docs-previews.yml',
      'keel-comment-pilot.yml',
      'reconcile-pypi.yml',
      'verify.yml',
    ]);
    for (const name of names) {
      if (name === 'verify.yml') continue;
      const text = readFileSync(path.join(workflowDir, name), 'utf8');
      assert.doesNotMatch(text, /merge_group:/, name);
      if (name === 'docs-preview-cleanup.yml') {
        assert.match(text, /pull_request:\n\s+types: \[closed\]/, name);
        assert.match(text, /^permissions:\n  contents: read$/m, name);
        assert.doesNotMatch(text, /pull_request_target:|environment:|secrets\.|secrets:|id-token:|uses:|actions\/checkout|:\s*write/, name);
        continue;
      }
      assert.doesNotMatch(text, /pull_request:/, name);
    }
    const apply = readFileSync(path.join(workflowDir, 'apply-repository-settings.yml'), 'utf8');
    assert.match(apply, /workflow_dispatch:/);
    assert.match(apply, /environment: repository-administration/);
  });

  test('unprotected apply paths still refuse to write merge-queue or required-check enrollment', async () => {
    await assert.rejects(
      legacyRun({ policy, org: 'Living-Proof-Labs', repo: '.github', dryRun: true }),
      /Repository-specific protections require task github:settings:reconcile/,
    );
    assert.throws(
      () => legacySync({ policy, inventory, flags: { apply: true } }),
      /Repository-specific protections must be applied through the protected inventory reconciliation workflow/,
    );
  });

  test('enrolling any other inventory repository would add a merge queue there, and an unregistered name is rejected', () => {
    const other = inventory.repositories.find(name => name !== '.github');
    const widened = structuredClone(policy);
    widened.merge_queue_by_repository[other] = structuredClone(policy.merge_queue_by_repository['.github']);
    validateRequiredChecks(widened, inventory);
    const types = repositoryRuleset(widened, other).rules.map(rule => rule.type);
    assert.ok(types.includes('merge_queue'));
    const unregistered = structuredClone(policy);
    unregistered.merge_queue_by_repository['not-a-registered-repo'] = structuredClone(policy.merge_queue_by_repository['.github']);
    assert.throws(() => validateRequiredChecks(unregistered, inventory), /not registered/);
  });
});
