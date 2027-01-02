#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { redactSecrets } from './redact-secrets.mjs';

const API_VERSION = '2022-11-28';
const USER_AGENT = 'living-proof-labs-settings-audit-wait';
const WORKFLOW_FILE = 'apply-repository-settings.yml';
const SHA_PATTERN = /^[a-f0-9]{40}$/;
const ZERO_SHA = /^0{40}$/;
const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const DEFAULT_TIMEOUT_MS = 20 * 60 * 1000;
const DEFAULT_POLL_INTERVAL_MS = 15 * 1000;
const DEFAULT_MATCHED_DISCOVERY_MS = 60 * 1000;
const DEFAULT_UNKNOWN_DISCOVERY_MS = 30 * 1000;

export const help = `Usage: node tools/github/wait-for-settings-apply.mjs

Wait for any push-triggered ${WORKFLOW_FILE} workflow run on the same
commit SHA before running the strict repository settings audit.

Environment variables:
  GH_TOKEN            Read-only GitHub token with actions: read (required only when waiting).
  GITHUB_REPOSITORY   Repository in owner/repo format (for example, Living-Proof-Labs/.github).
  GITHUB_EVENT_NAME   Triggering event name; non-push events exit immediately without API calls.
  GITHUB_SHA          40-character hexadecimal commit SHA being audited.
  BEFORE_SHA          Previous commit SHA from github.event.before (optional).
  GITHUB_STEP_SUMMARY Optional path for appending a short summary note.
`;

export function isSettingsApplyPath(filePath) {
  return filePath.startsWith('config/github/') || filePath === `.github/workflows/${WORKFLOW_FILE}`;
}

export function shouldWaitForSettingsApply({ event, beforeSha, headSha, cwd = process.cwd(), execFile = execFileSync }) {
  if (event !== 'push') return { wait: false, reason: 'not-push', matchedPaths: [] };
  if (!SHA_PATTERN.test(headSha ?? '')) throw new Error(`Expected 40-character hexadecimal GITHUB_SHA; received ${String(headSha ?? '')}.`);
  if (!SHA_PATTERN.test(beforeSha ?? '') || ZERO_SHA.test(beforeSha)) {
    return { wait: true, reason: 'unknown-before-sha', matchedPaths: [] };
  }
  try {
    execFile('git', ['cat-file', '-e', `${beforeSha}^{commit}`], { cwd, stdio: 'ignore' });
    const output = execFile('git', ['-c', 'core.quotepath=false', 'diff', '--no-renames', '--name-only', '-z', beforeSha, headSha], { cwd, encoding: 'utf8' });
    const matchedPaths = output.split('\0').filter(Boolean).filter(isSettingsApplyPath);
    if (matchedPaths.length > 0) return { wait: true, reason: 'matched-paths', matchedPaths };
    return { wait: false, reason: 'no-matching-paths', matchedPaths: [] };
  } catch {
    return { wait: true, reason: 'unknown-before-sha', matchedPaths: [] };
  }
}

function appendSummary(summaryPath, line, token) {
  if (summaryPath) appendFileSync(summaryPath, redactSecrets(`${line}\n`, token), 'utf8');
}

function emitLog(log, message, token) {
  log(redactSecrets(message, token));
}

function isRateLimitForbidden(response) {
  if (response.status !== 403) return false;
  const remaining = response.headers?.get?.('x-ratelimit-remaining');
  const retryAfter = response.headers?.get?.('retry-after');
  return remaining === '0' || Boolean(retryAfter);
}

