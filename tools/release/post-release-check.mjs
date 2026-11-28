#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Check a published release, or a deployed site, from the outside after the
// release run finishes. Each check replaces a hand check that verification
// repeated after every merge:
//
// - release: the tag resolves to the released commit, the GitHub Release is
//   published (not a draft, not a pre-release) and is the repository's Latest,
//   and the version is the semantic-release bump of the commits since the
//   previous tag (the rules in collaboration-guidelines release.config.mjs);
// - assets: every downloaded asset is covered by a checksum file, every line of
//   every SHA256SUMS file verifies against the downloaded bytes, and GitHub's own
//   asset digest agrees;
// - manual: the live build.json has the expected fields (bounded retry), and the
//   page shows an expected label. A miss is only allowed once main has moved on,
//   because the deploy skips a superseded revision.
//
// Standard library only. GitHub reads use the job token.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFileSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export class CheckError extends Error {}

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const SHA = /^[0-9a-f]{40}$/;
// Mirrors collaboration-guidelines release.config.mjs (conventionalcommits preset):
// a breaking change is major, feat is minor, fix/perf and every maintenance type are
// patch, and a commit whose header is not a known type releases nothing.
const PATCH_TYPES = new Set(['fix', 'perf', 'docs', 'chore', 'build', 'ci', 'test', 'refactor', 'style', 'revert']);
const HEADER = /^(\w*)(?:\([^()\r\n]*\))?(!)?: \S/;
const BREAKING_NOTE = /^BREAKING[ -]CHANGE: /m;
const LEVELS = [null, 'patch', 'minor', 'major'];

export function parseVersion(text) {
  const match = SEMVER.exec(text);
  if (!match) throw new CheckError(`Not a stable semantic version: ${JSON.stringify(text)}`);
  return match.slice(1).map(Number);
}

export function newer(tag, than) {
  try {
    const a = parseVersion(String(tag).replace(/^v/, ''));
    const b = parseVersion(than);
    for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] > b[i];
    return false;
  } catch (error) {
    if (error instanceof CheckError) return false;
    throw error;
  }
}

export function commitLevel(message) {
  const match = HEADER.exec(message.split('\n', 1)[0]);
  if (BREAKING_NOTE.test(message) || (match && match[2])) return 'major';
  if (!match) return null;
  if (match[1] === 'feat') return 'minor';
  return PATCH_TYPES.has(match[1]) ? 'patch' : null;
}

export function expectedLevel(messages) {
  return messages.map(commitLevel).reduce((top, level) => (LEVELS.indexOf(level) > LEVELS.indexOf(top) ? level : top), null);
}

