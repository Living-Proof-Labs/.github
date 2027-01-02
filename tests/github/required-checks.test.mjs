// SPDX-License-Identifier: Apache-2.0
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateRequiredChecks, repositoryRuleset, strengthenChecks, strengthenMergeQueue } from '../../tools/github/required-checks.mjs';
import { strengthenRuleset, rulesetPlan, applyRuleset, rulesetReadbackDelays } from '../../tools/github/reconcile-ruleset.mjs';
import { run as legacyRun, validatePolicy } from '../../tools/github/apply-repo-policy.mjs';
import { run as legacySync } from '../../tools/github/repository-settings.mjs';
import { verifyResults, verificationJobs } from '../../tools/github/verification-gate.mjs';
import { annotateRulesets } from '../../tools/github/audit-rulesets.mjs';
const baseline = JSON.parse(readFileSync(new URL('./fixtures/reconciliation-policy.json', import.meta.url)));
const checks = () => ({ required_status_checks: [{ context: 'Repository verification gate', integration_id: 15368 }], strict_required_status_checks_policy: true, do_not_enforce_on_create: false });
const policy = () => ({ ...structuredClone(baseline), required_checks_by_repository: { '.github': checks() } });
const queue = () => ({ check_response_timeout_minutes: 60, grouping_strategy: 'ALLGREEN', max_entries_to_build: 5, max_entries_to_merge: 5, merge_method: 'MERGE', min_entries_to_merge: 0, min_entries_to_merge_wait_minutes: 0 });
const queuedChecks = () => ({ ...checks(), strict_required_status_checks_policy: false });
const queuedPolicy = () => ({ ...structuredClone(baseline), required_checks_by_repository: { '.github': queuedChecks() }, merge_queue_by_repository: { '.github': queue() } });
const inventory = { owner: 'Living-Proof-Labs', repositories: ['.github', 'website'] };
describe('Repository-specific required protection', () => {
  test('legacy paths reject enrolled policy before any reads or writes', async () => {
    const p = policy(); validatePolicy(p);
    const api = new Proxy({}, {get() { throw new Error('API must not be called'); }});
    for (const dryRun of [true,false]) await assert.rejects(legacyRun({policy:p,org:inventory.owner,dryRun,api}), /legacy full-policy/);
    assert.throws(() => legacySync({policy:p,inventory:{schema_version:1,...inventory},flags:{apply:true},api}), /protected inventory/);
  });
  test('only enrolled repository receives named trusted checks; defaults unchanged', () => {
    validateRequiredChecks(policy(), inventory);
    assert.deepEqual(repositoryRuleset(policy(), 'website'), baseline.main_ruleset);
    assert.deepEqual(repositoryRuleset(policy(), '.github').rules.at(-1).parameters, checks());
  });
  test('invalid names, sources, duplicate contexts and unknown fields fail closed', () => {
    for (const mutate of [p => p.required_checks_by_repository.typo = checks(), p => p.required_checks_by_repository['.github'].typo = true,
      p => p.required_checks_by_repository['.github'].required_status_checks[0].integration_id = null,
      p => p.required_checks_by_repository['.github'].required_status_checks[0].integration_id = -1,
      p => p.required_checks_by_repository['.github'].required_status_checks.push({ context: 'Repository verification gate', integration_id: 123 }),
      p => p.required_checks_by_repository['.github'].strict_required_status_checks_policy = false,
      p => p.required_checks_by_repository['.github'].do_not_enforce_on_create = true]) {
      const p = policy(); mutate(p); assert.throws(() => validateRequiredChecks(p, inventory));
    }
  });
  test('managed check sources require Actions app 15368 in validation and rendering', () => {
    for (const source of [undefined, null, 1, 42, 15369, '15368']) {
      const p = policy();
      p.required_checks_by_repository['.github'].required_status_checks[0].integration_id = source;
      assert.throws(() => validateRequiredChecks(p, inventory), /15368/);
      assert.throws(() => repositoryRuleset(p, '.github'), /15368/);
    }
    validateRequiredChecks(policy(), inventory);
  });
  test('union preserves extra checks, strengthens any-source checks, never changes conflicting source', () => {
    const previous = checks(); previous.required_status_checks = [{ context: 'extra', integration_id: 77 }, { context: 'Repository verification gate', integration_id: null }];
    previous.strict_required_status_checks_policy = false; previous.do_not_enforce_on_create = true;
    const next = strengthenChecks(previous, checks());
    assert.deepEqual(next.required_status_checks, [{ context: 'extra', integration_id: 77 }, ...checks().required_status_checks]);
    assert.equal(next.strict_required_status_checks_policy, true); assert.equal(next.do_not_enforce_on_create, false);
    previous.required_status_checks[1].integration_id = 99;
    assert.throws(() => strengthenChecks(previous, checks()), /conflicts/);
    assert.throws(() => strengthenChecks({}, checks()), /incomplete/);
  });
  test('stronger rules and reviews survive and repeated reconciliation is idempotent', () => {
    const desired = repositoryRuleset(policy(), '.github'), existing = structuredClone(baseline.main_ruleset);
    existing.rules.push({ type: 'required_signatures' }); existing.rules[2].parameters.required_approving_review_count = 2;
    const next = strengthenRuleset(existing, desired);
    assert.equal(next.rules[2].parameters.required_approving_review_count, 2);
    assert.ok(next.rules.some(r => r.type === 'required_signatures'));
    assert.deepEqual(strengthenRuleset(next, desired), next);
  });
  test('paginated plan binds exact checks, rejects changed approval and verifies readback without duplicate writes', async () => {
    const p = policy(), repo = { id: 1, full_name: 'Living-Proof-Labs/.github', default_branch: 'main', archived: false, disabled: false, visibility: 'public' };
    let state = { id: 9, source_type: 'Repository', source: repo.full_name, ...structuredClone(baseline.main_ruleset) }; const writes = [], reads = [];
    const api = { async get(path) {
      reads.push(path);
      if (path.endsWith('/.github')) return repo;
      if (path.includes('&page=1&')) return Array.from({ length: 100 }, (_, i) => ({ id: i+100, name: `other${i}` }));
      if (path.includes('&page=2&')) return [{ id: 9, name: state.name, source: repo.full_name, source_type: 'Repository' }];
      if (path.endsWith('/rulesets/9')) return structuredClone(state);
      throw new Error('unexpected read');
    }, async write(method, path, body) { writes.push({method,path,body}); state = {...state, ...structuredClone(body)}; } };
    const approved = await rulesetPlan(api, inventory, '.github', p);
    assert.ok(approved.write.body.rules.some(r => r.type === 'required_status_checks'));
    const changed = policy(); changed.required_checks_by_repository['.github'].required_status_checks[0].context = 'other';
    await assert.rejects(applyRuleset(api, inventory, '.github', changed, approved), /differs/); assert.equal(writes.length, 0);
    await applyRuleset(api, inventory, '.github', p, approved); assert.equal(writes.length, 1);
    const stable = await rulesetPlan(api, inventory, '.github', p); assert.equal(stable.write, null);
    await applyRuleset(api, inventory, '.github', p, stable); assert.equal(writes.length, 1);
    assert.ok(reads.some(path => path.includes('&page=2&')));
    delete state.rules.at(-1).parameters.required_status_checks;
    await assert.rejects(rulesetPlan(api, inventory, '.github', p), /incomplete/);
  });
});