async function fetchMatchingRuns({ repository, sha, token, fetchImpl }) {
  const url = `https://api.github.com/repos/${repository}/actions/workflows/${WORKFLOW_FILE}/runs?event=push&head_sha=${sha}&per_page=100`;
  const response = await fetchImpl(url, {
    method: 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': API_VERSION,
      'User-Agent': USER_AGENT,
    },
  });
  if (isRateLimitForbidden(response) || response.status === 429 || response.status >= 500) {
    return { retryable: true, status: response.status, runs: [] };
  }
  if (response.status === 401 || response.status === 403 || response.status === 404) {
    const error = new Error(redactSecrets(`Unable to read ${WORKFLOW_FILE} runs for ${repository} (HTTP ${response.status}); verify actions: read permission and workflow file name.`, token));
    error.nonRetryable = true;
    throw error;
  }
  if (!response.ok) {
    const error = new Error(redactSecrets(`Unexpected HTTP ${response.status} while reading ${WORKFLOW_FILE} runs for ${repository}.`, token));
    error.nonRetryable = true;
    throw error;
  }
  const payload = await response.json();
  if (!payload || !Array.isArray(payload.workflow_runs)) {
    return { retryable: true, error: 'malformed workflow_runs response', runs: [] };
  }
  const runs = payload.workflow_runs.filter(run => run && run.head_sha === sha && run.event === 'push');
  return { retryable: false, status: response.status, runs };
}