export function bumped(previous, level) {
  const [major, minor, patch] = parseVersion(previous);
  if (level === 'major') return `${major + 1}.0.0`;
  if (level === 'minor') return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

// The version is what semantic-release must compute from these commits.
export function checkBump(version, previous, messages) {
  parseVersion(version);
  const level = expectedLevel(messages);
  if (level === null) throw new CheckError(`v${version} was released but no commit since v${previous} releases`);
  const expected = previous ? bumped(previous, level) : '1.0.0';
  if (version !== expected) {
    throw new CheckError(
      `Version ${version} is not the ${level} bump of ${previous} (${expected}) that the ${messages.length} commit(s) since v${previous} call for`,
    );
  }
  return `${level} bump of ${previous} -> ${version}`;
}

export async function peelTag(api, tag) {
  const ref = await api(`git/ref/tags/${tag}`);
  if (ref.ref !== `refs/tags/${tag}`) throw new CheckError(`Tag ref for ${tag} is ${JSON.stringify(ref.ref)}`);
  let target = ref.object;
  for (let i = 0; i < 8 && target.type === 'tag'; i += 1) target = (await api(`git/tags/${target.sha}`)).object;
  if (target.type !== 'commit') throw new CheckError(`${tag} does not resolve to a commit`);
  return target.sha;
}

// Tag at the released commit; published, stable and Latest. Returns the release.
export async function checkRelease(api, version, commit) {
  const tag = `v${version}`;
  const target = await peelTag(api, tag);
  if (target !== commit) throw new CheckError(`${tag} points at ${target}, not the released commit ${commit}`);
  const release = await api(`releases/tags/${tag}`);
  if (release.tag_name !== tag) throw new CheckError(`Release for ${tag} is tagged ${JSON.stringify(release.tag_name)}`);
  if (release.draft !== false) throw new CheckError(`${tag} is still a draft`);
  if (release.prerelease !== false) throw new CheckError(`${tag} is marked as a pre-release`);
  if (!String(release.published_at ?? '').trim()) throw new CheckError(`${tag} has no publication time`);
  const latest = (await api('releases/latest')).tag_name;
  if (latest !== tag && !newer(String(latest), version)) {
    throw new CheckError(`Latest release is ${JSON.stringify(latest)}, not ${tag}`);
  }
  return release;
}

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const isSums = (name) => /SHA256SUMS/.test(name);

export function readSums(file) {
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line, index, lines) => line !== '' || index < lines.length - 1)
    .map((line, index) => {
      const match = /^([0-9a-f]{64}) [ *](\S.*)$/.exec(line);
      if (!match) throw new CheckError(`${path.basename(file)} line ${index + 1} is not '<sha256>  <name>': ${JSON.stringify(line)}`);
      return [match[1], match[2]];
    });
}

// Every checksum line verifies, no file is listed twice in one checksum file, and
// every other asset is covered by at least one. `release` adds GitHub's own digests.
export function checkAssets(directory, release = null) {
  const files = new Map(readdirSync(directory).filter((n) => statSync(path.join(directory, n)).isFile()).map((n) => [n, path.join(directory, n)]));
  const sums = [...files.keys()].filter(isSums).sort();
  if (!sums.length) throw new CheckError('The release has no SHA256SUMS asset');
  const report = [];
  const covered = new Set();
  for (const name of sums) {
    const entries = readSums(files.get(name));
    if (!entries.length) throw new CheckError(`${name} is empty`);
    const listed = entries.map((entry) => entry[1]);
    const duplicated = [...new Set(listed.filter((n, i) => listed.indexOf(n) !== i))].sort();
    if (duplicated.length) throw new CheckError(`${name} lists more than once: ${duplicated.join(', ')}`);
    for (const [digest, file] of entries) {
      if (!files.has(file)) throw new CheckError(`${name} lists ${file}, which is not a release asset`);
      if (sha256(files.get(file)) !== digest) throw new CheckError(`${name}: ${file} does not match its checksum`);
      covered.add(file);
    }
    report.push(`${name}: ${entries.length} of ${entries.length} OK`);
  }
  const unlisted = [...files.keys()].filter((n) => !isSums(n) && !covered.has(n)).sort();
  if (unlisted.length) throw new CheckError(`Release assets missing from the checksum files: ${unlisted.join(', ')}`);
  if (release) {
    for (const asset of release.assets ?? []) {
      if (!files.has(asset.name)) throw new CheckError(`Release asset ${asset.name} was not downloaded`);
      if (asset.digest && asset.digest !== `sha256:${sha256(files.get(asset.name))}`) {
        throw new CheckError(`GitHub's digest for ${asset.name} differs from the downloaded bytes`);
      }
    }
    if ((release.assets ?? []).length !== files.size) {
      throw new CheckError(`Downloaded ${files.size} files but the release lists ${(release.assets ?? []).length}`);
    }
  }
  return report;
}

const lookup = (record, dotted) => dotted.split('.').reduce((value, key) => (value !== null && typeof value === 'object' ? value[key] : undefined), record);

