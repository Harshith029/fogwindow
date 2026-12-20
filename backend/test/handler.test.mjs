// The Lambda handler end to end: static files, security headers, path traversal and the
// error envelope. Outside services are replaced by a stubbed fetch, so no network is used.
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, test } from 'node:test';

const realFetch = globalThis.fetch;
let publicDir;
let handler;

before(async () => {
  publicDir = await mkdtemp(join(tmpdir(), 'fogwindow-public-'));
  await writeFile(join(publicDir, 'index.html'), '<!doctype html><title>FogWindow</title>');
  await writeFile(join(publicDir, 'app.js'), 'export {};');
  // Set before the import: the handler reads both at load time.
  process.env.FOGWINDOW_PUBLIC_DIR = publicDir;
  delete process.env.CACHE_TABLE;
  ({ handler } = await import('../src/index.mjs'));
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

after(async () => {
  await rm(publicDir, { recursive: true, force: true });
});

const get = (rawPath, queryStringParameters) => handler({ rawPath, queryStringParameters });

test('serves the page with a strict content security policy', async () => {
  const res = await get('/');
  assert.equal(res.statusCode, 200);
  assert.match(res.headers['content-type'], /^text\/html/);
  assert.equal(res.headers['cache-control'], 'no-cache');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  const csp = res.headers['content-security-policy'];
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
});

test('serves scripts with a JavaScript type and a short cache', async () => {
  const res = await get('/app.js');
  assert.equal(res.statusCode, 200);
  assert.match(res.headers['content-type'], /^text\/javascript/);
  assert.equal(res.headers['cache-control'], 'public, max-age=300');
});

test('refuses any path outside the public folder', async () => {
  for (const path of ['/../template.yaml', '/..%2Fpackage.json', '/%2e%2e/src/index.mjs', '/sub/app.js', '/.env', '/missing.js']) {
    const res = await get(path);
    assert.equal(res.statusCode, 404, path);
    assert.deepEqual(JSON.parse(res.body), { ok: false, error: 'Not found' }, path);
  }
});

test('answers the health check', async () => {
  const res = await get('/api/health');
  assert.equal(res.statusCode, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true, data: { status: 'ok' } });
});

test('rejects bad input with 400 and a readable message, before any network call', async () => {
  globalThis.fetch = () => assert.fail('no network call expected');
  for (const query of [{ to: 'Agra' }, { from: 'Delhi', to: 'Agra', flex: '1e0' }, { from: 'Delhi', to: 'Agra', flex: '' }]) {
    const res = await get('/api/plan', query);
    assert.equal(res.statusCode, 400, JSON.stringify(query));
    const body = JSON.parse(res.body);
    assert.equal(body.ok, false);
    assert.ok(body.error.length > 0);
    assert.equal(res.headers['cache-control'], 'no-store');
  }
});

test('reports an unreachable weather or road service as 502', async () => {
  globalThis.fetch = async () => {
    throw new TypeError('fetch failed');
  };
  const res = await get('/api/plan', { from: 'Delhi', to: 'Agra' });
  assert.equal(res.statusCode, 502);
  assert.match(JSON.parse(res.body).error, /weather or road service/);
});

test('reports a bug as a generic 500 without internal details', async () => {
  // A 200 with an empty body makes the parser itself fail: a bug, not an outage.
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => null });
  const res = await get('/api/plan', { from: 'Delhi', to: 'Agra' });
  assert.equal(res.statusCode, 500);
  const { error } = JSON.parse(res.body);
  assert.match(error, /went wrong on our side/);
  assert.doesNotMatch(error, /null|TypeError|stack/i);
});
