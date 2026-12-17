#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const PLAYWRIGHT_FROM_RE = /^FROM\s+mcr\.microsoft\.com\/playwright\/python:v(\d+\.\d+\.\d+)-/m;
const MANIFEST_ACCEPT = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.v2+json',
].join(', ');
const MAX_PAGES = 20;

export function parseSemVer(value) {
  if (typeof value !== 'string') throw new Error(`Invalid SemVer value: ${String(value)}`);
  const match = SEMVER_RE.exec(value.trim());
  if (!match) throw new Error(`Expected X.Y.Z SemVer version, got: ${value}`);
  return match.slice(1, 4).map(part => Number(part));
}

export function compareSemVer(a, b) {
  const pa = parseSemVer(a);
  const pb = parseSemVer(b);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

export function maxSemVer(a, b) {
  return compareSemVer(a, b) >= 0 ? a : b;
}

export function readPlaywrightVersionFromDockerfile(dockerfileText) {
  const match = PLAYWRIGHT_FROM_RE.exec(dockerfileText);
  if (!match) {
    throw new Error('Dockerfile must declare FROM mcr.microsoft.com/playwright/python:vX.Y.Z-...');
  }
  parseSemVer(match[1]);
  return match[1];
}

export function readVersionFloor(floorPath) {
  if (!floorPath || !existsSync(floorPath)) return '1.0.0';
  const floor = readFileSync(floorPath, 'utf8').trim();
  parseSemVer(floor);
  return floor;
}

export async function selectNextVersion({
  existingTags,
  getPlaywrightVersionForTag,
  currentPlaywrightVersion,
  floor = '1.0.0',
}) {
  parseSemVer(floor);
  parseSemVer(currentPlaywrightVersion);
  const semverTags = [...new Set(existingTags.filter(tag => SEMVER_RE.test(tag)))].sort(compareSemVer);
  if (semverTags.length === 0) {
    return {
      version: floor,
      previousVersion: null,
      previousPlaywrightVersion: null,
      bump: 'initial',
    };
  }
  const previousVersion = semverTags.at(-1);
  const [maj, min, patch] = parseSemVer(previousVersion);
  const previousPlaywrightVersion = await getPlaywrightVersionForTag(previousVersion);
  let computed;
  let bump;
  if (previousPlaywrightVersion && SEMVER_RE.test(previousPlaywrightVersion)) {
    const [curMaj, curMin] = parseSemVer(currentPlaywrightVersion);
    const [prevMaj, prevMin] = parseSemVer(previousPlaywrightVersion);
    if (curMaj !== prevMaj || curMin !== prevMin) {
      computed = `${maj}.${min + 1}.0`;
      bump = 'minor';
    } else {
      computed = `${maj}.${min}.${patch + 1}`;
      bump = 'patch';
    }
  } else {
    computed = `${maj}.${min}.${patch + 1}`;
    bump = 'patch';
  }
  const version = maxSemVer(computed, floor);
  if (compareSemVer(version, previousVersion) <= 0) {
    throw new Error(`Computed version ${version} is not greater than existing ${previousVersion}`);
  }
  return {
    version,
    previousVersion,
    previousPlaywrightVersion: previousPlaywrightVersion ?? null,
    bump: version === floor && compareSemVer(floor, computed) > 0 ? 'floor' : bump,
  };
}

export async function fetchRegistryBearerToken({
  imageRepository,
  actor = '',
  ghToken = '',
  scope = 'pull',
  fetchImpl = fetch,
}) {
  const encodedScope = encodeURIComponent(`repository:${imageRepository}:${scope}`);
  const headers = { Accept: 'application/json' };
  if (actor && ghToken) {
    headers.Authorization = `Basic ${Buffer.from(`${actor}:${ghToken}`, 'utf8').toString('base64')}`;
  }
  const response = await fetchImpl(`https://ghcr.io/token?service=ghcr.io&scope=${encodedScope}`, { headers });
  if (!response.ok) {
    throw new Error(`GHCR token request failed with HTTP ${response.status} for ${imageRepository}`);
  }
  const payload = await response.json();
  if (!payload?.token) {
    throw new Error(`GHCR token response missing token for ${imageRepository}`);
  }
  return payload.token;
}

export async function fetchRegistryTags({
  imageRepository,
  token,
  fetchImpl = fetch,
}) {
  const tags = [];
  const seen = new Set();
  let url = `https://ghcr.io/v2/${imageRepository}/tags/list?n=1000`;
  while (url) {
    if (seen.has(url) || seen.size >= MAX_PAGES) {
      throw new Error(`GHCR tag listing exceeded ${MAX_PAGES} pages or looped`);
    }
    seen.add(url);
    const response = await fetchImpl(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
    });
    if (response.status === 404) {
      return { packageExists: false, tags: [] };
    }
    if (!response.ok) {
      throw new Error(`GHCR tags/list failed with HTTP ${response.status}`);
    }
    const body = await response.json();
    if (!body || typeof body !== 'object') {
      throw new Error('GHCR tags/list did not return a JSON object');
    }
    if (Array.isArray(body.tags)) {
      tags.push(...body.tags);
    }
    const linkHeader = response.headers?.get?.('link') ?? '';
    const nextMatch = /<([^>]+)>;\s*rel="next"/i.exec(linkHeader);
    const nextUrl = nextMatch ? new URL(nextMatch[1], url) : null;
    if (nextUrl && nextUrl.origin !== 'https://ghcr.io') {
      throw new Error(`Refusing off-origin GHCR pagination URL: ${nextUrl.origin}`);
    }
    url = nextUrl ? nextUrl.toString() : null;
  }
  return { packageExists: true, tags };
}

