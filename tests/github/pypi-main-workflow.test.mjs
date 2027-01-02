// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pypiDeclaration, changed, activationScope } from '../../tools/github/pypi-policy-change.mjs';
const workflow=readFileSync(new URL('../../.github/workflows/reconcile-pypi.yml',import.meta.url),'utf8');
const verify=readFileSync(new URL('../../.github/workflows/verify.yml',import.meta.url),'utf8');
test('only relevant protected main merges reconcile; manual repair/preview remain explicit',()=>{
 assert.match(workflow,/workflow_call:/);
 assert.match(verify,/pypi-reconcile:[\s\S]*if: github.event_name == 'push' && github.ref == 'refs\/heads\/main'/);
 assert.match(verify,/needs: pypi-reconcile/);
 assert.match(verify,/PYPI_RECEIPT:/);
 assert.doesNotMatch(workflow,/pull_request:|pull_request_target|permission-pages|permission-actions|--expected-plan|--approved-digest/);
 assert.match(workflow,/group: repository-settings\n  queue: max\n  cancel-in-progress: false/);
 assert.match(workflow,/needs.relevant.outputs.run == 'true'/);
 assert.match(workflow,/github.ref_protected/);
 assert.match(workflow,/ref: \$\{\{ github.sha \}\}/);
 assert.match(workflow,/mode=\(--dry-run\)/);
 assert.match(workflow,/\[ "\$EVENT" = push \] \|\| \[ "\$APPLY" = true \]/);
 assert.match(workflow,/--pypi-only "\$\{mode\[@\]\}"/);
 assert.match(verify,/REQUIRE_PYPI_PREVIEW: 'true'/);
 const report = verify.match(/  repository-settings:[\s\S]*?(?=  pypi-reconcile:)/)[0];
 assert.match(report, /permissions:\n      contents: read\n/);
 assert.doesNotMatch(report, /: write/);
 assert.match(report, /GH_TOKEN: \$\{\{ github\.token \}\}/);
 assert.doesNotMatch(report, /secrets\./);
});
test('unrelated policy, inventory and ordering edits do not activate writes',()=>{
 const inv={owner:'Living-Proof-Labs',repositories:['a','b']};
 const before=pypiDeclaration({pypi_environments:['a'],repository:{has_wiki:false}},inv);
 assert.equal(changed(before,pypiDeclaration({pypi_environments:['a'],repository:{has_wiki:true}},{...inv,repositories:['c','b','a']})),false);
 assert.equal(changed(before,pypiDeclaration({pypi_environments:['a','b']},inv)),true);
 assert.equal(changed(before,pypiDeclaration({pypi_environments:['a']},{...inv,repositories:[{name:'b',id:2}]})),true);
});

test('versioned activation is bounded, one-time by diff and never broadens operations',()=>{
 const declaration=pypiDeclaration({pypi_environments:['a','b']},{owner:'Living-Proof-Labs',repositories:['a','b']});
 const marker={version:1,operations:['create-restrictive','add-main-to-restrictive-empty'],repositories:[{name:'b',id:2}]};
 assert.deepEqual(activationScope(null,marker,declaration),[{name:'b',id:2}]);
 assert.equal(activationScope(marker,marker,declaration),null);
 assert.throws(()=>activationScope(null,{...marker,repositories:[{name:'c',id:3}]},declaration));
 assert.throws(()=>activationScope(null,{...marker,operations:['delete']},declaration));
});
test('the checked-in activation only targets enrolled repositories with unique immutable IDs',()=>{
 const readConfig=name=>JSON.parse(readFileSync(new URL(`../../config/github/${name}.json`,import.meta.url),'utf8'));
 const marker=readConfig('pypi-activation');
 const declaration=pypiDeclaration(readConfig('repository-policy'),readConfig('repositories'));
 assert.deepEqual(activationScope(null,marker,declaration),marker.repositories);
 assert.equal(activationScope(marker,marker,declaration),null);
});
