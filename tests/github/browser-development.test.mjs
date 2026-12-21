// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  compareSemVer,
  fetchPlaywrightVersionForTag,
  fetchRegistryTags,
  readPlaywrightVersionFromDockerfile,
  resolveNextVersion,
  selectNextVersion,
} from '../../tools/browser-development/version.mjs';
import { WATCHED_PATHS, detectImageChanged, selectPublishedImageTag } from '../../tools/browser-development/image-changed.mjs';
import { buildImageRecord } from '../../tools/browser-development/record-index.mjs';

const root = new URL('../../', import.meta.url);
const read = rel => readFileSync(new URL(rel, root), 'utf8');

test('Dockerfile uses pinned MCR Playwright noble base, pinned uv, checksummed Task and Node 24 without Docker Hub', () => {
  const dockerfile = read('Dockerfile');
  assert.doesNotMatch(dockerfile, /^#\s*syntax=/im);
  const fromLines = [...dockerfile.matchAll(/^FROM\s+(\S+)(?:\s+AS\s+(\S+))?/gm)].map(m => m[1]);
  assert.equal(fromLines.length, 2);
  assert.match(fromLines[0], /^ghcr\.io\/astral-sh\/uv:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/);
  const playwrightBase = fromLines[1].match(/^mcr\.microsoft\.com\/playwright\/python:v(\d+\.\d+\.\d+)-noble@sha256:[0-9a-f]{64}$/);
  assert.ok(playwrightBase, 'Playwright base must use a Noble release tag and SHA-256 digest');
  assert.match(dockerfile, /^ARG TASK_VERSION=\d+\.\d+\.\d+$/m);
  assert.match(dockerfile, /^ARG NODE_VERSION=24\.\d+\.\d+$/m);
  assert.match(dockerfile, /task_checksums\.txt/);
  assert.match(dockerfile, /SHASUMS256\.txt/);
  assert.match(dockerfile, /sha256sum -c -/);
  assert.match(dockerfile, /chmod -R a\+rX \/usr\/local\/bin \/usr\/local\/lib\/node_modules/);
  assert.doesNotMatch(dockerfile, /\blivingproof\b/i);
  assert.equal(readPlaywrightVersionFromDockerfile(dockerfile), playwrightBase[1]);
});

test('Renovate customManagers match TASK_VERSION and NODE_VERSION in Dockerfile and browser-development in verify.yml', () => {
  const dockerfile = read('Dockerfile');
  const verify = read('.github/workflows/verify.yml');
  const devcontainer = JSON.parse(read('.devcontainer/devcontainer.json'));
  const renovate = JSON.parse(read('renovate.json'));
  assert.ok(renovate.enabledManagers.includes('dockerfile'));
  assert.ok(renovate.enabledManagers.includes('custom.regex'));
  assert.equal(renovate.customManagers.length, 3);

  const taskManager = renovate.customManagers.find(m => m.depNameTemplate === 'go-task/task');
  assert.equal(taskManager.datasourceTemplate, 'github-releases');
  assert.equal(taskManager.extractVersionTemplate, '^v(?<version>.*)$');
  assert.match('Dockerfile', new RegExp(taskManager.managerFilePatterns[0].slice(1, -1)));
  const taskMatch = dockerfile.match(new RegExp(taskManager.matchStrings[0], 'm'));
  assert.match(taskMatch?.groups?.currentValue ?? '', /^\d+\.\d+\.\d+$/);
  assert.ok(taskManager.managerFilePatterns.some(pattern =>
    new RegExp(pattern.slice(1, -1)).test('.github/workflows/verify.yml')));
  const setupTaskSteps = [...verify.matchAll(/^\s*- uses: go-task\/setup-task@/gm)];
  assert.ok(setupTaskSteps.length > 0);
  const workflowTaskPins = [...verify.matchAll(new RegExp(taskManager.matchStrings[1], 'g'))];
  assert.equal(workflowTaskPins.length, setupTaskSteps.length, 'Renovate must track each Verify Task setup');
  for (const { groups } of workflowTaskPins) {
    assert.equal(groups.currentValue, taskMatch.groups.currentValue, 'Verify and Dockerfile must pin the same Task release');
  }

  const nodeManager = renovate.customManagers.find(m => m.depNameTemplate === 'node');
  assert.equal(nodeManager.datasourceTemplate, 'node-version');
  assert.match('Dockerfile', new RegExp(nodeManager.managerFilePatterns[0].slice(1, -1)));
  const nodeMatch = dockerfile.match(new RegExp(nodeManager.matchStrings[0], 'm'));
  assert.match(nodeMatch?.groups?.currentValue ?? '', /^24\.\d+\.\d+$/);

  const docsPreviewManager = renovate.customManagers.find(
    m => m.managerFilePatterns?.[0] === '/^\\.github/workflows/verify\\.yml$/',
  );
  assert.ok(docsPreviewManager);
  assert.equal(docsPreviewManager.datasourceTemplate, 'docker');
  const previewMatches = [...verify.matchAll(new RegExp(docsPreviewManager.matchStrings[0], 'g'))];
  assert.equal(previewMatches.length, 1);
  const { depName, currentValue, currentDigest } = previewMatches[0].groups;
  assert.equal(depName, 'ghcr.io/living-proof-labs/browser-development');
  assert.equal(devcontainer.image, `${depName}:${currentValue}@${currentDigest}`);

  const nodeRule = renovate.packageRules.find(
    r => r.matchPackageNames?.includes('node') && r.matchFileNames?.includes('Dockerfile'),
  );
  assert.equal(nodeRule?.allowedVersions, '<25.0.0');
});

test('browser-development shell scripts pass bash syntax checks', () => {
  for (const script of [
    'tools/browser-development/smoke-test.sh',
    'tools/browser-development/build-candidate.sh',
    'tools/browser-development/publish.sh',
  ]) {
    const res = spawnSync('bash', ['-n', new URL(script, root).pathname], { encoding: 'utf8' });
    assert.equal(res.status, 0, `${script}: ${res.stderr}`);
  }
});

test('version.mjs compares SemVer numerically and bumps minor vs patch based on Playwright version', async () => {
  assert.ok(compareSemVer('1.10.0', '1.9.0') > 0);
  assert.equal(
    readPlaywrightVersionFromDockerfile(`FROM mcr.microsoft.com/playwright/python:v2.3.4-noble@sha256:${'a'.repeat(64)} AS browser-development\n`),
    '2.3.4',
  );
  assert.throws(() => readPlaywrightVersionFromDockerfile('FROM ubuntu:24.04\n'), /mcr\.microsoft\.com\/playwright\/python/);

  const initial = await selectNextVersion({
    existingTags: [],
    getPlaywrightVersionForTag: async () => null,
    currentPlaywrightVersion: '1.66.0',
    floor: '1.0.0',
  });
  assert.deepEqual(initial, {
    version: '1.0.0',
    previousVersion: null,
    previousPlaywrightVersion: null,
    bump: 'initial',
  });

  const patch = await selectNextVersion({
    existingTags: ['latest-ignore', '1.9.0', '1.10.0', '1.0.0-amd64'],
    getPlaywrightVersionForTag: async tag => (tag === '1.10.0' ? '1.66.0' : '1.65.0'),
    currentPlaywrightVersion: '1.66.1',
    floor: '1.0.0',
  });
  assert.equal(patch.version, '1.10.1');
  assert.equal(patch.previousVersion, '1.10.0');
  assert.equal(patch.bump, 'patch');

  const minor = await selectNextVersion({
    existingTags: ['1.10.0', '1.9.0'],
    getPlaywrightVersionForTag: async () => '1.66.0',
    currentPlaywrightVersion: '1.67.0',
    floor: '1.0.0',
  });
  assert.equal(minor.version, '1.11.0');
  assert.equal(minor.bump, 'minor');

  const floored = await selectNextVersion({
    existingTags: ['1.0.0'],
    getPlaywrightVersionForTag: async () => '1.66.0',
    currentPlaywrightVersion: '1.66.0',
    floor: '2.0.0',
  });
  assert.equal(floored.version, '2.0.0');
  assert.equal(floored.bump, 'floor');
});

test('version.mjs queries GHCR tags/manifests/blobs and fails closed on registry errors', async () => {
  const mkResponse = (status, body, headers = {}) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: k => headers[k.toLowerCase()] ?? null },
    json: async () => body,
  });

  const missingPackage = await resolveNextVersion({
    imageRepository: 'living-proof-labs/browser-development',
    currentPlaywrightVersion: '1.66.0',
    fetchImpl: async url => {
      if (url.startsWith('https://ghcr.io/token')) return mkResponse(200, { token: 'tok' });
      if (url.includes('/tags/list')) return mkResponse(404, { errors: [] });
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  assert.equal(missingPackage.packageExists, false);
  assert.equal(missingPackage.version, '1.0.0');

  await assert.rejects(
    fetchRegistryTags({
      imageRepository: 'living-proof-labs/browser-development',
      token: 'tok',
      fetchImpl: async () => mkResponse(403, {}),
    }),
    /HTTP 403/,
  );

  const paged = await resolveNextVersion({
    imageRepository: 'living-proof-labs/browser-development',
    currentPlaywrightVersion: '1.67.0',
    actor: 'bot',
    ghToken: 'secret-token',
    fetchImpl: async (url, init) => {
      if (url.startsWith('https://ghcr.io/token')) {
        assert.match(init.headers.Authorization, /^Basic /);
        return mkResponse(200, { token: 'tok2' });
      }
      if (url.endsWith('/tags/list?n=1000')) {
        return mkResponse(200, { tags: ['1.0.0'] }, { link: '</v2/living-proof-labs/browser-development/tags/list?last=1.0.0&n=1000>; rel="next"' });
      }
      if (url.endsWith('last=1.0.0&n=1000')) {
        return mkResponse(200, { tags: ['1.0.1'] });
      }
      if (url.endsWith('/manifests/1.0.1')) {
        return mkResponse(200, {
          manifests: [
            { platform: { os: 'linux', architecture: 'arm64' }, digest: 'sha256:arm' },
            { platform: { os: 'linux', architecture: 'amd64' }, digest: 'sha256:amd' },
          ],
        });
      }
      if (url.endsWith('/manifests/sha256:amd')) {
        return mkResponse(200, { config: { digest: 'sha256:cfg' } });
      }
      if (url.endsWith('/blobs/sha256:cfg')) {
        return mkResponse(200, { config: { Labels: { 'dev.livingprooflabs.playwright.version': '1.66.0' } } });
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  assert.equal(paged.packageExists, true);
  assert.equal(paged.previousVersion, '1.0.1');
  assert.equal(paged.version, '1.1.0');

  await assert.rejects(
    fetchPlaywrightVersionForTag({
      imageRepository: 'living-proof-labs/browser-development',
      tag: '1.0.0',
      token: 'tok',
      fetchImpl: async () => mkResponse(500, {}),
    }),
    /HTTP 500/,
  );

  await assert.rejects(
    fetchRegistryTags({
      imageRepository: 'living-proof-labs/browser-development',
      token: 'tok',
      fetchImpl: async () => mkResponse(
        200,
        { tags: ['1.0.0'] },
        { link: '<https://evil.example/v2/tags/list?last=1.0.0>; rel="next"' },
      ),
    }),
    /off-origin/,
  );
});

test('publish.sh handles initial package absence, Buildx not found on existing packages, and fail-closed errors', () => {
  const runPublish = ({ packageExists, inspectBehavior, releaseBehavior = 'draft_404' }) => {
    const dir = mkdtempSync(join(tmpdir(), 'bd-pub-'));
    try {
      const binDir = join(dir, 'bin');
      const toolsDir = join(dir, 'tools/browser-development');
      const candDir = join(dir, 'artifacts/browser-development-candidate');
      mkdirSync(binDir, { recursive: true });
      mkdirSync(toolsDir, { recursive: true });
      mkdirSync(candDir, { recursive: true });
      for (const file of ['publish.sh', 'version.mjs', 'record-index.mjs', 'version-floor.txt']) {
        copyFileSync(new URL(`../../tools/browser-development/${file}`, import.meta.url), join(toolsDir, file));
      }
      chmodSync(join(toolsDir, 'publish.sh'), 0o755);

      const sha = 'e'.repeat(40);
      const amdDigest = `sha256:${'b'.repeat(64)}`;
      const armDigest = `sha256:${'c'.repeat(64)}`;
      const idxDigest = `sha256:${'a'.repeat(64)}`;
      const meta = { playwright_version: '1.66.0', node_version: '24.24.0', uv_version: '0.13.15', task_version: '3.54.0' };
      for (const arch of ['amd64', 'arm64']) {
        writeFileSync(join(candDir, `${arch}.tar.gz`), `archive-${arch}\n`);
        writeFileSync(join(candDir, `${arch}.meta.json`), JSON.stringify(meta));
        writeFileSync(join(candDir, `${arch}.sha256`), execFileSync('sha256sum', [`${arch}.tar.gz`], { cwd: candDir, encoding: 'utf8' }));
      }

      const fetchPreload = join(dir, 'mock-fetch.mjs');
      writeFileSync(fetchPreload, `
const mk = (status, body) => ({ ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => body });
const pkgExists = ${String(Boolean(packageExists))};
globalThis.fetch = async (url) => {
  if (url.startsWith('https://ghcr.io/token')) return mk(200, { token: 'tok' });
  if (url.includes('/tags/list')) return pkgExists ? mk(200, { tags: ['1.0.0'] }) : mk(404, {});
  if (url.includes('/manifests/1.0.0')) return mk(200, { config: { digest: 'sha256:cfg' } });
  if (url.includes('/blobs/sha256:cfg')) return mk(200, { config: { Labels: { 'dev.livingprooflabs.playwright.version': '1.66.0' } } });
  throw new Error('Unexpected fetch: ' + url);
};
`);

      const ghStub = join(binDir, 'gh');
      writeFileSync(ghStub, `#!/usr/bin/env bash
set -euo pipefail
if [[ "\${1:-}" == "api" && "\${2:-}" == repos/*/releases/tags/* ]]; then
  case ${JSON.stringify(releaseBehavior)} in
    draft_404)
      echo '{"message":"Not Found","status":"404"}'
      echo 'gh: Not Found (HTTP 404)' >&2
      exit 1
      ;;
    published)
      echo '{"tag_name":"v1.0.0","draft":false}'
      exit 0
      ;;
    error_500)
      echo 'gh: Internal Server Error (HTTP 500)' >&2
      exit 1
      ;;
  esac
fi
echo "Unexpected gh invocation: $*" >&2
exit 1
`);
      chmodSync(ghStub, 0o755);

      const gzipStub = join(binDir, 'gzip');
      writeFileSync(gzipStub, '#!/usr/bin/env bash\necho "stub archive"\n');
      chmodSync(gzipStub, 0o755);

      const pushMarker = join(dir, 'docker-pushed.log');
      const dockerStub = join(binDir, 'docker');
      writeFileSync(dockerStub, `#!/usr/bin/env bash
set -euo pipefail
case "\${1:-}" in
  load|login) cat >/dev/null; exit 0 ;;
  logout|tag) exit 0 ;;
  push) echo "\$2" >> ${JSON.stringify(pushMarker)}; exit 0 ;;
  image)
    shift 2
    fmt=""; ref=""
    while [[ \$# -gt 0 ]]; do
      case "\$1" in --format) fmt="\$2"; shift 2 ;; *) ref="\$1"; shift ;; esac
    done
    case "\$fmt" in
      '{{.Architecture}}') [[ "\$ref" == *-amd64 ]] && echo amd64 || echo arm64 ;;
      '{{index .Config.Labels "org.opencontainers.image.revision"}}') echo "${sha}" ;;
      '{{index .Config.Labels "org.opencontainers.image.source"}}') echo "https://github.com/Living-Proof-Labs/.github" ;;
      '{{index .Config.Labels "dev.livingprooflabs.playwright.version"}}') echo "1.66.0" ;;
      *) exit 1 ;;
    esac
    ;;
  buildx)
    shift
    case "\${1:-}" in
      imagetools)
        shift
        case "\${1:-}" in
          create) exit 0 ;;
          inspect)
            shift
            ref="\$1"; shift
            if [[ "\$*" == *--format* ]]; then
              if [[ "\$ref" == *-amd64 ]]; then echo '{"digest":"${amdDigest}"}'
              elif [[ "\$ref" == *-arm64 ]]; then echo '{"digest":"${armDigest}"}'
              else echo '{"digest":"${idxDigest}","manifests":[{"digest":"${amdDigest}","platform":{"os":"linux","architecture":"amd64"}},{"digest":"${armDigest}","platform":{"os":"linux","architecture":"arm64"}}]}'
              fi
              exit 0
            fi
            case ${JSON.stringify(inspectBehavior)} in
              forbidden) echo "ERROR: failed to authorize: ... 403 Forbidden" >&2; exit 1 ;;
              not_found) echo "ERROR: \${ref}: not found" >&2; exit 1 ;;
              exists) echo "Name: \${ref}"; exit 0 ;;
            esac
            ;;
        esac
        ;;
    esac
    ;;
esac
`);
      chmodSync(dockerStub, 0o755);

      const outFile = join(dir, 'github-output.txt');
      writeFileSync(outFile, '');
      const res = spawnSync('bash', ['tools/browser-development/publish.sh'], {
        cwd: dir,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${binDir}:${process.env.PATH}`,
          GH_TOKEN: 'stub-token',
          GITHUB_REPOSITORY: 'Living-Proof-Labs/.github',
          GITHUB_SHA: sha,
          GITHUB_ACTOR: 'antigravity-living-proof-labs[bot]',
          RELEASE_TAG: 'v1.0.0',
          GITHUB_OUTPUT: outFile,
          NODE_OPTIONS: `--import=${fetchPreload}`,
        },
      });
      return {
        status: res.status,
        stderr: res.stderr,
        output: readFileSync(outFile, 'utf8'),
        pushed: spawnSync('test', ['-f', pushMarker]).status === 0,
        record: spawnSync('test', ['-f', join(dir, 'artifacts/browser-development-image.json')]).status === 0
          ? JSON.parse(readFileSync(join(dir, 'artifacts/browser-development-image.json'), 'utf8'))
          : null,
        sums: spawnSync('test', ['-f', join(dir, 'artifacts/SHA256SUMS')]).status === 0
          ? readFileSync(join(dir, 'artifacts/SHA256SUMS'), 'utf8')
          : '',
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  const first = runPublish({ packageExists: false, inspectBehavior: 'forbidden' });
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.pushed, true);
  assert.equal(first.record?.version, '1.0.0');
  assert.match(first.sums, /browser-development-image\.json/);

  const next = runPublish({ packageExists: true, inspectBehavior: 'not_found' });
  assert.equal(next.status, 0, next.stderr);
  assert.equal(next.pushed, true);
  assert.equal(next.record?.version, '1.0.1');

  const authFail = runPublish({ packageExists: true, inspectBehavior: 'forbidden' });
  assert.notEqual(authFail.status, 0);
  assert.equal(authFail.pushed, false, '403 Forbidden when packageExists=true must fail before docker push');

  const existsFail = runPublish({ packageExists: true, inspectBehavior: 'exists' });
  assert.notEqual(existsFail.status, 0);
  assert.equal(existsFail.pushed, false, 'existing immutable tag must fail before docker push');

  const publishedFail = runPublish({ packageExists: false, inspectBehavior: 'forbidden', releaseBehavior: 'published' });
  assert.notEqual(publishedFail.status, 0);
  assert.equal(publishedFail.pushed, false, 'already-published release must fail before docker push');

  const apiFail = runPublish({ packageExists: false, inspectBehavior: 'forbidden', releaseBehavior: 'error_500' });
  assert.notEqual(apiFail.status, 0);
  assert.equal(apiFail.pushed, false, 'non-404 release API failure must fail before docker push');
});

test('selects the newest published stable release with a complete browser image receipt', () => {
  const release = (tag_name, override = {}) => ({
    tag_name, draft: false, prerelease: false, published_at: '2026-12-21T00:00:00Z',
    assets: ['browser-development-image.json', 'SHA256SUMS'].map(name => ({ name, state: 'uploaded' })),
    ...override,
  });
  assert.equal(selectPublishedImageTag([
    [release('v1.11.5', { assets: [] }), release('v1.11.4', { draft: true }), release('v1.11.3', { prerelease: true })],
    [release('v1.11.2', { published_at: null }), release('v1.11.1', { assets: [{ name: 'browser-development-image.json', state: 'uploaded' }] }),
      release('v1.9.9'), release('v1.10.0'), release('v1.11.0-rc.1')],
  ]), 'v1.10.0');
  assert.equal(selectPublishedImageTag([[]]), '');
  assert.throws(() => selectPublishedImageTag([{}]), /Expected arrays/);
});

test('image-changed.mjs detects Dockerfile and tool changes accurately across git events', () => {
  assert.equal(detectImageChanged({ eventName: 'schedule' }), false);
  assert.equal(detectImageChanged({ eventName: 'workflow_dispatch' }), false);
  assert.equal(detectImageChanged({ eventName: 'push' }), true);
  assert.throws(() => detectImageChanged({ eventName: 'issue_comment' }), /Unsupported event/);

  const dir = mkdtempSync(join(tmpdir(), 'bd-img-chg-'));
  try {
    const git = args => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git(['init']);
    git(['config', 'user.name', 'Test']);
    git(['config', 'user.email', 'test@example.com']);
    writeFileSync(join(dir, 'README.md'), 'init\n');
    writeFileSync(join(dir, 'Dockerfile'), 'FROM scratch\n');
    mkdirSync(join(dir, 'tools/browser-development'), { recursive: true });
    writeFileSync(join(dir, 'tools/browser-development/smoke-test.sh'), '#!/usr/bin/env bash\n');
    git(['add', '.']);
    git(['commit', '-m', 'init']);
    const c1 = git(['rev-parse', 'HEAD']);

    writeFileSync(join(dir, 'README.md'), 'docs change\n');
    git(['add', 'README.md']);
    git(['commit', '-m', 'docs']);
    const c2 = git(['rev-parse', 'HEAD']);

    writeFileSync(join(dir, 'Dockerfile'), 'FROM mcr.microsoft.com/playwright/python:v1.66.0-noble\n');
    git(['add', 'Dockerfile']);
    git(['commit', '-m', 'dockerfile']);
    const c3 = git(['rev-parse', 'HEAD']);

    writeFileSync(join(dir, 'tools/browser-development/smoke-test.sh'), '#!/usr/bin/env bash\necho ok\n');
    git(['add', 'tools/browser-development/smoke-test.sh']);
    git(['commit', '-m', 'tool']);
    const c4 = git(['rev-parse', 'HEAD']);
    git(['tag', 'v1.0.0', c1]);
    writeFileSync(join(dir, 'README.md'), 'another docs change\n');
    git(['add', 'README.md']);
    git(['commit', '-m', 'docs after image change']);
    const c5 = git(['rev-parse', 'HEAD']);

    const runGit = args => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    assert.deepEqual(WATCHED_PATHS, ['Dockerfile', 'tools/browser-development']);
    assert.equal(detectImageChanged({ eventName: 'pull_request', prBase: c1, prHead: c2, git: runGit }), false);
    assert.equal(detectImageChanged({ eventName: 'merge_group', mergeBase: c1, headSha: c2, git: runGit }), false);
    assert.equal(detectImageChanged({ eventName: 'push', publishedImageTag: 'v1.0.0', headSha: c2, git: runGit }), false);
    assert.equal(detectImageChanged({ eventName: 'pull_request', prBase: c2, prHead: c3, git: runGit }), true);
    assert.equal(detectImageChanged({ eventName: 'pull_request', prBase: c4, prHead: c5, git: runGit }), false);
    assert.equal(detectImageChanged({ eventName: 'push', publishedImageTag: 'v1.0.0', headSha: c5, git: runGit }), true);
    git(['tag', 'v1.1.0', c4]);
    assert.equal(detectImageChanged({ eventName: 'push', publishedImageTag: 'v1.1.0', headSha: c5, git: runGit }), false);
    assert.throws(() => detectImageChanged({ eventName: 'push', publishedImageTag: 'v9.9.9', headSha: c5, git: runGit }), /tag is unavailable/);
    assert.equal(detectImageChanged({ eventName: 'pull_request', prBase: 'b'.repeat(40), prHead: c4, git: runGit }), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('record-index.mjs validates multi-arch digests and metadata parity and formats release notes', () => {
  const digestIndex = `sha256:${'a'.repeat(64)}`;
  const digestAmd = `sha256:${'b'.repeat(64)}`;
  const digestArm = `sha256:${'c'.repeat(64)}`;
  const revision = 'd'.repeat(40);
  const metaAmd = { playwright_version: '1.66.0', node_version: '24.24.0', uv_version: '0.13.15', task_version: '3.54.0' };
  const metaArm = { ...metaAmd };
  const { record, notes } = buildImageRecord({
    image: 'ghcr.io/living-proof-labs/browser-development',
    version: '1.0.0',
    revision,
    index: {
      digest: digestIndex,
      manifests: [
        { digest: digestAmd, platform: { os: 'linux', architecture: 'amd64' } },
        { digest: digestArm, platform: { os: 'linux', architecture: 'arm64' } },
      ],
    },
    archManifests: { amd64: { digest: digestAmd }, arm64: { digest: digestArm } },
    archMeta: { amd64: metaAmd, arm64: metaArm },
  });

  assert.equal(record.reference, `ghcr.io/living-proof-labs/browser-development:1.0.0@${digestIndex}`);
  assert.match(notes, /Playwright version:\*\* `1\.66\.0`/);
  assert.match(notes, new RegExp(digestIndex));

  assert.throws(() => buildImageRecord({
    image: 'ghcr.io/living-proof-labs/browser-development',
    version: '1.0.0',
    revision,
    index: { digest: digestIndex, manifests: [{ digest: digestAmd, platform: { os: 'linux', architecture: 'amd64' } }] },
    archManifests: { amd64: { digest: digestAmd }, arm64: { digest: digestArm } },
    archMeta: { amd64: metaAmd, arm64: metaArm },
  }));

  assert.throws(() => buildImageRecord({
    image: 'ghcr.io/living-proof-labs/browser-development',
    version: '1.0.0',
    revision,
    index: {
      digest: digestIndex,
      manifests: [
        { digest: digestAmd, platform: { os: 'linux', architecture: 'amd64' } },
        { digest: digestArm, platform: { os: 'linux', architecture: 'arm64' } },
      ],
    },
    archManifests: { amd64: { digest: digestAmd }, arm64: { digest: `sha256:${'f'.repeat(64)}` } },
    archMeta: { amd64: metaAmd, arm64: metaArm },
  }), /must reference published arm64 image/);

  assert.throws(() => buildImageRecord({
    image: 'ghcr.io/living-proof-labs/browser-development',
    version: '1.0.0',
    revision,
    index: {
      digest: digestIndex,
      manifests: [
        { digest: digestAmd, platform: { os: 'linux', architecture: 'amd64' } },
        { digest: digestArm, platform: { os: 'linux', architecture: 'arm64' } },
      ],
    },
    archManifests: { amd64: { digest: digestAmd }, arm64: { digest: digestArm } },
    archMeta: { amd64: metaAmd, arm64: { ...metaArm, playwright_version: '1.67.0' } },
  }), /Architecture mismatch for playwright_version/);
});

test('verify.yml builds multi-arch candidates offline, verifies GHCR anonymously, and undrafts release afterward', () => {
  const verify = read('.github/workflows/verify.yml');
  assert.match(verify, /browser-development-changes:/);
  assert.match(verify, /browser-development:/);
  assert.match(verify, /publish-browser-development:/);
  assert.match(verify, /verify-browser-development:/);
  assert.match(verify, /publish-browser-development-release:/);
  assert.match(verify, /runner: ubuntu-24\.04/);
  assert.match(verify, /runner: ubuntu-24\.04-arm/);
  assert.match(verify, /publish-draft-release@v\d+\.\d+\.\d+/);
  assert.match(verify, /tag: \$\{\{ needs\.release\.outputs\.git-tag \}\}/);
  assert.match(verify, /asset-policy: strict/);
  assert.match(verify, /notes-append-file: artifacts\/browser-development-notes\.md/);
  assert.match(verify, /token: \$\{\{ github\.token \}\}/);
  assert.match(verify, /docker logout ghcr\.io/);
  assert.match(verify, /docker buildx imagetools inspect "\$\{tag_ref\}"/);
  assert.match(verify, /docker pull "\$\{IMAGE_REF\}"/);
  assert.equal(read('.dockerignore'), '*\n');
});

test('verify.yml expires full browser-development candidate archives after one day', () => {
  const verify = read('.github/workflows/verify.yml');
  const job = verify.match(/\n  browser-development:\n([\s\S]*?)(?=\n  [a-z0-9-]+:\n)/)?.[1] ?? '';
  const upload = job.split(/\n      - /).find(
    step => step.startsWith('uses: actions/upload-artifact@') && step.includes('.tar.gz'),
  );
  assert.ok(upload, 'expected the full image upload');
  assert.match(upload, /^          retention-days: 1$/m);
});

test('verify.yml docs-preview runs offline in published browser-development without docker build', () => {
  const verify = read('.github/workflows/verify.yml');
  const devcontainer = JSON.parse(read('.devcontainer/devcontainer.json'));
  const start = verify.indexOf('\n  docs-preview:\n');
  assert.notEqual(start, -1);
  const rest = verify.slice(start + 1);
  const nextJob = rest.search(/\n  [a-z0-9-]+:\n/);
  const block = nextJob === -1 ? rest : rest.slice(0, nextJob);

  assert.match(block, /^    name: Organization docs preview \(publisher build and checks\)$/m);
  assert.match(block, /^      PUBLISHER_COMMIT: [0-9a-f]{40}$/m);
  assert.match(block, new RegExp(`^      BROWSER_DEVELOPMENT_IMAGE: ${devcontainer.image.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'));
  assert.doesNotMatch(block, /docker build/);
  assert.doesNotMatch(block, /root-docs/);
  assert.match(block, /UV_PROJECT_ENVIRONMENT=\/tmp\/docs-venv/);
  assert.match(block, /task setup/);
  assert.match(block, /--network none/);
  assert.match(block, /"\$RUNNER_TEMP\/docs-venv:\/tmp\/docs-venv:ro"/);
  assert.match(block, /cp -a \/preview-content\/docs\/media\/\. artifacts\/site\/media\/ && task check && uv run --locked --no-sync python tests\/browser\.py/);
});
