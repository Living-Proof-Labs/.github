#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Require Renovate to be running in every inventoried repository that has a
// renovate.json: each needs an open Renovate "Dependency Dashboard" issue that
// Renovate updated in the last 7 days. Fails naming every repository that has
// a missing or stale dashboard (.github#208).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const USER_AGENT = 'Living-Proof-Labs-renovate-dashboard-check';
const RENOVATE = 'renovate[bot]';
const DASHBOARD_TITLE = 'Dependency Dashboard';
export const MAX_AGE_DAYS = 7;

export async function checkRenovateDashboards(root, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const token = options.token ?? (process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '');
  const apiBase = options.apiBase || 'https://api.github.com';
  const now = options.now ?? Date.now();
  const { owner, repositories } = JSON.parse(readFileSync(path.join(root, 'config/github/repositories.json'), 'utf8'));
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': USER_AGENT,
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  const covered = [];
  const skipped = [];
  const errors = [];

  for (const repo of repositories) {
    const name = `${owner}/${repo}`;
    try {
      const config = await fetchImpl(`${apiBase}/repos/${owner}/${repo}/contents/renovate.json`, { headers });
      if (config.status === 404) {
        skipped.push(repo);
        continue;
      }
      if (!config.ok) {
        errors.push(`${name}: renovate.json lookup returned HTTP ${config.status}`);
        continue;
      }
      const query = new URLSearchParams({ state: 'open', creator: RENOVATE, per_page: '100' });
      const response = await fetchImpl(`${apiBase}/repos/${owner}/${repo}/issues?${query}`, { headers });
      if (!response.ok) {
        errors.push(`${name}: issue lookup returned HTTP ${response.status}`);
        continue;
      }
      const dashboards = (await response.json()).filter(
        (issue) => !issue.pull_request && issue.user?.login === RENOVATE && issue.title === DASHBOARD_TITLE,
      );
      if (!dashboards.length) {
        errors.push(`${name}: no open Renovate Dependency Dashboard issue; Renovate has not run here (is the Renovate app installed on this repository?)`);
        continue;
      }
      const latest = dashboards.reduce((a, b) => (Date.parse(b.updated_at) > Date.parse(a.updated_at) ? b : a));
      const updated = Date.parse(latest.updated_at);
      if (!(now - updated <= MAX_AGE_DAYS * 24 * 60 * 60 * 1000)) {
        errors.push(`${name}: Renovate Dependency Dashboard #${latest.number} was last updated ${new Date(updated).toISOString()}, more than ${MAX_AGE_DAYS} days ago`);
        continue;
      }
      covered.push(repo);
    } catch (error) {
      errors.push(`${name}: GitHub API check failed (${error.message})`);
    }
  }
  return { covered, skipped, errors };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = process.argv[2] || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const { covered, skipped, errors } = await checkRenovateDashboards(root);
  for (const error of errors) console.error(error);
  if (errors.length) process.exit(1);
  console.log(`renovate dashboard check: ${covered.length} repositories have a Dependency Dashboard updated in the last ${MAX_AGE_DAYS} days; ${skipped.length} have no renovate.json`);
}