// The live site's build.json has every expected field; the page shows the label.
// `versionField` lets a later release already being live count as a pass.
export async function checkManual(fetchText, url, { expect, version = null, versionField = null, pageContains = null }) {
  const base = url.endsWith('/') ? url : `${url}/`;
  let record;
  try {
    record = JSON.parse(await fetchText(`${base}build.json`));
  } catch (error) {
    if (error instanceof SyntaxError) throw new CheckError(`Live build.json is not JSON: ${error.message}`);
    throw error;
  }
  if (version && versionField) {
    const live = String(lookup(record, versionField));
    if (live !== version && newer(live, version)) return `${base} already shows the later v${live}`;
  }
  const wrong = Object.entries(expect).filter(([key, value]) => String(lookup(record, key)) !== value);
  if (wrong.length) {
    const found = Object.fromEntries(wrong.map(([key]) => [key, lookup(record, key) ?? null]));
    throw new CheckError(`Live build.json differs from the release: ${JSON.stringify(found)} instead of ${JSON.stringify(Object.fromEntries(wrong))}`);
  }
  if (pageContains) {
    const page = await fetchText(base);
    if (!page.includes(pageContains)) throw new CheckError(`Live manual page does not show ${JSON.stringify(pageContains)}`);
  }
  return `${base} matches ${Object.keys(expect).length} expected field(s)`;
}

export async function pollManual(check, { attempts, delay, sleep = (seconds) => new Promise((r) => setTimeout(r, seconds * 1000)), log = console.error }) {
  let last;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await check();
    } catch (error) {
      if (!(error instanceof CheckError) && error.name !== 'TypeError' && error.name !== 'TimeoutError') throw error;
      last = error;
      log(`Live manual attempt ${attempt}/${attempts}: ${error.message}`);
      if (attempt < attempts) await sleep(delay);
    }
  }
  throw new CheckError(`Live manual never matched after ${attempts} attempts: ${last.message}`);
}

// The deploy skips a revision once main has moved on; only then is a miss allowed.
export async function manualOrSuperseded(poll, api, commit, log = console.error) {
  try {
    return await poll();
  } catch (error) {
    if (!(error instanceof CheckError)) throw error;
    const head = (await api('branches/main')).commit.sha;
    if (head === commit) throw error;
    log(`::warning title=Post-release check::${error.message} (main is now ${head})`);
    return `not checked: main moved on to ${head}, whose release run checks its own deploy`;
  }
}

export function githubApi(repository, token, fetchImpl = globalThis.fetch) {
  return async (apiPath) => {
    const response = await fetchImpl(`https://api.github.com/repos/${repository}/${apiPath}`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'livingproof-post-release', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    });
    if (!response.ok) throw new CheckError(`GitHub API ${apiPath} failed: HTTP ${response.status}`);
    return response.json();
  };
}

