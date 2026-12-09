// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { anchors, check, slugify } from '../../tools/docs/check-docs.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function copy() {
  const dir = mkdtempSync(path.join(tmpdir(), 'org-docs-'));
  cpSync(path.join(ROOT, 'docs'), path.join(dir, 'docs'), { recursive: true });
  cpSync(path.join(ROOT, 'config'), path.join(dir, 'config'), { recursive: true });
  cpSync(path.join(ROOT, 'AGENTS.md'), path.join(dir, 'AGENTS.md'));
  // The published owner guide links the repository root files it tells an owner to run.
  cpSync(path.join(ROOT, 'README.md'), path.join(dir, 'README.md'));
  mkdirSync(path.join(dir, 'scripts'));
  cpSync(path.join(ROOT, 'scripts/app-token'), path.join(dir, 'scripts/app-token'));
  cpSync(path.join(ROOT, 'scripts/apply-repo-policy'), path.join(dir, 'scripts/apply-repo-policy'));
  return dir;
}
const edit = (dir, rel, fn) => writeFileSync(path.join(dir, rel), fn(readFileSync(path.join(dir, rel), 'utf8')));
const json = (dir, rel, fn) => edit(dir, rel, (t) => JSON.stringify(fn(JSON.parse(t)), null, 2));

test('the organization documentation is valid as committed', () => {
  assert.deepEqual(check(ROOT), []);
});

test('the bot GitHub Apps owner guide is a published page', () => {
  const site = JSON.parse(readFileSync(path.join(ROOT, 'docs/site.json'), 'utf8'));
  const page = site.pages.find((p) => p.source === 'docs/GITHUB-APPS.md');
  assert.equal(page?.path, 'github-apps.md');
  assert.equal(page.title, 'Bot GitHub Apps');
  assert.equal(page.license, 'Apache-2.0');
  assert.equal(site.pages.at(-1).source, 'docs/GITHUB-APPS.md');
  assert.match(readFileSync(path.join(ROOT, 'docs/GITHUB-APPS.md'), 'utf8'), /SPDX-License-Identifier: Apache-2\.0/);
});

test('architecture is published, in navigation, and reachable from the homepage', () => {
  const site = JSON.parse(readFileSync(path.join(ROOT, 'docs/site.json'), 'utf8'));
  assert.ok(site.pages.some((p) => p.source === 'docs/architecture/verification-architecture.md'));
  assert.match(readFileSync(path.join(ROOT, 'docs/index.md'), 'utf8'), /\]\(architecture\/verification-architecture\.md\)/);
});

test('slugs and explicit ids match the published anchors', () => {
  assert.equal(slugify('Run and series flow'), 'run-and-series-flow');
  assert.equal(slugify('Evaluation is not diagnosis'), 'evaluation-is-not-diagnosis');
  assert.deepEqual([...anchors('# A `b` c\n<a id="keep"></a>\n```\n# not a heading\n```\n')], ['a-b-c', 'keep']);
});

test('a page declared under any license other than Apache-2.0 fails', () => {
  for (const license of ['CC-BY-4.0', 'MIT']) {
    const dir = copy();
    json(dir, 'docs/site.json', (s) => ({ ...s, pages: s.pages.map((p) => (p.source === 'docs/index.md' ? { ...p, license } : p)) }));
    assert.ok(check(dir).some((e) => e.includes(`docs/index.md license must be Apache-2.0, not ${license}`)), license);
  }
});

test('organization pages carry no CC BY SPDX header', () => {
  const site = JSON.parse(readFileSync(path.join(ROOT, 'docs/site.json'), 'utf8'));
  for (const page of site.pages) {
    assert.doesNotMatch(readFileSync(path.join(ROOT, page.source), 'utf8'), /SPDX-License-Identifier: CC-BY/, page.source);
  }
});

test('a missing declared page fails', () => {
  const dir = copy();
  json(dir, 'docs/site.json', (s) => ({ ...s, pages: [...s.pages, { source: 'docs/gone.md', path: 'gone.md', title: 'Gone', license: 'Apache-2.0' }] }));
  assert.ok(check(dir).some((e) => e.includes('missing page docs/gone.md')));
});