export async function fetchPlaywrightVersionForTag({
  imageRepository,
  tag,
  token,
  fetchImpl = fetch,
}) {
  const base = `https://ghcr.io/v2/${imageRepository}`;
  const getJson = async (url, accept = 'application/json') => {
    const response = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: accept },
    });
    if (!response.ok) {
      throw new Error(`GHCR GET ${url} failed with HTTP ${response.status}`);
    }
    return response.json();
  };
  let manifest = await getJson(`${base}/manifests/${encodeURIComponent(tag)}`, MANIFEST_ACCEPT);
  if (Array.isArray(manifest.manifests) && manifest.manifests.length > 0) {
    const preferred =
      manifest.manifests.find(m => m?.platform?.os === 'linux' && m?.platform?.architecture === 'amd64')
      ?? manifest.manifests.find(m => m?.platform?.os === 'linux' && m?.platform?.architecture !== 'unknown')
      ?? manifest.manifests[0];
    if (!preferred?.digest) {
      throw new Error(`Manifest index for ${tag} contains no valid child digest`);
    }
    manifest = await getJson(`${base}/manifests/${preferred.digest}`, MANIFEST_ACCEPT);
  }
  const configDigest = manifest?.config?.digest;
  if (!configDigest) {
    throw new Error(`Manifest for ${tag} missing config.digest`);
  }
  const config = await getJson(`${base}/blobs/${configDigest}`);
  const labels = config?.config?.Labels ?? {};
  return labels['dev.livingprooflabs.playwright.version'] ?? null;
}

export async function resolveNextVersion({
  imageRepository,
  currentPlaywrightVersion,
  floor = '1.0.0',
  actor = '',
  ghToken = '',
  fetchImpl = fetch,
}) {
  const token = await fetchRegistryBearerToken({
    imageRepository,
    actor,
    ghToken,
    scope: actor && ghToken ? 'pull,push' : 'pull',
    fetchImpl,
  });
  const { packageExists, tags } = await fetchRegistryTags({
    imageRepository,
    token,
    fetchImpl,
  });
  const result = await selectNextVersion({
    existingTags: tags,
    getPlaywrightVersionForTag: tag => fetchPlaywrightVersionForTag({
      imageRepository,
      tag,
      token,
      fetchImpl,
    }),
    currentPlaywrightVersion,
    floor,
  });
  return { ...result, packageExists };
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const val = argv[i + 1];
      if (val === undefined || val.startsWith('--')) {
        throw new Error(`Missing value for --${key}`);
      }
      args[key] = val;
      i += 1;
    }
  }
  return args;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = parseArgs(process.argv.slice(2));
  if (args['print-dockerfile-playwright']) {
    const pw = readPlaywrightVersionFromDockerfile(
      readFileSync(args['print-dockerfile-playwright'], 'utf8'),
    );
    process.stdout.write(`${pw}\n`);
  } else {
    const imageRepository = args['image-repo'] ?? 'living-proof-labs/browser-development';
    const dockerfilePath = args.dockerfile ?? 'Dockerfile';
    const currentPlaywrightVersion =
      args['playwright-version']
      ?? readPlaywrightVersionFromDockerfile(readFileSync(dockerfilePath, 'utf8'));
    const floor = args.floor ?? readVersionFloor(args['floor-file']);
    const result = await resolveNextVersion({
      imageRepository,
      currentPlaywrightVersion,
      floor,
      actor: process.env.GITHUB_ACTOR ?? '',
      ghToken: process.env.GH_TOKEN ?? '',
    });
    if (args['github-output']) {
      appendFileSync(
        args['github-output'],
        [
          `version=${result.version}`,
          `previous-version=${result.previousVersion ?? ''}`,
          `package-exists=${String(result.packageExists)}`,
        ].join('\n') + '\n',
        'utf8',
      );
    }
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  }
}