describe('Customer-template code-owner protection', () => {
  const template = 'verification-report-template';
  const livePolicy = JSON.parse(readFileSync(new URL('../../config/github/repository-policy.json', import.meta.url)));
  const liveInventory = JSON.parse(readFileSync(new URL('../../config/github/repositories.json', import.meta.url)));
  const review = ruleset => ruleset.rules.find(rule => rule.type === 'pull_request').parameters;

  test('requires one code-owner approval only for the customer template', () => {
    validatePolicy(livePolicy);
    validateRequiredChecks(livePolicy, liveInventory);
    const wanted = repositoryRuleset(livePolicy, template);
    assert.equal(review(wanted).required_approving_review_count, 1);
    assert.equal(review(wanted).require_code_owner_review, true);
    assert.deepEqual(wanted.bypass_actors, []);
    assert.deepEqual(wanted.rules.find(rule => rule.type === 'merge_queue').parameters,
      livePolicy.merge_queue_by_repository[template]);
    for (const name of liveInventory.repositories.filter(name => name !== template)) {
      assert.deepEqual(review(repositoryRuleset(livePolicy, name)), review(livePolicy.main_ruleset));
    }
    const stricter = structuredClone(wanted);
    review(stricter).required_approving_review_count = 2;
    review(stricter).dismiss_stale_reviews_on_push = true;
    assert.deepEqual(strengthenRuleset(stricter, wanted), strengthenRuleset(null, stricter));
  });

  test('rejects malformed exceptions and keeps legacy writes disabled', async () => {
    const entry = { repo: template, reason: 'Customer releases require code-owner review.' };
    for (const invalid of [{ [template]: true }, [null], [{ ...entry, repo: 'not-registered' }],
      [{ ...entry, reason: ' ' }], [{ ...entry, bypass: true }], [entry, entry]]) {
      assert.throws(() => validateRequiredChecks({ ...livePolicy, code_owner_review_required_repositories: invalid }, liveInventory));
    }
    const reviewOnly = { ...structuredClone(baseline), code_owner_review_required_repositories: [entry] };
    const inventory = { schema_version: 1, owner: 'Living-Proof-Labs', repositories: [template] };
    const api = new Proxy({}, { get() { throw new Error('API must not be called'); } });
    await assert.rejects(legacyRun({ policy: reviewOnly, org: inventory.owner, dryRun: true, api }), /legacy full-policy/);
    assert.throws(() => legacySync({ policy: reviewOnly, inventory, flags: { apply: true }, api }), /protected inventory/);
  });

  test('the read-only audit passes the live shape and reports either missing review safeguard', async () => {
    const fullName = `Living-Proof-Labs/${template}`;
    const repo = { id: 1, full_name: fullName, default_branch: 'main', archived: false, disabled: false, visibility: 'public' };
    const live = { ...repositoryRuleset(livePolicy, template), id: 29164960, source_type: 'Repository', source: fullName };
    const api = { async get(endpoint) {
      if (endpoint.endsWith(`/${template}`)) return repo;
      if (endpoint.includes('/rulesets?') && endpoint.includes('&page=1&')) {
        return [{ id: live.id, name: live.name, source: live.source, source_type: live.source_type }];
      }
      if (endpoint.includes('/rulesets?')) return [];
      if (endpoint.endsWith(`/rulesets/${live.id}`)) return structuredClone(live);
      throw new Error('Unexpected read: ' + endpoint);
    } };
    const prior = `${fullName}\n  main ruleset: different\n1 difference(s) found; 0 error(s).\n`;
    assert.match(await annotateRulesets(prior, livePolicy, liveInventory, api), /main ruleset: matches[\s\S]*0 difference/);
    review(live).required_approving_review_count = 0;
    assert.match(await annotateRulesets(prior, livePolicy, liveInventory, api), /main ruleset: different[\s\S]*1 difference/);
    review(live).required_approving_review_count = 1;
    review(live).require_code_owner_review = false;
    assert.match(await annotateRulesets(prior, livePolicy, liveInventory, api), /main ruleset: different[\s\S]*1 difference/);
  });
});
describe('Merge-queue enrollment', () => {
  test('queued required checks drop the up-to-date rule and add a merge queue only for the enrolled repository', () => {
    validateRequiredChecks(queuedPolicy(), inventory);
    assert.deepEqual(repositoryRuleset(queuedPolicy(), 'website'), baseline.main_ruleset);
    const rules = repositoryRuleset(queuedPolicy(), '.github').rules;
    assert.deepEqual(rules.at(-2).parameters, queuedChecks());
    assert.deepEqual(rules.at(-1), { type: 'merge_queue', parameters: queue() });
  });
  test('strict required checks remain required without a queue, and a queue permits explicit strict policy', () => {
    const missingQueue = queuedPolicy(); delete missingQueue.merge_queue_by_repository;
    assert.throws(() => validateRequiredChecks(missingQueue, inventory));
    const stillStrict = queuedPolicy(); stillStrict.required_checks_by_repository['.github'].strict_required_status_checks_policy = true;
    validateRequiredChecks(stillStrict, inventory);
    const squash = queuedPolicy(); squash.merge_queue_by_repository['.github'].merge_method = 'SQUASH';
    assert.throws(() => validateRequiredChecks(squash, inventory));
  });
  test('existing merge-queue settings are strengthened and a method conflict is refused', () => {
    const previous = queue(); previous.check_response_timeout_minutes = 30; previous.grouping_strategy = 'HEADGREEN'; previous.max_entries_to_build = 2;
    const next = strengthenMergeQueue(previous, queue());
    assert.equal(next.check_response_timeout_minutes, 60);
    assert.equal(next.grouping_strategy, 'ALLGREEN');
    assert.equal(next.max_entries_to_build, 5);
    previous.merge_method = 'REBASE';
    assert.throws(() => strengthenMergeQueue(previous, queue()), /method conflicts/);
  });
  test('a queued enrollment preserves an existing strict pin and extra checks', () => {
    const existing = structuredClone(baseline.main_ruleset);
    existing.rules.push({ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'extra', integration_id: 77 }], strict_required_status_checks_policy: true, do_not_enforce_on_create: false } });
    const next = strengthenRuleset(existing, repositoryRuleset(queuedPolicy(), '.github'));
    const checksRule = next.rules.find(r => r.type === 'required_status_checks');
    assert.equal(checksRule.parameters.strict_required_status_checks_policy, true);
    assert.deepEqual(checksRule.parameters.required_status_checks.map(c => c.context), ['extra', 'Repository verification gate']);
    assert.deepEqual(next.rules.find(r => r.type === 'merge_queue').parameters, queue());
  });
});

