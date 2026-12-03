// One malformed request used to kill the editor: `GET /%` threw URIError inside
// an async request handler, nobody awaited the rejected promise, and Node exited.
// This boots the real server and checks the process survives bad request targets.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = 4700 + Math.floor(Math.random() * 300);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pagecraft-crash-'));
const WORKSPACE = path.join(TMP, 'site');

let server;

/** Raw HTTP so the path is sent byte-for-byte (fetch/URL would reject it first). */
function request(method, rawPath) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, method, path: rawPath }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function waitForServer() {
  for (let i = 0; i < 80; i++) {
    try {
      if ((await request('GET', '/api/workspace')).status === 200) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server did not start');
}

before(async () => {
  fs.mkdirSync(WORKSPACE, { recursive: true });
  fs.writeFileSync(path.join(WORKSPACE, 'index.html'), '<html><body>workspace index</body></html>');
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

test('a malformed percent-escape is a 400, not a crash', async () => {
  const r = await request('GET', '/%');
  assert.equal(r.status, 400);
  assert.match(r.body, /Caminho inválido/);
  assert.equal(server.exitCode, null, 'server process exited');
});

test('a malformed escape inside a preview path is refused too', async () => {
  const r = await request('GET', '/preview/%zz');
  assert.equal(r.status, 400);
});

test('the server keeps serving normal requests afterwards', async () => {
  const r = await request('GET', '/api/workspace');
  assert.equal(r.status, 200);
  assert.equal(server.exitCode, null, 'server process exited');
});

test('a normal preview still works', async () => {
  const r = await request('GET', '/preview/index.html');
  assert.equal(r.status, 200);
  assert.match(r.body, /workspace index/);
});

test('a bad Host is still rejected before the path is parsed', async () => {
  const status = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: '/%', headers: { Host: 'evil.example' } }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end();
  });
  assert.equal(status, 403);
  assert.equal(server.exitCode, null, 'server process exited');
});
