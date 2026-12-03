// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pypiDeclaration, changed, activationScope } from '../../tools/github/pypi-policy-change.mjs';
const workflow=readFileSync(new URL('../../.github/workflows/reconcile-pypi.yml',import.meta.url),'utf8');
const verify=readFileSync(new URL('../../.github/workflows/verify.yml',import.meta.url),'utf8');
test('only relevant protected main merges reconcile; manual repair/preview remain explicit',()=>{
 assert.match(workflow,/push:\n    branches: \[main\]\n    paths:\n      - config\/github\/repository-policy.json\n      - config\/github\/repositories.json/);
 assert.doesNotMatch(workflow,/pull_request:|pull_request_target|permission-pages|permission-actions|--expected-plan|--approved-digest/);
 assert.match(workflow,/group: repository-settings\n  cancel-in-progress: false/);
 assert.match(workflow,/needs.relevant.outputs.run == 'true'/);
 assert.match(workflow,/github.ref_protected/);
 assert.match(workflow,/ref: \$\{\{ github.sha \}\}/);
 assert.match(workflow,/mode=\(--dry-run\)/);
 assert.match(workflow,/\[ "\$EVENT" = push \] \|\| \[ "\$APPLY" = true \]/);
 assert.match(workflow,/--pypi-only "\$\{mode\[@\]\}"/);
 assert.match(verify,/REQUIRE_PYPI_PREVIEW: 'true'/);
});
test('unrelated policy, inventory and ordering edits do not activate writes',()=>{
 const inv={owner:'Living-Proof-Labs',repositories:['a','b']};
 const before=pypiDeclaration({pypi_environments:['a'],repository:{has_wiki:false}},inv);
 assert.equal(changed(before,pypiDeclaration({pypi_environments:['a'],repository:{has_wiki:true}},{...inv,repositories:['c','b','a']})),false);
 assert.equal(changed(before,pypiDeclaration({pypi_environments:['a','b']},inv)),true);
 assert.equal(changed(before,pypiDeclaration({pypi_environments:['a']},{...inv,repositories:['b']})),true);
});

test('versioned activation is bounded, one-time by diff and never broadens operations',()=>{
 const declaration=pypiDeclaration({pypi_environments:['a','b']},{owner:'Living-Proof-Labs',repositories:['a','b']});
 const marker={version:1,operations:['create-restrictive','add-main-to-restrictive-empty'],repositories:['b']};
 assert.deepEqual(activationScope(null,marker,declaration),['b']);
 assert.equal(activationScope(marker,marker,declaration),null);
 assert.throws(()=>activationScope(null,{...marker,repositories:['c']},declaration));
 assert.throws(()=>activationScope(null,{...marker,operations:['delete']},declaration));
});