test('a broken link, a broken fragment and a published .html link fail', () => {
  const dir = copy();
  edit(dir, 'docs/index.md', (t) => t + '\n[a](nowhere.md) [b](vision.md#no-such-section) [c](vision.html)\n');
  const errors = check(dir).join('\n');
  assert.match(errors, /broken link nowhere\.md/);
  assert.match(errors, /broken fragment vision\.md#no-such-section/);
  assert.match(errors, /link vision\.html to the \.md source/);
});

test('links inside code are not checked', () => {
  const dir = copy();
  edit(dir, 'docs/index.md', (t) => t + '\n```text\n[a](nowhere.md)\n```\n`[b](nowhere.md)`\n');
  assert.deepEqual(check(dir), []);
});

test('a directory entry outside the inventory fails', () => {
  const dir = copy();
  json(dir, 'docs/directory.json', (d) => ({ ...d, projects: [...d.projects, { repository: 'not-registered', title: 'X', summary: 'Y' }] }));
  assert.ok(check(dir).some((e) => e.includes('not-registered is not in config/github/repositories.json')));
});

test('the homepage directory links every listed repository and manual', () => {
  const dir = copy();
  edit(dir, 'docs/index.md', (t) => t.replace(/^(\| Common library \|.*)\]\(https:\/\/docs\.livingprooflabs\.com\/livingproof-common\/\)/m, '$1](https://example.com/)'));
  assert.ok(check(dir).some((e) => e.includes('row livingproof-common manual must be https://docs.livingprooflabs.com/livingproof-common/')));
});

test('a redirect must target a published page and must not hide one', () => {
  const dir = copy();
  json(dir, 'docs/site.json', (s) => ({ ...s, redirects: { 'old.html': 'missing.html', 'vision.html': 'index.html' } }));
  const errors = check(dir).join('\n');
  assert.match(errors, /redirect old\.html targets missing\.html/);
  assert.match(errors, /redirect vision\.html would hide a published page/);
});

test('Mermaid outside the supported types or with a theme override fails', () => {
  const dir = copy();
  edit(dir, 'docs/contribute.md', (t) => t + '\n```mermaid\npie title x\n```\n\n```mermaid\n%%{init: {"theme": "dark"}}%%\nflowchart LR\n  a --> b\n```\n');
  const errors = check(dir).join('\n');
  assert.match(errors, /Mermaid type "pie title x"/);
  assert.match(errors, /%%\{init\}%% overrides the site theme/);
});

test('the directory must list every inventory repository', () => {
  const dir = copy();
  json(dir, 'docs/directory.json', (d) => ({ ...d, projects: d.projects.filter((p) => p.repository !== 'website') }));
  assert.ok(check(dir).some((e) => e.includes('missing inventory repository website')));
});

test('a directory table row missing from directory.json fails', () => {
  const dir = copy();
  edit(dir, 'docs/index.md', (t) => t.replace(/^\| Website \|.*\n/m, ''));
  assert.ok(check(dir).some((e) => e.includes('project directory is missing row website')));
});

test('a local video, poster or caption file must exist', () => {
  const dir = copy();
  edit(dir, 'docs/index.md', (t) => t.replace('media/g1-comparison.mp4', 'media/missing-comparison.mp4'));
  assert.ok(check(dir).some((e) => e.includes('missing media media/missing-comparison.mp4')));
});

test('an extra directory table row fails', () => {
  const dir = copy();
  edit(dir, 'docs/index.md', (t) => t.replace(/^(\| Website \|.*\n)/m, '$1| Extra | X. | [extra](https://github.com/Living-Proof-Labs/extra) | Not yet published |\n'));
  assert.ok(check(dir).some((e) => e.includes('project directory has extra row extra')));
});

for (const [label, replacement] of [['This site', 'Manual'], ['Maintainer guide', 'Manual']]) {
  test(`directory preserves the declared ${label} destination`, () => {
    const dir = copy();
    edit(dir, 'docs/index.md', (text) => text.replace(label, replacement));
    assert.ok(check(dir).some((error) => error.includes('manual must be')));
  });
}

test('directory documentation links require HTTPS', () => {
  const dir = copy();
  json(dir, 'docs/directory.json', (d) => {
    d.projects.find((p) => p.repository === 'website').documentation.url = 'http://example.com/';
    return d;
  });
  assert.ok(check(dir).some((error) => error.includes('invalid documentation destination for website')));
});

