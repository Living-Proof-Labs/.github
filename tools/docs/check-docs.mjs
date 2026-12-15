#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Validate organization documentation before the root site publishes it:
// declared pages exist, local links and fragments resolve, the directory names only
// inventoried repositories, redirects target published pages, and Mermaid blocks
// stay within what the site and GitHub both render.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MERMAID_TYPES = ['flowchart', 'graph', 'sequenceDiagram', 'stateDiagram-v2', 'classDiagram', 'erDiagram'];
const MARKERS = ['manuals', 'projects'];

// Cells of the table under "## Project directory", header and separator excluded.
export function directoryRows(text) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => /^## Project directory\s*$/.test(l));
  if (start < 0) return [];
  const tableRows = [];
  const listRows = [];
  for (const line of lines.slice(start + 1)) {
    if (/^## /.test(line)) break;
    if (line.startsWith('|')) {
      tableRows.push(line.slice(1, -1).split(' | ').map((c) => c.trim()));
    } else if (/^- \*\*/.test(line)) {
      const ghMatch = line.match(/(\[[^\]]+\]\(https:\/\/github\.com\/Living-Proof-Labs\/[^)/]+\))/);
      const ghLink = ghMatch ? ghMatch[1] : '';
      const rest = ghLink ? line.replace(ghLink, '') : line;
      listRows.push([line, '', ghLink, rest]);
    }
  }
  const dataTableRows = tableRows[1]?.every((c) => /^:?-{3,}:?$/.test(c)) ? tableRows.slice(2) : tableRows;
  return [...dataTableRows, ...listRows];
}

export function slugify(text) {
  return text
    .replace(/<[^>]+>/g, '')
    .replace(/[`*_]/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/[\s]+/g, '-');
}

// Split Markdown into prose lines and fenced blocks so links inside code are ignored.
export function scan(text) {
  const prose = [];
  const fences = [];
  let fence = null;
  text.split('\n').forEach((line, index) => {
    const open = line.match(/^\s*(```+|~~~+)\s*([\w-]*)/);
    if (fence) {
      if (open && line.trim().startsWith(fence.marker)) {
        fences.push(fence);
        fence = null;
      } else fence.body.push(line);
    } else if (open) {
      fence = { marker: open[1], lang: open[2], line: index + 1, body: [] };
    } else prose.push({ line: index + 1, text: line });
  });
  if (fence) fences.push({ ...fence, unclosed: true });
  return { prose, fences };
}

