// SPDX-License-Identifier: Apache-2.0
// Check the release-action interface independently of the Guidelines Renovate preset.
// Offline tests check the caller and recorded interface. LIVINGPROOF_NETWORK=1 also
// reads the exact pinned workflow and checks that it still declares the recorded keys.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const GUIDELINES_REPO = "Living-Proof-Labs/collaboration-guidelines";
const RELEASE_REPO = "Living-Proof-Labs/release-action";
function usesRe() {
  return /^\s+uses:\s*Living-Proof-Labs\/release-action\/\.github\/workflows\/([\w.-]+\.ya?ml)@(\S+)\s*$/gm;
}
const SHARED_RELEASE_INPUTS = new Set([
  "dry-run",
  "draft-release",
  "expected-version",
  "expected-commit",
]);
const SHARED_RELEASE_OUTPUTS = new Set([
  "draft-created",
  "published",
  "version",
  "git-tag",
  "commit",
  "release-url",
]);

function root() {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    if (existsSync(join(dir, "renovate.json"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) throw new Error("could not find the repository root (renovate.json)");
    dir = parent;
  }
}

const ROOT = root();

const WORKFLOW = join(ROOT, ".github/workflows/verify.yml");

function releaseCalls(text = readFileSync(WORKFLOW, "utf8")) {
  const calls = {};
  for (const match of text.matchAll(usesRe())) {
    const before = text.slice(0, match.index);
    const headers = [...before.matchAll(/^  ([A-Za-z0-9_-]+):\s*$/gm)].map((m) => m[1]);
    assert.ok(headers.length, "expected a job name above the release-action workflow call");
    calls[headers.at(-1)] = { file: match[1], ref: match[2] };
  }
  return calls;
}



function jobBlock(text, job) {
  const start = text.search(new RegExp(`^  ${job}:\\n`, "m"));
  assert.ok(start >= 0, `job ${job} not found`);
  const after = start + `  ${job}:\n`.length;
  const later = text.slice(after).match(/^  [A-Za-z0-9_-]+:\s*$/m);
  const end = later ? after + later.index : text.length;
  return text.slice(start, end);
}

function mapping(block, key, indent = 4) {
  const pad = " ".repeat(indent);
  const inner = " ".repeat(indent + 2);
  const found = block.match(new RegExp(`^${pad}${key}:\\n((?:${inner}.*\\n)*)`, "m"));
  if (!found) return {};
  const out = {};
  for (const row of found[1].matchAll(new RegExp(`^${inner}([A-Za-z0-9_-]+):\\s*(\\S+)`, "gm"))) {
    out[row[1]] = row[2];
  }
  return out;
}

function workflowCallKeys(shared, section) {
  const call = shared.match(/^  workflow_call:\n((?:    .*\n)+)/m);
  assert.ok(call, "expected a workflow_call interface");
  const found = call[1].match(new RegExp(`^    ${section}:\\n((?:      .*\\n)+)`, "m"));
  if (!found) return new Set();
  return new Set([...found[1].matchAll(/^      ([A-Za-z0-9_-]+):/gm)].map((m) => m[1]));
}

function inputKeysAllowed(shared, callText, job) {
  const allowed = workflowCallKeys(shared, "inputs");
  return Object.keys(mapping(jobBlock(callText, job), "with")).every((key) => allowed.has(key));
}

function recordedKeysRemain(shared) {
  const inputs = workflowCallKeys(shared, "inputs");
  const outputs = workflowCallKeys(shared, "outputs");
  for (const key of SHARED_RELEASE_INPUTS) if (!inputs.has(key)) return false;
  for (const key of SHARED_RELEASE_OUTPUTS) if (!outputs.has(key)) return false;
  return true;
}

function sharedReleaseWorkflow(inputs, outputs) {
  const lines = ["on:", "  workflow_call:", "    inputs:"];
  for (const key of inputs) lines.push(`      ${key}:`, "        type: string");
  lines.push("    outputs:");
  for (const key of outputs) lines.push(`      ${key}:`, "        value: kept");
  lines.push("");
  return lines.join("\n");
}

function releaseCaller(withKeys) {
  const lines = [
    "jobs:",
    "  release:",
    "    uses: Living-Proof-Labs/release-action/.github/workflows/semantic-release.yml@v1.5.0",
  ];
  const keys = Object.keys(withKeys);
  if (keys.length) {
    lines.push("    with:");
    for (const key of keys) lines.push(`      ${key}: ${withKeys[key]}`);
  }
  lines.push("");
  return lines.join("\n");
}

// The network test calls this helper, so these checks run on offline fixtures.
function releaseCallsMatchShared(shared, callText) {
  if (!recordedKeysRemain(shared)) return false;
  const outputs = workflowCallKeys(shared, "outputs");
  const calls = releaseCalls(callText);
  if (!Object.keys(calls).length) return false;
  for (const name of Object.keys(calls)) {
    if (!inputKeysAllowed(shared, callText, name)) return false;
    const used = new Set(
      [...callText.matchAll(new RegExp(`needs\\.${name}\\.outputs\\.([\\w-]+)`, "g"))].map((m) => m[1]),
    );
    for (const key of used) if (!outputs.has(key)) return false;
  }
  return true;
}

const skipNetwork = process.env.LIVINGPROOF_NETWORK ? false : "set LIVINGPROOF_NETWORK=1";


test("the release-action call and Guidelines Leaves preset are independently pinned", () => {
  const config = JSON.parse(readFileSync(join(ROOT, "renovate.json"), "utf8"));
  assert.equal(config.extends.length, 1);
  assert.match(config.extends[0], /^github>Living-Proof-Labs\/collaboration-guidelines:renovate-batching\/leaves#v\d+\.\d+\.\d+$/);
  const rules = config.packageRules.filter((rule) => rule.allowedVersions && rule.matchPackageNames?.includes(GUIDELINES_REPO));
  assert.equal(rules.length, 1);
  const [{ matchManagers, matchFileNames, allowedVersions }] = rules;
  assert.deepEqual(matchManagers, ["github-actions"]);
  assert.deepEqual(matchFileNames, [".github/workflows/verify.yml"]);
  assert.equal(allowedVersions, "<9.22.0");
  const { ref } = releaseCalls().release;
  assert.match(ref, /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
});

test("release call uses only the shared interface", () => {
  const text = readFileSync(WORKFLOW, "utf8");
  const calls = releaseCalls(text);
  assert.deepEqual(Object.keys(calls), ["release"], "the release job must call release-action");
  for (const [name, match] of Object.entries(calls)) {
    assert.equal(match.file, "semantic-release.yml");
    const block = jobBlock(text, name);
    const withKeys = new Set(Object.keys(mapping(block, "with")));
    for (const key of withKeys) assert.ok(SHARED_RELEASE_INPUTS.has(key), key);
    assert.equal(mapping(block, "permissions").contents, "write");
    const used = new Set(
      [...text.matchAll(new RegExp(`needs\\.${name}\\.outputs\\.([\\w-]+)`, "g"))].map((m) => m[1]),
    );
    for (const key of used) {
      assert.ok(SHARED_RELEASE_OUTPUTS.has(key), `unexpected output ${key}`);
    }
  }
});

test("an unknown release output is reported", () => {
  const text = readFileSync(WORKFLOW, "utf8");
  const mutated = text.includes("needs.release.outputs")
    ? `${text}\n# needs.release.outputs.tag\n`
    : text.replace("permissions:", "needs.release.outputs.tag: placeholder\n  permissions:");
  const found = new Set([...mutated.matchAll(/needs\.release\.outputs\.([\w-]+)/g)].map((m) => m[1]));
  assert.ok(found.has("tag"));
  assert.ok(found.has("tag") && !SHARED_RELEASE_OUTPUTS.has("tag"));
});

test("recorded release interface names the sealed delivery inputs", () => {
  assert.deepEqual(
    [...SHARED_RELEASE_INPUTS].sort(),
    ["draft-release", "dry-run", "expected-commit", "expected-version"],
  );
  assert.deepEqual(
    [...SHARED_RELEASE_OUTPUTS].sort(),
    ["commit", "draft-created", "git-tag", "published", "release-url", "version"],
  );
});

test("a later shared input is allowed without editing the recorded set", () => {
  const shared = sharedReleaseWorkflow(["dry-run", "future-input"], ["commit"]);
  const call = releaseCaller({ "future-input": "later-release-action-release" });
  assert.equal(SHARED_RELEASE_INPUTS.has("future-input"), false);
  assert.equal(inputKeysAllowed(shared, call, "release"), true);
});

test("an added shared input does not make the recorded interface stale", () => {
  const shared = sharedReleaseWorkflow(
    [...SHARED_RELEASE_INPUTS, "future-input"],
    SHARED_RELEASE_OUTPUTS,
  );
  assert.equal(workflowCallKeys(shared, "inputs").has("future-input"), true);
  assert.equal(recordedKeysRemain(shared), true);
});

test("recordedKeysRemain fails when the pinned workflow drops a recorded input", () => {
  const shared = sharedReleaseWorkflow(
    [...SHARED_RELEASE_INPUTS].filter((key) => key !== "expected-commit"),
    SHARED_RELEASE_OUTPUTS,
  );
  assert.equal(workflowCallKeys(shared, "inputs").has("expected-commit"), false);
  assert.equal(recordedKeysRemain(shared), false);
});

test("recordedKeysRemain fails when the pinned workflow drops a recorded output", () => {
  const shared = sharedReleaseWorkflow(
    SHARED_RELEASE_INPUTS,
    [...SHARED_RELEASE_OUTPUTS].filter((key) => key !== "commit"),
  );
  assert.equal(workflowCallKeys(shared, "outputs").has("commit"), false);
  assert.equal(recordedKeysRemain(shared), false);
});

test("inputKeysAllowed rejects a caller passing an unknown input", () => {
  const shared = sharedReleaseWorkflow(SHARED_RELEASE_INPUTS, SHARED_RELEASE_OUTPUTS);
  const call = releaseCaller({ "not-a-release-input": "value" });
  assert.equal(inputKeysAllowed(shared, call, "release"), false);
});

test("the shared-workflow check fails when a recorded input is gone", () => {
  const shared = sharedReleaseWorkflow(
    [...SHARED_RELEASE_INPUTS].filter((key) => key !== "expected-commit"),
    SHARED_RELEASE_OUTPUTS,
  );
  const call = releaseCaller({ "dry-run": "false" });
  assert.equal(inputKeysAllowed(shared, call, "release"), true);
  assert.equal(releaseCallsMatchShared(shared, call), false);
});

test("the shared-workflow check fails when a caller passes an unknown input", () => {
  const shared = sharedReleaseWorkflow(SHARED_RELEASE_INPUTS, SHARED_RELEASE_OUTPUTS);
  const call = releaseCaller({ "not-a-release-input": "value" });
  assert.equal(recordedKeysRemain(shared), true);
  assert.equal(releaseCallsMatchShared(shared, call), false);
});

test("the shared-workflow check fails when a caller reads an unknown output", () => {
  const shared = sharedReleaseWorkflow(SHARED_RELEASE_INPUTS, SHARED_RELEASE_OUTPUTS);
  const call = `${releaseCaller({})}\n# needs.release.outputs.not-a-release-output\n`;
  assert.equal(recordedKeysRemain(shared), true);
  assert.equal(inputKeysAllowed(shared, call, "release"), true);
  assert.equal(workflowCallKeys(shared, "outputs").has("not-a-release-output"), false);
  assert.equal(releaseCallsMatchShared(shared, call), false);
});

test("a legacy-only workflow cannot silently pass the release-action check", () => {
  const shared = sharedReleaseWorkflow(SHARED_RELEASE_INPUTS, SHARED_RELEASE_OUTPUTS);
  const legacy = releaseCaller({}).replace(RELEASE_REPO, GUIDELINES_REPO);
  assert.equal(releaseCallsMatchShared(shared, legacy), false);
});

test("a caller reading a declared output is accepted", () => {
  const shared = sharedReleaseWorkflow(SHARED_RELEASE_INPUTS, SHARED_RELEASE_OUTPUTS);
  const output = "commit";
  assert.equal(workflowCallKeys(shared, "outputs").has(output), true);
  assert.equal(workflowCallKeys(shared, "inputs").has(output), false);
  const call = `${releaseCaller({})}\n# needs.release.outputs.${output}\n`;
  assert.equal(recordedKeysRemain(shared), true);
  assert.equal(inputKeysAllowed(shared, call, "release"), true);
  assert.equal(releaseCallsMatchShared(shared, call), true);
});

test("a caller reading an input name as an output is refused", () => {
  const shared = sharedReleaseWorkflow(SHARED_RELEASE_INPUTS, SHARED_RELEASE_OUTPUTS);
  const input = "dry-run";
  assert.equal(workflowCallKeys(shared, "inputs").has(input), true);
  assert.equal(workflowCallKeys(shared, "outputs").has(input), false);
  const call = `${releaseCaller({})}\n# needs.release.outputs.${input}\n`;
  assert.equal(recordedKeysRemain(shared), true);
  assert.equal(inputKeysAllowed(shared, call, "release"), true);
  assert.equal(releaseCallsMatchShared(shared, call), false);
});

test("pinned shared workflow still declares every recorded release key", { skip: skipNetwork }, async () => {
  const refs = new Set(Object.values(releaseCalls()).map((call) => call.ref));
  assert.equal(refs.size, 1);
  const [ref] = refs;
  const url = `https://raw.githubusercontent.com/${RELEASE_REPO}/${ref}/.github/workflows/semantic-release.yml`;
  const response = await fetch(url);
  assert.ok(response.ok, `${url} -> ${response.status}`);
  const shared = await response.text();
  assert.equal(
    releaseCallsMatchShared(shared, readFileSync(WORKFLOW, "utf8")),
    true,
    `pinned ${ref} release call left the shared interface`,
  );
});