describe('Ruleset create readback', () => {
  const name = 'verification-reports-action';
  const inv = { owner: 'Living-Proof-Labs', repositories: [name] };
  const createPolicy = () => ({ ...structuredClone(baseline), merge_queue_by_repository: { [name]: queue() } });
  const repo = { id: 1468383587, full_name: `Living-Proof-Labs/${name}`, default_branch: 'main', archived: false, disabled: false, visibility: 'public' };
  function client(alter, { hideLists = 0, notFoundGets = 0, serverErrors = 0 } = {}) {
    let state = null;
    let hiddenLists = 0;
    let hiddenGets = 0;
    let serverErrorReads = 0;
    const writes = [];
    const api = {
      async get(path) {
        if (path.endsWith(`/${name}`)) return repo;
        if (state && path.includes('/rulesets') && serverErrorReads < serverErrors) {
          serverErrorReads += 1;
          const error = new Error('Server Error');
          error.status = 502;
          throw error;
        }
        if (path.includes('/rulesets?')) {
          if (!state || hiddenLists < hideLists) {
            if (state) hiddenLists += 1;
            return [];
          }
          return [{ id: state.id, name: state.name, source: repo.full_name, source_type: 'Repository' }];
        }
        if (state && path.endsWith(`/rulesets/${state.id}`)) {
          if (hiddenGets < notFoundGets) {
            hiddenGets += 1;
            const error = new Error('Not Found');
            error.status = 404;
            throw error;
          }
          return structuredClone(state);
        }
        throw new Error(`unexpected read ${path}`);
      },
      async write(method, path, body) {
        writes.push({ method, path, body });
        state = {
          id: 27935581, source_type: 'Repository', source: repo.full_name, ...structuredClone(body),
          conditions: { ref_name: { exclude: [], include: ['~DEFAULT_BRANCH'] } }
        };
        const pull = state.rules.find(rule => rule.type === 'pull_request');
        // Exact pull-request object returned by GET after the 2026-11-23 creates.
        pull.parameters = {
          required_approving_review_count: pull.parameters.required_approving_review_count,
          dismiss_stale_reviews_on_push: false,
          required_reviewers: [],
          require_code_owner_review: false,
          dismissal_restriction: { enabled: false, allowed_actors: [] },
          require_last_push_approval: false,
          required_review_thread_resolution: false,
          require_extra_approval_for_unattributed_changes: true,
          allowed_merge_methods: ['merge']
        };
        alter?.(state);
      }
    };
    return { api, writes };
  }
  test('POST readback accepts echoed empty reviewers and inert pull-request defaults', async () => {
    const { api, writes } = client();
    const p = createPolicy();
    const approved = await rulesetPlan(api, inv, name, p);
    assert.equal(approved.before, null);
    assert.equal(approved.write.method, 'POST');
    assert.deepEqual(approved.write.body.bypass_actors, []);
    const sent = approved.write.body.rules.find(rule => rule.type === 'pull_request').parameters;
    assert.equal(Object.hasOwn(sent, 'required_reviewers'), false);
    assert.equal(Object.hasOwn(sent, 'dismissal_restriction'), false);
    assert.equal(Object.hasOwn(sent, 'require_extra_approval_for_unattributed_changes'), false);
    const result = await applyRuleset(api, inv, name, p, approved);
    assert.equal(result.status, 'verified');
    assert.equal(writes.length, 1);
    const again = await rulesetPlan(api, inv, name, p);
    assert.equal(again.write, null);
    await applyRuleset(api, inv, name, p, again);
    assert.equal(writes.length, 1);
  });
  test('a written pull-request value that reads back differently fails with a diff', async () => {
    const { api, writes } = client(state => {
      state.rules.find(rule => rule.type === 'pull_request').parameters.required_approving_review_count = 2;
    });
    const p = createPolicy();
    const approved = await rulesetPlan(api, inv, name, p);
    await assert.rejects(applyRuleset(api, inv, name, p, approved), /Ruleset readback failed[\s\S]*Diff: rules\[2\]\.parameters\.required_approving_review_count: read 2 != written 0/);
    assert.equal(writes.length, 1);
  });
  test('null bypass_actors is unreadable and passes readback', async () => {
    const { api, writes } = client(state => { state.bypass_actors = null; });
    const p = createPolicy();
    const approved = await rulesetPlan(api, inv, name, p);
    assert.equal((await applyRuleset(api, inv, name, p, approved)).status, 'verified');
    assert.equal(writes.length, 1);
  });
  test('absent bypass_actors is unreadable and passes readback', async () => {
    const { api, writes } = client(state => { delete state.bypass_actors; });
    const p = createPolicy();
    const approved = await rulesetPlan(api, inv, name, p);
    assert.equal((await applyRuleset(api, inv, name, p, approved)).status, 'verified');
    assert.equal(writes.length, 1);
  });
  test('a different readable bypass_actors fails', async () => {
    const waits = [];
    const { api, writes } = client(state => {
      state.bypass_actors = [{ actor_id: 5, actor_type: 'Team', bypass_mode: 'always' }];
    });
    const p = createPolicy();
    const approved = await rulesetPlan(api, inv, name, p);
    await assert.rejects(applyRuleset(api, inv, name, p, approved, { wait: async ms => { waits.push(ms); } }), /Ruleset readback failed[\s\S]*Diff:[\s\S]*bypass_actors/);
    assert.deepEqual(waits, []);
    assert.equal(writes.length, 1);
  });
  test('a ruleset that is not found, then found and matching, passes', async () => {
    const waits = [];
    const { api, writes } = client(undefined, { notFoundGets: 1 });
    const p = createPolicy();
    const approved = await rulesetPlan(api, inv, name, p);
    assert.equal((await applyRuleset(api, inv, name, p, approved, { wait: async ms => { waits.push(ms); } })).status, 'verified');
    assert.deepEqual(waits, [rulesetReadbackDelays[0]]);
    assert.equal(writes.length, 1);
  });
  test('a ruleset that stays missing fails after the bounded reads', async () => {
    const waits = [];
    const { api, writes } = client(undefined, { hideLists: 10 });
    const p = createPolicy();
    const approved = await rulesetPlan(api, inv, name, p);
    await assert.rejects(applyRuleset(api, inv, name, p, approved, { wait: async ms => { waits.push(ms); } }), /Ruleset readback failed; ruleset was not found after 4 attempts/);
    assert.deepEqual(waits, rulesetReadbackDelays);
    assert.equal(writes.length, 1);
  });
  test('a persistent ruleset HTTP 5xx fails with the status', async () => {
    const waits = [];
    const { api, writes } = client(undefined, { serverErrors: 10 });
    const p = createPolicy();
    const approved = await rulesetPlan(api, inv, name, p);
    await assert.rejects(applyRuleset(api, inv, name, p, approved, { wait: async ms => { waits.push(ms); } }), error => {
      assert.match(error.message, /Ruleset readback failed; HTTP 5xx \(status 502\) after 4 attempts/);
      assert.doesNotMatch(error.message, /not found/);
      return true;
    });
    assert.deepEqual(waits, rulesetReadbackDelays);
    assert.equal(writes.length, 1);
  });
  test('a stable mismatch is not retried', async () => {
    const waits = [];
    const { api, writes } = client(state => {
      state.rules.find(rule => rule.type === 'pull_request').parameters.required_approving_review_count = 2;
    });
    const p = createPolicy();
    const approved = await rulesetPlan(api, inv, name, p);
    await assert.rejects(applyRuleset(api, inv, name, p, approved, { wait: async ms => { waits.push(ms); } }), /Ruleset readback failed[\s\S]*Diff: rules\[2\]\.parameters\.required_approving_review_count: read 2 != written 0/);
    assert.deepEqual(waits, []);
    assert.equal(writes.length, 1);
  });
});

