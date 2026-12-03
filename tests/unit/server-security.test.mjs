// Boots the real server and checks the local-API hardening: Host/Origin/
// Content-Type validation on every route, and a sandboxing CSP on /visit.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = 4800 + Math.floor(Math.random() * 300);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pagecraft-sec-'));
const WORKSPACE = path.join(TMP, 'site');

let server;

function request(method, rawPath, body, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const req = http.request(
      {
        host: '127.0.0.1',
        port: PORT,
        method,
        path: rawPath,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...extraHeaders,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () =>
          resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8'), headers: res.headers })
        );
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

test('GET with a loopback Host is allowed', async () => {
  const r = await request('GET', '/api/workspace', undefined, { Host: `localhost:${PORT}` });
  assert.equal(r.status, 200);
});

test('GET with a foreign Host is rejected (DNS rebinding)', async () => {
  const r = await request('GET', '/api/workspace', undefined, { Host: 'evil.example' });
  assert.equal(r.status, 403);
});

test('POST from a foreign Origin is rejected and writes nothing', async () => {
  const r = await request(
    'POST',
    '/api/save',
    { file: 'evil.html', html: '<h1>pwned</h1>' },
    { Origin: 'https://evil.example' }
  );
  assert.equal(r.status, 403);
  assert.equal(fs.existsSync(path.join(WORKSPACE, 'evil.html')), false);
});

test('POST from the editor origin is accepted', async () => {
  const r = await request(
    'POST',
    '/api/save',
    { file: 'origin-ok.html', html: '<h1>ok</h1>' },
    { Origin: `http://127.0.0.1:${PORT}` }
  );
  assert.equal(r.status, 200);
  assert.equal(fs.readFileSync(path.join(WORKSPACE, 'origin-ok.html'), 'utf8'), '<h1>ok</h1>');
});

test('POST with a text/plain body is rejected', async () => {
  const r = await request(
    'POST',
    '/api/save',
    { file: 'plain.html', html: '<h1>plain</h1>' },
    { 'Content-Type': 'text/plain' }
  );
  assert.equal(r.status, 415);
  assert.equal(fs.existsSync(path.join(WORKSPACE, 'plain.html')), false);
});

test('POST without a body still works', async () => {
  const r = await request('POST', '/api/agent/ack', undefined);
  assert.equal(r.status, 200);
});

test('GET /visit serves stored HTML with a sandboxing CSP', async () => {
  const posted = await request('POST', '/api/visit', {
    file: 'visit.html',
    html: '<h1>hello</h1><script>alert(1)</script>',
  });
  assert.equal(posted.status, 200);

  const r = await request('GET', '/visit/visit.html');
  assert.equal(r.status, 200);
  const csp = r.headers['content-security-policy'] || '';
  assert.match(csp, /\bsandbox\b/);
  assert.match(csp, /default-src 'none'/);
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
});
