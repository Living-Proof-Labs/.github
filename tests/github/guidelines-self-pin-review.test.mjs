// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const root = path.resolve(import.meta.dirname, '../..');




test('this repository has no docs-brand lock, so the docs-brand manager extracts nothing here', () => {
  assert.equal(existsSync(path.join(root, 'docs-brand.lock.json')), false);
});