export async function waitForSettingsApply({
  repository,
  sha,
  event,
  beforeSha,
  token,
  fetchImpl = globalThis.fetch,
  sleepImpl = sleep,
  nowImpl = () => Date.now(),
  cwd = process.cwd(),
  execFile = execFileSync,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  matchedDiscoveryMs = DEFAULT_MATCHED_DISCOVERY_MS,
  unknownDiscoveryMs = DEFAULT_UNKNOWN_DISCOVERY_MS,
  log = message => process.stdout.write(`${message}\n`),
  summaryPath,
}) {
  const decision = shouldWaitForSettingsApply({ event, beforeSha, headSha: sha, cwd, execFile });
  if (!decision.wait) {
    emitLog(log, `No wait required for ${WORKFLOW_FILE} (${decision.reason}).`, token ?? '');
    return { waited: false, reason: decision.reason, matchedPaths: decision.matchedPaths, runs: [] };
  }
  if (!REPO_PATTERN.test(repository ?? '')) {
    throw new Error(redactSecrets(`Expected GITHUB_REPOSITORY in owner/repo format; received ${String(repository ?? '')}.`, token ?? ''));
  }
  if (!token) {
    throw new Error(`GH_TOKEN with actions: read is required to wait for ${WORKFLOW_FILE} on ${sha}.`);
  }

  const discoveryMs = decision.reason === 'matched-paths' ? matchedDiscoveryMs : unknownDiscoveryMs;
  const startedAt = nowImpl();
  let sawMatchingRun = false;

  while (true) {
    const elapsedMs = nowImpl() - startedAt;
    let result;
    try {
      result = await fetchMatchingRuns({ repository, sha, token, fetchImpl });
    } catch (error) {
      if (error.nonRetryable) {
        throw error;
      }
      result = { retryable: true, error: error.message, runs: [] };
    }

    if (!result.retryable) {
      if (result.runs.length > 0) {
        sawMatchingRun = true;
        const summaries = result.runs.map(run => ({
          id: run.id,
          status: run.status,
          conclusion: run.conclusion ?? null,
          html_url: run.html_url ?? '',
        }));
        const pending = summaries.filter(run => run.status !== 'completed');
        if (pending.length === 0) {
          const nonSuccess = summaries.filter(run => run.conclusion !== 'success');
          const detail = summaries.map(run => `${run.id} (${run.conclusion ?? 'unknown'}${run.html_url ? `: ${run.html_url}` : ''})`).join(', ');
          if (nonSuccess.length > 0) {
            emitLog(log, `::warning::${WORKFLOW_FILE} finished without success for ${sha}: ${detail}. Proceeding to strict settings audit to report live state.`, token);
            appendSummary(summaryPath, `Settings apply wait: completed with non-success outcome (${detail}); proceeding to strict audit.`, token);
          } else {
            emitLog(log, `${WORKFLOW_FILE} completed for ${sha}: ${detail}.`, token);
            appendSummary(summaryPath, `Settings apply wait: completed (${detail}).`, token);
          }
          return { waited: true, reason: 'completed', matchedPaths: decision.matchedPaths, runs: summaries };
        }
        if (elapsedMs >= timeoutMs) {
          const pendingDetail = pending.map(run => `${run.id} (${run.status}${run.html_url ? `: ${run.html_url}` : ''})`).join(', ');
          throw new Error(`Timed out after ${Math.round(elapsedMs / 1000)}s waiting for ${WORKFLOW_FILE} on ${sha}: still incomplete ${pendingDetail}.`);
        }
        const waitMs = Math.min(pollIntervalMs, Math.max(0, timeoutMs - elapsedMs));
        emitLog(log, `Waiting ${Math.round(waitMs / 1000)}s for ${WORKFLOW_FILE} on ${sha} (${pending.length} incomplete).`, token);
        await sleepImpl(waitMs);
        continue;
      }

      if (!sawMatchingRun && elapsedMs >= discoveryMs) {
        if (decision.reason === 'matched-paths') {
          emitLog(log, `::warning::No push-triggered ${WORKFLOW_FILE} run appeared for ${sha} within ${Math.round(discoveryMs / 1000)}s; proceeding to strict settings audit.`, token);
          appendSummary(summaryPath, `Settings apply wait: no matching run appeared within ${Math.round(discoveryMs / 1000)}s; proceeding to strict audit.`, token);
        } else {
          emitLog(log, `No push-triggered ${WORKFLOW_FILE} run found for ${sha} within ${Math.round(discoveryMs / 1000)}s.`, token);
        }
        return { waited: false, reason: 'no-matching-run-found', matchedPaths: decision.matchedPaths, runs: [] };
      }

      if (sawMatchingRun && elapsedMs >= timeoutMs) {
        throw new Error(`Timed out after ${Math.round(elapsedMs / 1000)}s waiting for previously observed ${WORKFLOW_FILE} run on ${sha}: run is no longer listed.`);
      }

      const deadlineMs = sawMatchingRun ? timeoutMs : discoveryMs;
      const waitMs = Math.min(pollIntervalMs, Math.max(0, deadlineMs - elapsedMs));
      const waitingMessage = sawMatchingRun
        ? `Previously observed ${WORKFLOW_FILE} run for ${sha} is temporarily absent; checking again in ${Math.round(waitMs / 1000)}s.`
        : `No push-triggered ${WORKFLOW_FILE} run visible yet for ${sha}; checking again in ${Math.round(waitMs / 1000)}s.`;
      emitLog(log, waitingMessage, token);
      await sleepImpl(waitMs);
      continue;
    }

    const deadlineMs = (sawMatchingRun || decision.reason === 'matched-paths') ? timeoutMs : Math.min(unknownDiscoveryMs, timeoutMs);
    if (elapsedMs >= deadlineMs) {
      const detail = result.status ? ` (last HTTP ${result.status})` : result.error ? ` (${result.error})` : '';
      throw new Error(redactSecrets(`Timed out after ${Math.round(elapsedMs / 1000)}s while polling ${WORKFLOW_FILE} for ${sha}${detail}.`, token));
    }
    const waitMs = Math.min(pollIntervalMs, Math.max(0, deadlineMs - elapsedMs));
    const detail = result.status ? ` (HTTP ${result.status})` : result.error ? ` (${result.error})` : '';
    emitLog(log, `Transient error polling ${WORKFLOW_FILE} for ${sha}${detail}; retrying in ${Math.round(waitMs / 1000)}s.`, token);
    await sleepImpl(waitMs);
  }
}

export async function main(argv, { env = process.env, fetchImpl = globalThis.fetch, sleepImpl = sleep, nowImpl = () => Date.now(), io = process } = {}) {
  const token = env.GH_TOKEN ?? '';
  try {
    if (argv.includes('--help') || argv.includes('-h')) {
      io.stdout.write(help);
      return 0;
    }
    if (argv.length > 0) {
      throw new Error(`Unknown option: ${argv[0]}. Run with --help for usage.`);
    }
    await waitForSettingsApply({
      repository: env.GITHUB_REPOSITORY,
      sha: env.GITHUB_SHA,
      event: env.GITHUB_EVENT_NAME,
      beforeSha: env.BEFORE_SHA,
      token,
      fetchImpl,
      sleepImpl,
      nowImpl,
      log: message => io.stdout.write(redactSecrets(`${message}\n`, token)),
      summaryPath: env.GITHUB_STEP_SUMMARY,
    });
    return 0;
  } catch (error) {
    io.stderr.write(redactSecrets(`${error.message}\n`, token));
    return 1;
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.exitCode = await main(process.argv.slice(2));
}