test('the committed directory lists each project repository once and each manual url once', () => {
  const directory = JSON.parse(readFileSync(path.join(ROOT, 'docs/directory.json'), 'utf8'));
  const projects = directory.projects.map((row) => row.repository);
  assert.deepEqual(projects.filter((repo, i) => projects.indexOf(repo) !== i), []);
  const urls = directory.manuals.map((row) => row.url);
  assert.deepEqual(urls.filter((url, i) => urls.indexOf(url) !== i), []);
});

test('every manual url for a repository must be linked from its directory row', () => {
  const dir = copy();
  const url = 'https://docs.livingprooflabs.com/livingproof/extra/';
  json(dir, 'docs/directory.json', (d) => ({
    ...d,
    manuals: [...d.manuals, { repository: 'livingproof', title: 'Extra manual', url, scope: 'Example' }],
  }));
  assert.ok(check(dir).some((e) => e.includes(`row livingproof manual must be ${url}`)));
});

test('a repository listed twice in manuals or in projects fails', () => {
  for (const kind of ['manuals', 'projects']) {
    const dir = copy();
    json(dir, 'docs/directory.json', (d) => ({ ...d, [kind]: [...d[kind], { ...d[kind][0] }] }));
    const repo = JSON.parse(readFileSync(path.join(dir, 'docs/directory.json'), 'utf8'))[kind][0].repository;
    assert.ok(
      check(dir).some((e) => e.includes(`${kind} lists ${repo} twice`)),
      kind
    );
  }
});

test('the homepage and media notice do not reference a removed live report link', () => {
  const index = readFileSync(path.join(ROOT, 'docs/index.md'), 'utf8');
  assert.doesNotMatch(index, /live report linked under the video/i);
  const notice = readFileSync(path.join(ROOT, 'docs/media/NOTICE.txt'), 'utf8');
  assert.doesNotMatch(notice, /sends readers to the live report/i);
});

test('the 10 newly live manuals are registered in manuals[] with no projects[] documentation destination', () => {
  const directory = JSON.parse(readFileSync(path.join(ROOT, 'docs/directory.json'), 'utf8'));
  const expectedRepos = [
    'livingproof-verifier',
    'livingproof-reporter',
    'livingproof-results',
    'livingproof-results-github-actions',
    'verify-action',
    'report-action',
    'release-action',
    'pypi-action',
    'livingproof-robot',
    'livingproof-sim',
  ];
  for (const repo of expectedRepos) {
    const manuals = directory.manuals.filter((entry) => entry.repository === repo);
    assert.equal(manuals.length, 1, `${repo} should have exactly one manuals[] entry`);
    assert.equal(manuals[0].url, `https://docs.livingprooflabs.com/${repo}/`);
    const project = directory.projects.find((entry) => entry.repository === repo);
    assert.ok(project, `${repo} should exist in projects[]`);
    assert.equal(project.documentation, undefined, `${repo} should not have a projects[].documentation destination`);
  }
});

test('the directory keeps published Manual, report, and Planned rows', () => {
  const directory = JSON.parse(readFileSync(path.join(ROOT, 'docs/directory.json'), 'utf8'));
  const index = readFileSync(path.join(ROOT, 'docs/index.md'), 'utf8');

  const livingproofManuals = directory.manuals.filter((entry) => entry.repository === 'livingproof');
  assert.ok(livingproofManuals.some((entry) => entry.url === 'https://docs.livingprooflabs.com/livingproof/'));
  assert.ok(
    livingproofManuals.some((entry) => entry.url === 'https://docs.livingprooflabs.com/livingproof/verification-report/')
  );
  assert.match(index, /\[Manual\]\(https:\/\/docs\.livingprooflabs\.com\/livingproof\/\)/);
  assert.match(
    index,
    /\[Integrated verification report \(mock run\)\]\(https:\/\/docs\.livingprooflabs\.com\/livingproof\/verification-report\/\)/
  );

  const health = directory.projects.find((entry) => entry.repository === 'livingproof-health');
  assert.equal(health?.documentation?.label, 'Planned (#5)');
  assert.equal(health?.documentation?.url, 'https://github.com/Living-Proof-Labs/livingproof-health/issues/5');
  assert.match(index, /\[Planned \(#5\)\]\(https:\/\/github\.com\/Living-Proof-Labs\/livingproof-health\/issues\/5\)/);

  assert.match(index, /\[Manual\]\(https:\/\/docs\.livingprooflabs\.com\/[^/]+\/\)/);
  assert.doesNotMatch(index, /\|\s*Not yet published\s*\|/);
});