export function anchors(text) {
  const ids = new Set();
  for (const { text: line } of scan(text).prose) {
    const heading = line.match(/^#{1,6}\s+(.*?)\s*(\{#([\w-]+)\})?\s*$/);
    if (heading) ids.add(heading[3] || slugify(heading[1]));
    for (const m of line.matchAll(/\bid="([^"]+)"/g)) ids.add(m[1]);
  }
  return ids;
}

export function links(text) {
  const found = [];
  for (const { line, text: prose } of scan(text).prose) {
    const stripped = prose.replace(/`[^`]*`/g, '');
    for (const m of stripped.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) found.push({ line, target: m[1] });
  }
  return found;
}

// Relative src, poster and href values in HTML. Markdown links are handled separately.
export function embeddedTargets(text) {
  const found = [];
  for (const { line, text: prose } of scan(text).prose) {
    const stripped = prose.replace(/`[^`]*`/g, '');
    for (const m of stripped.matchAll(/\b(?:src|poster|href)="([^"]*)"/g)) found.push({ line, target: m[1] });
  }
  return found;
}

export function check(root) {
  const errors = [];
  const read = (rel) => readFileSync(path.join(root, rel), 'utf8');
  const site = JSON.parse(read('docs/site.json'));
  const inventory = new Set(JSON.parse(read('config/github/repositories.json')).repositories);
  const pages = new Map();
  const published = new Set();
  for (const page of site.pages) {
    if (!/\.md$/.test(page.path) || !page.title || !page.license) {
      errors.push(`site.json: page ${page.source} needs a .md path, a title and a license`);
    } else if (page.license !== 'Apache-2.0') {
      // Organization documentation is Apache-2.0 only (collaboration-guidelines#162).
      errors.push(`site.json: page ${page.source} license must be Apache-2.0, not ${page.license}`);
    }
    if (published.has(page.path)) errors.push(`site.json: ${page.path} is published twice`);
    published.add(page.path);
    if (!existsSync(path.join(root, page.source))) {
      errors.push(`site.json: missing page ${page.source}`);
      continue;
    }
    pages.set(page.source, read(page.source));
  }
  if (!published.has('index.md')) errors.push('site.json: no index.md homepage');
  const html = new Set([...published].map((p) => p.replace(/\.md$/, '.html')));
  for (const [from, to] of Object.entries(site.redirects || {})) {
    if (html.has(from)) errors.push(`site.json: redirect ${from} would hide a published page`);
    if (!html.has(to.split('#')[0])) errors.push(`site.json: redirect ${from} targets ${to}, which is not a published page`);
  }

  const directory = JSON.parse(read(site.directory));
  for (const kind of MARKERS) {
    const rows = directory[kind] || [];
    if (!rows.length) errors.push(`${site.directory}: no ${kind}`);
    const seen = new Set();
    for (const row of rows) {
      // One repository can publish more than one manual. Repeating the same
      // repository and URL is still an error. Projects stay one row per repository.
      const identity = kind === 'manuals' ? `${row.repository}\0${row.url || ''}` : row.repository;
      if (seen.has(identity)) errors.push(`${site.directory}: ${kind} lists ${row.repository} twice`);
      seen.add(identity);
      if (!inventory.has(row.repository)) {
        errors.push(`${site.directory}: ${kind} entry ${row.repository} is not in config/github/repositories.json`);
      }
      if (row.documentation && (kind !== 'projects' || !row.documentation.label ||
          (row.documentation.url ? !/^https:\/\//.test(row.documentation.url) : row.documentation.label !== 'Deprecated pending removal'))) {
        errors.push(`${site.directory}: invalid documentation destination for ${row.repository}`);
      }
      if (kind === 'manuals' && !/^https:\/\//.test(row.url || '')) errors.push(`${site.directory}: manual ${row.repository} needs an https url`);
    }
  }
  const home = site.pages.find((p) => p.path === 'index.md');
  if (home && pages.has(home.source)) {
    for (const kind of MARKERS) {
      const text = pages.get(home.source);
    }
  }

  const listed = (directory.projects || []).map((p) => p.repository);
  for (const repo of inventory) if (!listed.includes(repo)) errors.push(`${site.directory}: projects is missing inventory repository ${repo}`);
  if (home && pages.has(home.source)) {
    const owner = 'https://github.com/Living-Proof-Labs/';
    const manuals = new Map();
    for (const manual of directory.manuals || []) {
      const urls = manuals.get(manual.repository) ?? [];
      urls.push(manual.url);
      manuals.set(manual.repository, urls);
    }
    const rows = directoryRows(pages.get(home.source));
    const repos = rows.map((r) => (r[2] || '').match(/\]\(https:\/\/github\.com\/Living-Proof-Labs\/([^)]+)\)/)?.[1] || r[2]);
    for (const repo of listed) if (!repos.includes(repo)) errors.push(`${home.source}: project directory is missing row ${repo}`);
    for (const repo of repos) if (!listed.includes(repo)) errors.push(`${home.source}: project directory has extra row ${repo}`);
    rows.forEach((r, i) => {
      const repo = repos[i];
      if (!listed.includes(repo)) return;
      if (!(r[2] || '').includes(`](${owner}${repo})`)) errors.push(`${home.source}: row ${repo} must link ${owner}${repo}`);
      const urls = manuals.get(repo) || [];
      const destination = directory.projects.find((p) => p.repository === repo)?.documentation;
      if (urls.length && destination) errors.push(`${site.directory}: ${repo} has both a manual and a documentation destination`);
      if (destination) {
        const want = destination.url ? `[${destination.label}](${destination.url})` : destination.label;
        if (!(r[3] || '').includes(want)) errors.push(`${home.source}: row ${repo} manual must be ${want}`);
      } else if (urls.length) {
        for (const url of urls) {
          if (!(r[3] || '').includes(`](${url})`)) errors.push(`${home.source}: row ${repo} manual must be ${url}`);
        }
      } else if (!(r[3] || '').includes('Not yet published')) {
        errors.push(`${home.source}: row ${repo} manual must be Not yet published`);
      }
    });
  }

  const ids = new Map([...pages].map(([source, text]) => [source, anchors(text)]));
  for (const [source, text] of pages) {
    const where = path.posix.dirname(source);
    for (const { line, target } of links(text)) {
      if (/^[a-z][\w+.-]*:/i.test(target) || target.startsWith('//')) continue;
      const [file, fragment] = target.split('#');
      const resolved = file ? path.posix.normalize(path.posix.join(where, decodeURIComponent(file))) : source;
      if (resolved.startsWith('..') || resolved.startsWith('/')) {
        errors.push(`${source}:${line}: ${target} leaves the repository`);
        continue;
      }
      if (/\.html$/.test(file)) {
        errors.push(`${source}:${line}: link ${target} to the .md source, not published .html`);
        continue;
      }
      if (!existsSync(path.join(root, resolved))) {
        errors.push(`${source}:${line}: broken link ${target} (${resolved} does not exist)`);
        continue;
      }
      if (fragment && ids.has(resolved) && !ids.get(resolved).has(fragment)) {
        errors.push(`${source}:${line}: broken fragment ${target} (no #${fragment} in ${resolved})`);
      }
    }
    for (const { line, target } of embeddedTargets(text)) {
      if (!target || target.startsWith('#') || /^[a-z][\w+.-]*:/i.test(target) || target.startsWith('//')) continue;
      const [file] = target.split('#');
      if (!file) continue;
      const resolved = path.posix.normalize(path.posix.join(where, decodeURIComponent(file)));
      if (resolved.startsWith('..') || resolved.startsWith('/')) {
        errors.push(`${source}:${line}: ${target} leaves the repository`);
        continue;
      }
      if (!existsSync(path.join(root, resolved))) {
        errors.push(`${source}:${line}: missing media ${target} (${resolved} does not exist)`);
      }
    }
    for (const fence of scan(text).fences) {
      if (fence.unclosed) errors.push(`${source}:${fence.line}: unclosed code fence`);
      if (fence.lang !== 'mermaid') continue;
      const first = fence.body.find((l) => l.trim() && !l.trim().startsWith('%%')) || '';
      if (!MERMAID_TYPES.includes(first.trim().split(/\s+/)[0])) {
        errors.push(`${source}:${fence.line}: Mermaid type "${first.trim()}" is not one of ${MERMAID_TYPES.join(', ')}`);
      }
      if (fence.body.some((l) => l.includes('%%{init'))) errors.push(`${source}:${fence.line}: Mermaid %%{init}%% overrides the site theme`);
    }
  }
  return errors;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = process.argv[2] || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const errors = check(root);
  for (const error of errors) console.error(error);
  if (errors.length) process.exit(1);
  const site = JSON.parse(readFileSync(path.join(root, 'docs/site.json'), 'utf8'));
  console.log(`organization documentation: ${site.pages.length} pages, links, fragments, directory and diagrams valid`);
}
