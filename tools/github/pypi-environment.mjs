// SPDX-License-Identifier: Apache-2.0
import { isDeepStrictEqual as equal } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';

// Scoped controllers allocate one complete recheck per planned mutation.
// The default retains the existing standalone helper behavior.
// The first recheck exceeds the observed max-age/s-maxage=60 seconds.
// This is an observation allowance, not proof of the origin consistency mechanism.
const stabilizationDelays = [65000, 5000];
const changedOperations = plans => plans.reduce((n, p) => n + (p.change ? (p.before ? 1 : 2) : 0), 0);
export const pypiReadbacks = plans => ({ remaining: plans ? changedOperations(plans) : 2,
  perMutation: plans ? 1 : 2, diagnostics: [], wait: sleep });

const selection = { protected_branches: false, custom_branch_policies: true };
const desired = { name: 'main', type: 'branch' };
export function validatePypi(policy, inventory) {
  const entries = policy.pypi_environments;
  if (entries === undefined) return;
  if (!Array.isArray(entries) || !entries.length || new Set(entries).size !== entries.length ||
      entries.some(n => !inventory.repositories.includes(n))) throw new Error('pypi_environments must uniquely name inventoried package repositories.');
}
export const managesPypi = (policy, name) => policy.pypi_environments?.includes(name) === true;

