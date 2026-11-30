// SPDX-License-Identifier: Apache-2.0
// The live manual URL check against a real local HTTP server and the real
// fetch: HEAD failures fall back to GET, redirects are followed, a dropped
// connection is a HEAD failure, and only the GET result decides (#214).
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { checkLiveManuals } from '../../tools/docs/check-live-manuals.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MANUAL = 'https://docs.livingprooflabs.com/verification-reports-action/';

// Path /<head>/<get>: answer HEAD with <head> and GET with <get>. A status of
// "drop" destroys the socket; "to-<path>" redirects (302) to /<path with ~ as />.
function answer(req, res, spec) {
  if (spec === 'drop') return req.socket.destroy();
  if (spec.startsWith('to-')) {
    res.writeHead(302, { Location: `/${spec.slice(3).replaceAll('~', '/')}` });
    return res.end();
  }
  res.writeHead(Number(spec));
  res.end(req.method === 'GET' ? 'body' : undefined);
}

async function withServer(fn) {
  const log = [];
  const server = createServer((req, res) => {
    log.push(`${req.method} ${req.url}`);
    const [, head, get] = req.url.split('/');
    answer(req, res, req.method === 'HEAD' ? head : get);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    return await fn(base, log);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

// Real fetch for the manual under test (rewritten to the local server); every
// other manual is a local 200, and the GitHub API is answered in memory.
function run(base, route) {
  const fetchImpl = async (url, init = {}) => {
    if (/\/repos\/Living-Proof-Labs\/[^/]+$/.test(url)) {
      return { ok: true, status: 200, json: async () => ({ archived: false }) };
    }
    return fetch(url === MANUAL ? `${base}/${route}` : `${base}/200/200`, init);
  };
  return checkLiveManuals(ROOT, { fetchImpl, token: '' });
}

const manualLog = (log, route) => log.filter((line) => line.endsWith(` /${route}`));

test('real HTTP: any HEAD failure with GET 200 passes after exactly HEAD then GET', async () => {
  await withServer(async (base, log) => {
    for (const head of ['405', '403', '404', '500', '503', 'drop']) {
      const route = `${head}/200`;
      const result = await run(base, route);
      assert.deepEqual(result.errors, [], `HEAD ${head}`);
      assert.deepEqual(manualLog(log, route), [`HEAD /${route}`, `GET /${route}`], `HEAD ${head}`);
    }
  });
});

test('real HTTP: a HEAD failure with GET 404 fails with the GET status, GET sent once', async () => {
  await withServer(async (base, log) => {
    for (const head of ['405', '503', 'drop']) {
      const route = `${head}/404`;
      const result = await run(base, route);
      assert.deepEqual(result.errors, [`${MANUAL}: HTTP 404`], `HEAD ${head}`);
      assert.deepEqual(manualLog(log, route), [`HEAD /${route}`, `GET /${route}`], `HEAD ${head}`);
    }
  });
});

test('real HTTP: a HEAD success skips GET', async () => {
  await withServer(async (base, log) => {
    const route = '200/404';
    const result = await run(base, route);
    assert.deepEqual(result.errors, []);
    assert.deepEqual(manualLog(log, route), [`HEAD /${route}`]);
  });
});

test('real HTTP: a GET that keeps failing is reported after one retry', async () => {
  await withServer(async (base, log) => {
    const route = '503/drop';
    const result = await run(base, route);
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0], /^https:\/\/docs\.livingprooflabs\.com\/verification-reports-action\/: request failed/);
    assert.deepEqual(manualLog(log, route), [`HEAD /${route}`, `GET /${route}`, `GET /${route}`]);
  });
});

test('real HTTP: redirects are followed for HEAD and for the GET fallback', async () => {
  await withServer(async (base, log) => {
    // HEAD redirect to a page that answers HEAD 200: passes on HEAD alone.
    let result = await run(base, 'to-200~200/200');
    assert.deepEqual(result.errors, []);
    assert.deepEqual(log.filter((l) => l.startsWith('GET')).filter((l) => !l.endsWith('/200/200')), []);
    // Redirect to a page whose HEAD is 503 and GET 200: the GET fallback follows
    // the redirect too and passes.
    result = await run(base, 'to-503~200/to-503~200');
    assert.deepEqual(result.errors, []);
    assert.ok(log.includes('HEAD /503/200') && log.includes('GET /503/200'));
    // Redirect to a page whose GET is 404: fails with the final status.
    result = await run(base, 'to-405~404/to-405~404');
    assert.deepEqual(result.errors, [`${MANUAL}: HTTP 404`]);
  });
});
