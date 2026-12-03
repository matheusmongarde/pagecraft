import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { safeJoin } from '../../server/safe-path.mjs';

const BASE = path.resolve('/work/site');

test('keeps normal files inside the workspace', () => {
  assert.equal(safeJoin(BASE, 'index.html'), path.join(BASE, 'index.html'));
  assert.equal(safeJoin(BASE, '.pagecraft/uploads/img_1.png'), path.join(BASE, '.pagecraft/uploads/img_1.png'));
});

test('allows .. that still resolves inside the workspace', () => {
  assert.equal(safeJoin(BASE, 'pages/../index.html'), path.join(BASE, 'index.html'));
});

test('rejects a .. escape into a sibling folder', () => {
  assert.equal(safeJoin(BASE, '../site-backup/secret.txt'), null);
});

test('rejects sibling folders whose name starts with the workspace name', () => {
  // "/work/site" is a string prefix of "/work/site-old": a startsWith() check
  // would happily return this path.
  assert.equal(safeJoin(BASE, '../site-old/secret.txt'), null);
  assert.equal(safeJoin(BASE, '../siteX/index.html'), null);
});

test('rejects absolute paths', () => {
  assert.equal(safeJoin(BASE, '/etc/passwd'), null);
  if (process.platform === 'win32') assert.equal(safeJoin(BASE, 'C:\\Windows\\win.ini'), null);
});

test('rejects the workspace root itself', () => {
  assert.equal(safeJoin(BASE, '.'), null);
  assert.equal(safeJoin(BASE, ''), null);
});

test('rejects NUL bytes and non-strings', () => {
  assert.equal(safeJoin(BASE, 'index.html\0.png'), null);
  assert.equal(safeJoin(BASE, null), null);
  assert.equal(safeJoin(BASE, undefined), null);
});