describe('Complete verification gate', () => {
  const evidence = (event, imageChanged = 'true') => Object.fromEntries(verificationJobs.map(job => [job, { result: (job === 'pypi-reconcile' && event !== 'push') || (job === 'browser-development' && imageChanged !== 'true') || (job === 'trusted-repository-settings' && (event === 'pull_request' || event === 'merge_group')) || (job === 'repository-settings' && event !== 'pull_request' && event !== 'merge_group') ? 'skipped' : 'success' }]));
  for (const event of ['pull_request', 'merge_group', 'push', 'schedule', 'workflow_dispatch']) {
    for (const imageChanged of ['true', 'false']) {
      test(`${event} (imageChanged=${imageChanged}): only documented event-specific skips pass`, () => verifyResults(evidence(event, imageChanged), event, { imageChanged }));
      for (const result of ['failure', 'cancelled', 'skipped', 'neutral', undefined]) test(`${event} (imageChanged=${imageChanged}): ${result ?? 'missing'} applicable evidence fails`, () => {
        for (const job of verificationJobs.filter(j => evidence(event, imageChanged)[j].result === 'success')) {
          const needs = evidence(event, imageChanged); needs[job].result = result; assert.throws(() => verifyResults(needs, event, { imageChanged }));
        }
      });
    }
  }
  test('missing, extra jobs, unsupported events, invalid imageChanged and invalid JSON-shaped evidence fail', () => {
    const needs = evidence('pull_request'); delete needs.verify; assert.throws(() => verifyResults(needs, 'pull_request', { imageChanged: 'true' }));
    assert.throws(() => verifyResults({...evidence('pull_request'), extra: {result:'success'}}, 'pull_request', { imageChanged: 'true' }));
    for (const bad of [null, [], {}]) assert.throws(() => verifyResults(bad, 'pull_request', { imageChanged: 'true' }));
    assert.throws(() => verifyResults(evidence('push'), 'issue_comment', { imageChanged: 'true' }));
    for (const badFlag of [undefined, '', 'yes']) assert.throws(() => verifyResults(evidence('push'), 'push', { imageChanged: badFlag }));
    assert.throws(() => verifyResults(evidence('push', 'false'), 'push', { imageChanged: 'true' }));
    assert.throws(() => verifyResults(evidence('push', 'true'), 'push', { imageChanged: 'false' }));
  });
  test('workflow aggregate always runs and consumes every other verification job', () => {
    // Release and post-release image publish/verify jobs are not verification evidence: they run after the gate.
    const postGateJobs = ['verification-gate', 'release', 'publish-browser-development', 'verify-browser-development', 'publish-browser-development-release'];
    const workflow = readFileSync(new URL('../../.github/workflows/verify.yml', import.meta.url), 'utf8');
    const jobs = [...workflow.matchAll(/^  ([\w-]+):$/gm)].map(m => m[1]).filter(j => !postGateJobs.includes(j) && !['pull_request','merge_group','push','schedule','workflow_dispatch'].includes(j));
    assert.deepEqual(jobs.sort(), [...verificationJobs].sort());
    const gate = workflow.split('  verification-gate:')[1];
    assert.match(gate, /if: always\(\)/); assert.match(gate, /toJSON\(needs\)/);
    const needs = gate.match(/needs: \[([^\]]+)\]/)[1].split(',').map(s => s.trim());
    assert.deepEqual(needs.sort(), [...verificationJobs].sort());
    assert.match(gate, /run: node tools\/github\/verification-gate.mjs/);
  });
});