// A token argument authenticates every read, including rate_limit, so
// requireBudget measures that token's core budget. Reconcile and apply pass
// the App token the workflow already holds. A reader built without a token
// stays anonymous and does not read GH_TOKEN from the environment.
// Never treat a permission failure as absence; only a complete environment
// list establishes absence.
export function publicEnvironmentReader(fetchImpl = globalThis.fetch, token) {
  const headers = extra => ({ Accept: 'application/vnd.github+json', 'Cache-Control': 'no-cache', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...extra });
  const budgetKind = token ? 'Authenticated' : 'Public';
  return {
    async requireBudget(required) {
      const response = await fetchImpl('https://api.github.com/rate_limit', { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(30000), headers: headers() });
      if (!response.ok) throw new Error(`${budgetKind} rate budget unavailable: HTTP ${response.status}; no writes.`);
      // resources.core is the token's core budget when the request is authenticated.
      const core = (await response.json()).resources?.core;
      if (!Number.isSafeInteger(core?.remaining) || !Number.isSafeInteger(core?.limit) || !Number.isSafeInteger(core?.reset) || core.remaining < required || core.remaining > core.limit || core.remaining < 0 || core.reset <= Math.floor(Date.now() / 1000)) throw new Error(`${budgetKind} rate budget insufficient/unverified: need ${required}, remaining ${core?.remaining ?? 'unknown'}, reset ${core?.reset ?? 'unknown'}; wait for reset and rerun this protected phase; no writes.`);
      return { required, remaining: core.remaining, reset: core.reset };
    },
    async get(resource, { observations } = {}) {
    if (!/^\/repos\/Living-Proof-Labs\/[A-Za-z0-9_.-]+(?:\/environments(?:\/pypi(?:\/deployment-branch-policies)?)?)?(?:\?per_page=100&page=[1-9][0-9]*)?$/.test(resource)) throw new Error('Public environment read outside scope.');
    const response = await fetchImpl(`https://api.github.com${resource}`, {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(30000), headers: headers({ 'X-GitHub-Api-Version': '2022-11-28' })
    });
    if (observations) observations.push({ resource, status: response.status,
      headers: Object.fromEntries(['date', 'age', 'cache-control', 'etag', 'x-github-request-id']
        .map(name => [name, response.headers?.get(name)?.slice(0, 256)]).filter(([,value]) => value != null)) });
    if (!response.ok) {
      const error = new Error(`${budgetKind} environment GET ${resource}: HTTP ${response.status}; state unverified.`);
      error.status = response.status;
      throw error;
    }
    const value = await response.json();
    if (value === null) throw new Error("Null public response is unverified, not a 404.");
    return value;
  } };
}
// One bounded page is sufficient for this exact main-only policy. Oversized
// existing policy sets require owner review, never unbudgeted pagination.
export function validatePublicRepository(repo, inventory, name) {
  if (inventory.owner !== 'Living-Proof-Labs' || !inventory.repositories.includes(name) || repo.full_name !== `${inventory.owner}/${name}` || repo.visibility !== 'public' || repo.archived !== false || repo.disabled !== false || repo.default_branch !== 'main') throw new Error('Active public repository with main required for environment policy.');
}
export async function pypiSnapshot(reader, inventory, name, repository) {
  const base = `/repos/${inventory.owner}/${name}`;
  validatePublicRepository(repository ?? await reader.get(base), inventory, name);
  const environments = []; let total;
  for (let page = 1; page <= 10; page++) {
    const data = await reader.get(`${base}/environments?per_page=100&page=${page}`);
    if (!Array.isArray(data?.environments) || !Number.isSafeInteger(data.total_count) || data.total_count < 0 || data.environments.length > 100 || (total !== undefined && total !== data.total_count)) throw new Error('Incomplete environment discovery.');
    total = data.total_count; environments.push(...data.environments);
    if (environments.length === total) break;
    if (environments.length > total || !data.environments.length || page === 10) throw new Error('Incomplete environment pagination.');
  }
  if (environments.some(e => !Number.isSafeInteger(e.id) || typeof e.name !== 'string' || !e.name) || new Set(environments.map(e => e.id)).size !== environments.length || new Set(environments.map(e => e.name.toLowerCase())).size !== environments.length) throw new Error('Invalid environment discovery identities.');
  const env = environments.find(e => e.name.toLowerCase() === 'pypi');
  if (!env) return null;
  return snapshotFromEnvironment(reader, base, env);
}
function environmentState(env) {
  if (!Number.isSafeInteger(env.id) || env.id <= 0 || env.name !== 'pypi' || !Array.isArray(env.protection_rules)) throw new Error('Environment identity or protections unverified.');
  const mode = env.deployment_branch_policy;
  if (mode !== null && (!mode || typeof mode.protected_branches !== 'boolean' || typeof mode.custom_branch_policies !== 'boolean' || mode.protected_branches && mode.custom_branch_policies)) throw new Error('Unknown deployment branch policy.');
  return { id: env.id, selection: mode, protections: env.protection_rules, can_admins_bypass: env.can_admins_bypass };
}
async function snapshotFromEnvironment(reader, base, env, options) {
  const state = environmentState(env);
  const data = await reader.get(`${base}/environments/pypi/deployment-branch-policies?per_page=100&page=1`, options);
  const branches = data?.branch_policies;
  if (!Array.isArray(branches) || !Number.isSafeInteger(data.total_count) || data.total_count !== branches.length || branches.length > 100) throw new Error('Incomplete or oversized policy pagination.');
  if (branches.some(b => !Number.isSafeInteger(b.id) || b.id <= 0 || typeof b.name !== 'string' || !b.name || !['branch', 'tag'].includes(b.type)) || new Set(branches.map(b => b.id)).size !== branches.length) throw new Error('Branch/tag identity unverified or duplicate.');
  return { ...state,
    branches: branches.map(({id, name, type}) => ({id, name, type})).sort((a,b) => a.id-b.id) };
}
// Reserve one complete GET-only recheck per planned mutation. Write requests use
// the existing App budget; these bounds cover the GET-only environment reads,
// which use the caller's token when one is passed.
export function pypiReadBudget(plans) {
  let reads = 0;
  for (const plan of plans) {
    if (!plan || plan.blocked) throw new Error('Unverified/blocked pypi plan; no writes.');
    reads += plan.before ? 2 : 1;
    if (!plan.change) continue;
    if (!plan.before) reads += 4; // restrictive create + main, two readbacks
    else reads += 2; // restrictive empty environment: add main and read back
  }
  return reads + 2 * changedOperations(plans);
}
const correct = s => s && equal(s.selection, selection) && s.branches.length === 1 && s.branches[0].name === 'main' && s.branches[0].type === 'branch';
export async function pypiPlan(reader, inventory, name, repository) {
  const before = await pypiSnapshot(reader, inventory, name, repository);
  const blocked = before && !equal(before.selection, selection)
    ? 'Existing pypi uses another selection mode; owner correction and a fresh preview required.'
    : before && before.branches.length > 0 && !correct(before)
      ? 'Unexpected existing pypi drift; initial rollout permits only no-op, absent creation, or restrictive empty resume. No destructive correction authorized.' : null;
  return { before, change: !correct(before), blocked, desired: { environment: 'pypi', selection, branches: [desired] } };
}
function protectionState(s) {
  return { bypass: s?.can_admins_bypass, protections: s?.protections.filter(p => p.type !== 'branch_policy') };
}
export async function applyPypi(api, reader, inventory, name, expected, policy, repository, validatedPlan, readbacks = pypiReadbacks(), beforeWrite = async()=>{}) {
  validatePypi(policy, inventory);
  if (!managesPypi(policy, name)) throw new Error('Unenrolled pypi write refused.');
  const fresh = validatedPlan ?? await pypiPlan(reader, inventory, name, repository);
  if (!equal(fresh, expected)) throw new Error('pypi state changed since preview; review a fresh plan.');
  if (fresh.blocked) throw new Error(fresh.blocked);
  if (!fresh.change) return fresh;
  const base = `/repos/${inventory.owner}/${name}/environments/pypi`;
  let current = fresh.before;
  async function write(method, endpoint, body, verify) {
    const before = structuredClone(current);
    await beforeWrite();
    const response = await api.write(method, endpoint, body); // exactly once
    let expected;
    if (method === 'PUT') {
      expected = { ...environmentState(response), branches: [] };
    } else {
      if (!Number.isSafeInteger(response?.id) || response.id <= 0 || response.name !== 'main' || response.type !== 'branch') throw new Error('Invalid pypi branch write response; stop, no automatic write retry.');
      expected = { ...before, branches: [{ id: response.id, ...desired }] };
    }
    if (!verify(expected)) throw new Error('Unsafe pypi write response; stop, no automatic write retry.');
    const diagnostic = { repository: name, method, before, expected, attempts: [], outcome: 'unverified' };
    readbacks.diagnostics.push(diagnostic);
    const comparable = s => s && ({ id: s.id, selection: s.selection, ...protectionState(s), branches: s.branches });
    for (let attempt = 0; ; attempt++) {
      const observation = { attempt: attempt + 1, delay_ms: attempt ? stabilizationDelays[attempt - 1] : 0, http: [] };
      diagnostic.attempts.push(observation);
      try {
        if (observation.delay_ms) await readbacks.wait(observation.delay_ms);
        let env;
        try { env = await reader.get(base, { observations: observation.http }); }
        catch (error) {
          // Only a post-create targeted 404 may be the already-proven absent
          // pre-write state. Preview discovery never infers absence from 404.
          if (before === null && error.status === 404) env = null;
          else throw error;
        }
        observation.observed = env === null ? null : await snapshotFromEnvironment(reader, `/repos/${inventory.owner}/${name}`, env, { observations: observation.http });
      } catch (error) {
        observation.error = error.message; diagnostic.outcome = 'read-error'; break;
      }
      const after = observation.observed;
      if (equal(comparable(after), comparable(expected))) {
        diagnostic.outcome = attempt ? 'converged' : 'matched'; current = after; return;
      }
      if (!equal(comparable(after), comparable(before))) { diagnostic.outcome = 'unexpected-state'; break; }
      if (attempt >= (readbacks.perMutation ?? 2) || readbacks.remaining === 0) { diagnostic.outcome = 'exhausted'; break; }
      readbacks.remaining--;
    }
    throw new Error(`pypi readback mismatch; stop, no automatic write retry. ${JSON.stringify(diagnostic)}`);
  }
  if (!current) {
    await write('PUT', base, { deployment_branch_policy: selection }, s => equal(s.selection, selection) && s.branches.length === 0);
  }
  // Initial rollout never deletes or changes an existing grant.
  if (!current.branches.length) await write('POST', `${base}/deployment-branch-policies`, desired, correct);
  if (!correct(current)) throw new Error('pypi policy remains noncompliant.');
  return { before: current, change: false, blocked: null, desired: fresh.desired };
}
