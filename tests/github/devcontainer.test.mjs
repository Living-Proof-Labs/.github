// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = new URL('../../', import.meta.url);
const read = rel => readFileSync(new URL(rel, root), 'utf8');

test('devcontainer uses the shared digest-pinned browser-development image without Task setup download', () => {
  const devcontainer = JSON.parse(read('.devcontainer/devcontainer.json'));
  assert.match(
    devcontainer.image,
    /^ghcr\.io\/living-proof-labs\/browser-development:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/,
  );
  assert.equal(devcontainer.remoteUser, 'ubuntu');
  assert.equal(devcontainer.postCreateCommand, undefined);

  const setup = read('tools/setup.sh');
  assert.doesNotMatch(setup, /go-task\/task|task_version|task_destination/);
});

test('tools/task.sh and tools/with-node.sh work with PATH-provided task and Node 24 without .tools/', t => {
  const temp = mkdtempSync(path.join(tmpdir(), 'devcontainer-tools-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));

  const tempTools = path.join(temp, 'tools');
  mkdirSync(tempTools, { recursive: true });
  copyFileSync(new URL('tools/task.sh', root), path.join(tempTools, 'task.sh'));
  copyFileSync(new URL('tools/with-node.sh', root), path.join(tempTools, 'with-node.sh'));
  copyFileSync(new URL('tools/activate-node.sh', root), path.join(tempTools, 'activate-node.sh'));

  const bin = path.join(temp, 'bin');
  mkdirSync(bin, { recursive: true });
  const fakeTask = path.join(bin, 'task');
  const fakeNode = path.join(bin, 'node');
  writeFileSync(fakeTask, '#!/bin/sh\nprintf "task:%s\\n" "$*"\n', { mode: 0o755 });
  chmodSync(fakeTask, 0o755);
  writeFileSync(
    fakeNode,
    '#!/bin/sh\nif [ "${1:-}" = "--version" ]; then echo "v24.24.0"; exit 0; fi\nprintf "node:%s\\n" "$*"\n',
    { mode: 0o755 },
  );
  chmodSync(fakeNode, 0o755);

  const env = { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}` };

  const taskResult = spawnSync('bash', ['tools/task.sh', '--version'], {
    cwd: temp,
    env,
    encoding: 'utf8',
  });
  assert.equal(taskResult.status, 0, taskResult.stderr);
  assert.equal(taskResult.stdout.trim(), 'task:--version');

  const nodeResult = spawnSync('bash', ['tools/with-node.sh', 'node', '-e', 'ok'], {
    cwd: temp,
    env,
    encoding: 'utf8',
  });
  assert.equal(nodeResult.status, 0, nodeResult.stderr);
  assert.equal(nodeResult.stdout.trim(), 'node:-e ok');

  const activateResult = spawnSync('bash', ['-c', 'source tools/activate-node.sh'], {
    cwd: temp,
    env,
    encoding: 'utf8',
  });
  assert.equal(activateResult.status, 0, activateResult.stderr);
  assert.match(activateResult.stdout, /Using v24\.24\.0 from PATH/);

  writeFileSync(
    fakeNode,
    '#!/bin/sh\nif [ "${1:-}" = "--version" ]; then echo "v18.19.0"; exit 0; fi\nexit 0\n',
    { mode: 0o755 },
  );
  const oldNodeResult = spawnSync('bash', ['tools/with-node.sh', 'node', '-e', 'ok'], {
    cwd: temp,
    env,
    encoding: 'utf8',
  });
  assert.equal(oldNodeResult.status, 69);

  const oldActivateResult = spawnSync('bash', ['-c', 'source tools/activate-node.sh'], {
    cwd: temp,
    env,
    encoding: 'utf8',
  });
  assert.equal(oldActivateResult.status, 69);
});
