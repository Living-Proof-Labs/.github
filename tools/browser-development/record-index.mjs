#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function buildImageRecord({
  image,
  version,
  revision,
  index,
  archManifests,
  archMeta,
}) {
  assert.match(version, VERSION_RE, `Expected SemVer version, got: ${version}`);
  assert.match(revision, /^[0-9a-f]{40}$/, `Expected 40-hex revision, got: ${revision}`);
  assert.match(index?.digest ?? '', DIGEST_RE, 'Index manifest missing valid sha256 digest');
  assert.ok(Array.isArray(index?.manifests), 'Index manifest missing manifests array');

  const platforms = index.manifests
    .map(m => `${m.platform.os}/${m.platform.architecture}`)
    .sort();
  assert.deepEqual(platforms, ['linux/amd64', 'linux/arm64']);

  const children = {};
  for (const manifest of index.manifests) {
    const arch = manifest.platform.architecture;
    const child = archManifests[arch];
    assert.match(child?.digest ?? '', DIGEST_RE, `Missing valid digest for ${arch}`);
    assert.equal(manifest.digest, child.digest, `Index must reference published ${arch} image`);
    children[arch] = child.digest;
  }

  for (const key of ['playwright_version', 'node_version', 'uv_version', 'task_version']) {
    assert.ok(archMeta.amd64?.[key], `Missing amd64 metadata key ${key}`);
    assert.equal(
      archMeta.amd64[key],
      archMeta.arm64?.[key],
      `Architecture mismatch for ${key}: ${archMeta.amd64[key]} vs ${archMeta.arm64?.[key]}`,
    );
  }

  const reference = `${image}:${version}@${index.digest}`;
  const record = {
    image,
    version,
    revision,
    digest: index.digest,
    reference,
    playwright_version: archMeta.amd64.playwright_version,
    node_version: archMeta.amd64.node_version,
    uv_version: archMeta.amd64.uv_version,
    task_version: archMeta.amd64.task_version,
    platforms,
    children,
  };

  const notes = [
    '### Shared `browser-development` image',
    '',
    `- **Image:** \`${reference}\``,
    `- **Image version:** \`${version}\``,
    `- **Digest:** \`${index.digest}\``,
    `- **Playwright version:** \`${record.playwright_version}\``,
    `- **Included tools:** Node \`${record.node_version}\`, uv \`${record.uv_version}\`, Task \`${record.task_version}\``,
    `- **Platforms:** \`linux/amd64\` (\`${children.amd64}\`), \`linux/arm64\` (\`${children.arm64}\`)`,
    '',
    '```sh',
    `docker run --rm --network none ${image}:${version} node --version`,
    '```',
  ].join('\n') + '\n';

  return { record, notes };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [image, version, revision] = process.argv.slice(2);
  if (!image || !version || !revision) {
    throw new Error('Usage: record-index.mjs <image> <version> <revision>');
  }
  const index = JSON.parse(readFileSync('artifacts/browser-development-index.json', 'utf8'));
  const archManifests = {
    amd64: JSON.parse(readFileSync('artifacts/browser-development-amd64.json', 'utf8')),
    arm64: JSON.parse(readFileSync('artifacts/browser-development-arm64.json', 'utf8')),
  };
  const archMeta = {
    amd64: JSON.parse(readFileSync('artifacts/browser-development-candidate/amd64.meta.json', 'utf8')),
    arm64: JSON.parse(readFileSync('artifacts/browser-development-candidate/arm64.meta.json', 'utf8')),
  };
  const { record, notes } = buildImageRecord({
    image,
    version,
    revision,
    index,
    archManifests,
    archMeta,
  });
  mkdirSync('artifacts', { recursive: true });
  writeFileSync('artifacts/browser-development-image.json', JSON.stringify(record, null, 2) + '\n', 'utf8');
  writeFileSync('artifacts/browser-development-notes.md', notes, 'utf8');
}