export function liveFetcher(cacheKey, fetchImpl = globalThis.fetch) {
  return async (url) => {
    const response = await fetchImpl(`${url}?post-release=${cacheKey}-${process.hrtime.bigint()}`, {
      headers: { 'Cache-Control': 'no-cache', 'User-Agent': 'livingproof-post-release' },
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new CheckError(`${url} returned HTTP ${response.status}`);
    return response.text();
  };
}

const git = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

export function gitMessages(previous, commit, cwd) {
  return git(['log', '--format=%B%x00', `v${previous}..${commit}`], cwd)
    .split('\0')
    .map((m) => m.replace(/^\n+|\n+$/g, ''))
    .filter((m) => m.trim());
}

export function previousVersion(version, commit, cwd) {
  const tags = git(['tag', '--merged', `${commit}^1`, '--list', 'v*'], cwd).split(/\s+/).filter(Boolean);
  const earlier = tags.map((t) => t.slice(1)).filter((v) => SEMVER.test(v) && newer(`v${version}`, v));
  return earlier.reduce((best, v) => (best === null || newer(`v${v}`, best) ? v : best), null);
}

export function expandTemplate(text, { version = '', commit = '' }) {
  return text.replaceAll('{version}', version).replaceAll('{tag}', version ? `v${version}` : '').replaceAll('{commit}', commit);
}

export function parseArgs(argv) {
  const [mode, ...rest] = argv;
  const options = { mode, expect: {}, attempts: 10, delay: 30 };
  const flags = new Map([
    ['--repository', 'repository'], ['--version', 'version'], ['--commit', 'commit'], ['--assets', 'assets'],
    ['--manual-url', 'manualUrl'], ['--version-field', 'versionField'], ['--page-contains', 'pageContains'], ['--git-dir', 'gitDir'],
  ]);
  for (let i = 0; i < rest.length; i += 2) {
    const flag = rest[i];
    const value = rest[i + 1];
    if (value === undefined) throw new CheckError(`${flag} needs a value`);
    if (flag === '--expect') {
      const at = value.indexOf('=');
      if (at < 1) throw new CheckError(`--expect needs <field>=<value>, for example --expect version={version}: ${value}`);
      options.expect[value.slice(0, at)] = value.slice(at + 1);
    } else if (flag === '--attempts' || flag === '--delay') {
      options[flag.slice(2)] = Number(value);
    } else if (flags.has(flag)) {
      options[flags.get(flag)] = value;
    } else {
      throw new CheckError(`Unknown option ${flag}. Usage: post-release-check.mjs release|live --repository <owner/name> --commit <sha> ...`);
    }
  }
  if (!['release', 'live'].includes(mode)) throw new CheckError('First argument must be release or live');
  for (const required of ['repository', 'commit']) if (!options[required]) throw new CheckError(`--${required} is required`);
  if (!SHA.test(options.commit)) throw new CheckError(`Not a full commit SHA: ${JSON.stringify(options.commit)}`);
  if (mode === 'release') {
    if (!options.version) throw new CheckError('--version is required for release');
    parseVersion(options.version);
  }
  if (mode === 'live' && !options.manualUrl) throw new CheckError('--manual-url is required for live');
  return options;
}

export async function run(argv, env = process.env, deps = {}) {
  const options = parseArgs(argv);
  const api = deps.api ?? githubApi(options.repository, env.GH_TOKEN || env.GITHUB_TOKEN);
  const fetchText = deps.fetchText ?? liveFetcher(options.commit.slice(0, 12));
  const templates = { version: options.version ?? '', commit: options.commit };
  const expect = Object.fromEntries(Object.entries(options.expect).map(([k, v]) => [k, expandTemplate(v, templates)]));
  const lines = [];
  let release = null;
  if (options.mode === 'release') {
    const gitDir = options.gitDir ?? process.cwd();
    lines.push(`## Post-release check for v${options.version}`, '');
    release = await checkRelease(api, options.version, options.commit);
    const previous = (deps.previousVersion ?? previousVersion)(options.version, options.commit, gitDir);
    if (previous === null) throw new CheckError(`No earlier release tag is reachable from ${options.commit}`);
    const bump = checkBump(options.version, previous, (deps.gitMessages ?? gitMessages)(previous, options.commit, gitDir));
    lines.push(`- Release: v${options.version} at ${options.commit}, published, stable, Latest`, `- Version: ${bump}`);
    if (options.assets) lines.push(...checkAssets(options.assets, release).map((line) => `- ${line}`));
  } else {
    lines.push(`## Live check at ${options.commit}`, '');
  }
  if (options.manualUrl) {
    const check = () => checkManual(fetchText, options.manualUrl, {
      expect,
      version: options.version ?? null,
      versionField: options.versionField ?? null,
      pageContains: options.pageContains ? expandTemplate(options.pageContains, templates) : null,
    });
    const poll = () => pollManual(check, { attempts: options.attempts, delay: options.delay, sleep: deps.sleep, log: deps.log });
    lines.push(`- Live site: ${await manualOrSuperseded(poll, api, options.commit, deps.log)}`);
  }
  return lines.join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const summary = await run(process.argv.slice(2));
    console.log(summary);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  } catch (error) {
    if (!(error instanceof CheckError)) throw error;
    console.error(`::error title=Post-release check::${error.message}`);
    process.exit(1);
  }
}
