// SPDX-License-Identifier: Apache-2.0
import { isDeepStrictEqual as equal } from 'node:util';

const selection = { protected_branches: false, custom_branch_policies: true };
const desired = { name: 'main', type: 'branch' };
export function validatePypi(policy, inventory) {
  const entries = policy.pypi_environments;
  if (entries === undefined) return;
  if (!Array.isArray(entries) || !entries.length || new Set(entries).size !== entries.length ||
      entries.some(n => !inventory.repositories.includes(n))) throw new Error('pypi_environments must uniquely name inventoried package repositories.');
}
export const managesPypi = (policy, name) => policy.pypi_environments?.includes(name) === true;

// A separate credential-free transport: never fall back from permission failure
// to inferred absence. Successful complete lists alone establish absence.
export function publicEnvironmentReader(fetchImpl = globalThis.fetch) {
  return { async get(resource) {
    if (!/^\/repos\/Living-Proof-Labs\/[A-Za-z0-9_.-]+(?:\/environments(?:\/pypi(?:\/deployment-branch-policies)?)?)?(?:\?per_page=100&page=[1-9][0-9]*)?$/.test(resource)) throw new Error('Public environment read outside scope.');
    const response = await fetchImpl(`https://api.github.com${resource}`, {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(30000), headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }
    });
    if (!response.ok) throw new Error(`Public environment GET ${resource}: HTTP ${response.status}; state unverified.`);
    return response.json();
  } };
}
async function list(reader, resource, field) {
  const rows = []; let total;
  for (let page = 1; page <= 10; page++) {
    const data = await reader.get(`${resource}?per_page=100&page=${page}`);
    if (!Number.isSafeInteger(data.total_count) || data.total_count < 0 || !Array.isArray(data[field]) ||
        data[field].length > 100 || (total !== undefined && total !== data.total_count)) throw new Error('Incomplete or changing environment pagination.');
    total = data.total_count; rows.push(...data[field]);
    if (rows.length === total) {
      if (rows.some(r => !Number.isSafeInteger(r.id) || r.id <= 0) || new Set(rows.map(r => r.id)).size !== rows.length) throw new Error('Invalid or duplicate environment records.');
      return rows;
    }
    if (rows.length > total || !data[field].length) break;
  }
  throw new Error('Environment pagination incomplete or exceeds bound.');
}
export async function pypiSnapshot(reader, inventory, name) {
  if (inventory.owner !== 'Living-Proof-Labs' || !inventory.repositories.includes(name)) throw new Error('Unregistered environment target.');
  const base = `/repos/${inventory.owner}/${name}`;
  const repo = await reader.get(base);
  if (repo.full_name !== `${inventory.owner}/${name}` || repo.visibility !== 'public' || repo.archived !== false || repo.disabled !== false || repo.default_branch !== 'main') throw new Error('Active public repository with main required for environment policy.');
  const environments = await list(reader, `${base}/environments`, 'environments');
  if (environments.some(e => typeof e.name !== 'string' || !e.name) || new Set(environments.map(e => e.name.toLowerCase())).size !== environments.length) throw new Error('Invalid environment names.');
  const matches = environments.filter(e => typeof e.name === 'string' && e.name.toLowerCase() === 'pypi');
  if (!matches.length) return null;
  if (matches.length !== 1 || matches[0].name !== 'pypi') throw new Error('Ambiguous pypi environment identity.');
  const env = await reader.get(`${base}/environments/pypi`);
  if (env.id !== matches[0].id || env.name !== 'pypi' || !Array.isArray(env.protection_rules)) throw new Error('Environment identity or protections unverified.');
  const mode = env.deployment_branch_policy;
  if (mode !== null && (!mode || typeof mode.protected_branches !== 'boolean' || typeof mode.custom_branch_policies !== 'boolean' || mode.protected_branches && mode.custom_branch_policies)) throw new Error('Unknown deployment branch policy.');
  const branches = await list(reader, `${base}/environments/pypi/deployment-branch-policies`, 'branch_policies');
  if (branches.some(b => typeof b.name !== 'string' || !b.name || !['branch', 'tag'].includes(b.type))) throw new Error('Branch/tag identity unverified.');
  return { id: env.id, selection: mode, protections: env.protection_rules, can_admins_bypass: env.can_admins_bypass,
    branches: branches.map(({id, name, type}) => ({id, name, type})).sort((a,b) => a.id-b.id) };
}
const correct = s => s && equal(s.selection, selection) && s.branches.length === 1 && s.branches[0].name === 'main' && s.branches[0].type === 'branch';
export async function pypiPlan(reader, inventory, name) {
  const before = await pypiSnapshot(reader, inventory, name);
  const blocked = before && !equal(before.selection, selection)
    ? 'Existing pypi uses another selection mode; owner correction and a fresh preview required. Environment PUT cannot prove preservation of every non-managed protection.' : null;
  return { before, change: !correct(before), blocked, desired: { environment: 'pypi', selection, branches: [desired] } };
}
function protectionState(s) {
  return { bypass: s?.can_admins_bypass, protections: s?.protections.filter(p => p.type !== 'branch_policy') };
}
export async function applyPypi(api, reader, inventory, name, expected, policy) {
  validatePypi(policy, inventory);
  if (!managesPypi(policy, name)) throw new Error('Unenrolled pypi write refused.');
  const fresh = await pypiPlan(reader, inventory, name);
  if (!equal(fresh, expected)) throw new Error('pypi state changed since preview; review a fresh plan.');
  if (fresh.blocked) throw new Error(fresh.blocked);
  if (!fresh.change) return fresh;
  const base = `/repos/${inventory.owner}/${name}/environments/pypi`;
  let current = fresh.before;
  async function write(method, endpoint, body, verify) {
    if (!equal(await pypiSnapshot(reader, inventory, name), current)) throw new Error('pypi state changed before write.');
    await api.write(method, endpoint, body);
    const after = await pypiSnapshot(reader, inventory, name);
    if (!after || (current && (after.id !== current.id || !equal(protectionState(after), protectionState(current)))) || !verify(after)) throw new Error('pypi readback mismatch; stop, no automatic write retry.');
    current = after;
  }
  if (!current) {
    await write('PUT', base, { deployment_branch_policy: selection }, s => equal(s.selection, selection) && s.branches.length === 0);
  }
  // Remove every non-main branch and every tag before adding main. Never create
  // an unrestricted environment or an intermediate wildcard allowance.
  for (const branch of [...current.branches]) {
    if (branch.name === 'main' && branch.type === 'branch') continue;
    const remaining = current.branches.filter(b => b.id !== branch.id);
    await write('DELETE', `${base}/deployment-branch-policies/${branch.id}`, undefined, s => equal(s.selection, selection) && equal(s.branches, remaining));
  }
  if (!current.branches.length) await write('POST', `${base}/deployment-branch-policies`, desired, correct);
  if (!correct(current)) throw new Error('pypi policy remains noncompliant.');
  return { before: current, change: false, blocked: null, desired: fresh.desired };
}