describe('Strict queued required-check candidate', () => {
  // Inline candidate (formerly the #141 livingproof-verification proposal, removed when that
  // repository was archived) keeps strict queued enrollment covered on a registered repository.
  const repo = 'livingproof-worlds';
  // Repositories enrolled on 29 November 2026 with their always-running merge_group completeness gate.
  const GATED = ['livingproof-reporter', 'livingproof-results', 'livingproof-results-github-actions', 'livingproof-robot', 'livingproof-sim', 'pypi-action', 'release-action', 'report-action', 'verify-action', 'collaboration-guidelines', 'living-proof-labs.github.io', 'livingproof', 'livingproof-common', 'livingproof-evaluator', 'livingproof-evaluator-mcp', 'livingproof-evaluator-run', 'livingproof-evaluator-scenario', 'livingproof-sim-mujoco', 'livingproof-verifier', 'livingproof-worlds', 'robot-capability-specs', 'website'];
  const enrolled = JSON.parse(readFileSync(new URL('../../config/github/repository-policy.json', import.meta.url)));
  // The candidate is judged against the policy as it was before this repository was enrolled.
  const active = structuredClone(enrolled);
  delete active.required_checks_by_repository[repo];
  const proposal = { [repo]: { required_status_checks: ['checks', 'bundle-release-engine', 'renovate', 'verification'].map(context => ({ context, integration_id: 15368 })), strict_required_status_checks_policy: true, do_not_enforce_on_create: false } };
  const candidate = () => ({ ...structuredClone(active), required_checks_by_repository: { ...structuredClone(active.required_checks_by_repository), ...structuredClone(proposal) } });
  const fleet = { owner: 'Living-Proof-Labs', repositories: Object.keys(active.merge_queue_by_repository) };
  test('candidate retains all four independent contexts without active enrollment', () => {
    assert.equal(active.required_checks_by_repository[repo], undefined);
    assert.deepEqual(
      enrolled.required_checks_by_repository['livingproof-sim-gazebo'].required_status_checks,
      [{ context: 'Gazebo verification gate', integration_id: 15368 }],
    );
    assert.deepEqual(enrolled.required_checks_by_repository[repo].required_status_checks, [{ context: 'Repository verification gate', integration_id: 15368 }]);
    assert.deepEqual(Object.keys(enrolled.required_checks_by_repository).sort(), ['.github', ...GATED, 'example-robotis-burger', 'livingproof-booster-t1', 'livingproof-evaluator-health', 'livingproof-sim-gazebo', 'livingproof-template', 'livingproof-unitree-g1', 'livingproof-unitree-go1', 'livingproof-venue-auditorium', 'release-qualification', 'verification-report-template'].sort());
    assert.deepEqual(proposal[repo].required_status_checks.map(c => c.context), ['checks', 'bundle-release-engine', 'renovate', 'verification']);
    validateRequiredChecks(candidate(), fleet);
  });
  test('strict queued candidate preserves additional checks, PR protections and empty bypass', () => {
    const desired = repositoryRuleset(candidate(), repo);
    const previous = repositoryRuleset(active, repo);
    previous.rules.find(r => r.type === 'pull_request').parameters.required_approving_review_count = 2;
    previous.rules.push({type: 'required_status_checks', parameters: {required_status_checks: [{context: 'extra', integration_id: 77}], strict_required_status_checks_policy: false, do_not_enforce_on_create: false}});
    const next = strengthenRuleset(previous, desired);
    const checks = next.rules.find(r => r.type === 'required_status_checks').parameters;
    assert.equal(checks.strict_required_status_checks_policy, true);
    assert.equal(checks.do_not_enforce_on_create, false);
    assert.deepEqual(checks.required_status_checks, [{context: 'extra', integration_id: 77}, ...proposal[repo].required_status_checks]);
    assert.deepEqual(next.bypass_actors, []);
    assert.equal(next.rules.find(r => r.type === 'pull_request').parameters.required_approving_review_count, 2);
    assert.deepEqual(next.rules.find(r => r.type === 'merge_queue'), previous.rules.find(r => r.type === 'merge_queue'));
    assert.equal(next.rules.find(r => r.type === 'merge_queue').parameters.grouping_strategy, 'ALLGREEN');
    assert.deepEqual(strengthenRuleset(next, desired), next);
  });
  test('non-strict queued policy never weakens a stricter observed ruleset', () => {
    const desired = repositoryRuleset(active, '.github');
    const previous = structuredClone(desired);
    previous.rules.find(r => r.type === 'required_status_checks').parameters.strict_required_status_checks_policy = true;
    const next = strengthenRuleset(previous, desired);
    assert.deepEqual(next, previous);
    assert.deepEqual(strengthenRuleset(next, desired), next);
  });
  test('every candidate context rejects an absent or untrusted source and creation exemptions', () => {
    for (let i = 0; i < 4; i++) for (const source of [undefined, null, 1, 15369, '15368']) {
      const p = candidate(); p.required_checks_by_repository[repo].required_status_checks[i].integration_id = source;
      assert.throws(() => validateRequiredChecks(p, fleet), /15368/);
      assert.throws(() => repositoryRuleset(p, repo), /15368/);
    }
    for (const exempt of [undefined, true]) {
      const p = candidate(); p.required_checks_by_repository[repo].do_not_enforce_on_create = exempt;
      assert.throws(() => validateRequiredChecks(p, fleet), /creation/);
    }
  });
});
