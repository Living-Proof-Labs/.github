// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';

export const GUIDELINES = 'Living-Proof-Labs/collaboration-guidelines';
const SHARED = /^github>Living-Proof-Labs\/collaboration-guidelines(?:[:#/]|$)/i;
const PIN = /^github>Living-Proof-Labs\/collaboration-guidelines:renovate-(?:preset|batching\/leaves)#(v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/;

export function guidelinesPresetVersion(config) {
  const pins = (config.extends ?? []).filter(item => SHARED.test(item));
  assert.equal(pins.length, 1, 'expected exactly one shared Guidelines preset');
  const match = PIN.exec(pins[0]);
  assert.ok(match && match[0] === pins[0], 'expected a baseline or Leaves preset pinned to an exact stable tag');
  return match[1];
}
