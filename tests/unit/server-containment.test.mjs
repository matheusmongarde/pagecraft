// Boots the real server against a throwaway workspace and checks that the HTTP
// layer cannot be walked out of it (path traversal on /preview and /api/save).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = 4400 + Math.floor(Math.random() * 300);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pagecraft-test-'));
const WORKSPACE = path.join(TMP, 'site');
// Sibling whose name starts with the workspace name: string-prefix checks leak into it.
const SIBLING = path.join(TMP, 'site-old');

let server;

/** Raw HTTP so the path is sent exactly as written (fetch/URL would normalize %2e%2e). */
function request(method, rawPath, body) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const req = http.request(
      {
        host: '127.0.0.1',
        port: PORT,
        method,
        path: rawPath,
        headers: payload
          ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
          : undefined,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function waitForServer() {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await request('GET', '/api/workspace');
      if (r.status === 200) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server did not start');
}

before(async () => {
  fs.mkdirSync(WORKSPACE, { recursive: true });
  fs.mkdirSync(SIBLING, { recursive: true });
  fs.writeFileSync(path.join(WORKSPACE, 'index.html'), '<html><body>workspace index</body></html>');
  fs.writeFileSync(path.join(SIBLING, 'secret.txt'), 'TOP-SECRET-OUTSIDE-WORKSPACE');

  server = spawn(process.execPath, [path.join(ROOT, 'server', 'index.mjs')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), PAGECRAFT_DIR: WORKSPACE, PAGECRAFT_NO_UPDATE_CHECK: '1' },
    stdio: 'ignore',
  });
  await waitForServer();
});

after(() => {
  server?.kill();
  fs.rmSync(TMP, { recursive: true, force: true });
});

test('serves a page that really is inside the workspace', async () => {
  const r = await request('GET', '/preview/index.html');
  assert.equal(r.status, 200);
  assert.match(r.body, /workspace index/);
});

test('allows a .. that stays inside the workspace', async () => {
  const r = await request('GET', '/preview/.pagecraft/%2e%2e%2findex.html');
  assert.equal(r.status, 200);
});

test('GET /preview refuses .. escapes into a sibling folder', async () => {
  const r = await request('GET', '/preview/%2e%2e%2fsite-old%2fsecret.txt');
  assert.equal(r.status, 404);
  assert.ok(!r.body.includes('TOP-SECRET'), 'leaked a file from outside the workspace');
});

test('GET /preview refuses absolute paths', async () => {
  const r = await request('GET', '/preview//etc/hostname');
  assert.equal(r.status, 404);
});

test('POST /api/save refuses to write outside the workspace', async () => {
  const r = await request('POST', '/api/save', { file: '../site-old/pwned.html', html: '<h1>x</h1>' });
  assert.equal(r.status, 400);
  assert.equal(fs.existsSync(path.join(SIBLING, 'pwned.html')), false, 'wrote a file outside the workspace');
});

test('POST /api/save still writes inside the workspace', async () => {
  const r = await request('POST', '/api/save', { file: 'page2.html', html: '<h1>ok</h1>' });
  assert.equal(r.status, 200);
  assert.equal(fs.readFileSync(path.join(WORKSPACE, 'page2.html'), 'utf8'), '<h1>ok</h1>');
});
