// SPDX-License-Identifier: Apache-2.0
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { validatePypi, managesPypi, pypiPlan, publicEnvironmentReader } from './pypi-environment.mjs';

export async function annotatePypi(text, policy, inventory, reader, requireComplete = false) {
  validatePypi(policy, inventory);
  const matches = [...text.matchAll(/^(\d+) difference\(s\) found; (\d+) error\(s\)\.$/gm)];
  if (matches.length !== 1 || /^  environment\.pypi:/m.test(text)) throw new Error('Missing or duplicate pypi audit baseline.');
  let differences = Number(matches[0][1]);
  if (policy.pypi_environments?.length) await reader.requireBudget(3 * policy.pypi_environments.length + 4);
  const lines = [], seen = new Set();
  for (const line of text.split('\n')) {
    lines.push(line);
    const heading = line.match(/^Living-Proof-Labs\/([^/\s]+)$/);
    if (!heading) continue;
    const name = heading[1];
    if (!inventory.repositories.includes(name) || seen.has(name)) throw new Error('Invalid audit repository identity.');
    seen.add(name);
    if (!managesPypi(policy, name)) continue;
    try {
      const plan = await pypiPlan(reader, inventory, name);
      lines.push(`  environment.pypi: ${plan.change ? 'drift' : 'matches'}`);
      lines.push(`  environment.pypi evidence: ${JSON.stringify(plan)}`);
      differences += Number(plan.change);
      if (requireComplete && plan.blocked) throw new Error(plan.blocked);
    } catch (error) {
      if (requireComplete) throw new Error(`Required PyPI preview incomplete for ${name}: ${error.message}`);
      lines.push('  environment.pypi: unknown', `  environment.pypi evidence: ${JSON.stringify(error.message)}`);
    }
  }
  if (requireComplete && policy.pypi_environments?.some(name => !seen.has(name))) throw new Error('Required PyPI preview missing enrolled repository.');
  if (!seen.size) throw new Error('Missing repository audit coverage.');
  return lines.join('\n').replace(matches[0][0], `${differences} difference(s) found; ${matches[0][2]} error(s).`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [policy, inventory, output] = process.argv.slice(2);
  const read = file => JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(output, await annotatePypi(readFileSync(output, 'utf8'), read(policy), read(inventory), publicEnvironmentReader(), process.env.REQUIRE_PYPI_PREVIEW === 'true'));
}
