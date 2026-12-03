import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripActive, isActiveUrl } from '../../server/sanitize.mjs';

test('rewrites entity-encoded javascript: URLs (hex)', () => {
  const out = stripActive('<a href="jav&#x61;script:alert(1)">x</a>');
  assert.match(out, /href="#"/);
  assert.doesNotMatch(out, /javascript|alert/i);
});

test('rewrites entity-encoded javascript: URLs (decimal)', () => {
  const out = stripActive('<a href="jav&#97;script:alert(1)">x</a>');
  assert.match(out, /href="#"/);
  assert.doesNotMatch(out, /javascript|alert/i);
});

test('rewrites entity-encoded javascript: URLs (named colon)', () => {
  const out = stripActive('<a href="javascript&colon;alert(1)">x</a>');
  assert.match(out, /href="#"/);
  assert.doesNotMatch(out, /javascript|alert/i);
});

test('rewrites schemes hidden behind whitespace/control characters', () => {
  for (const value of ['java\tscript:alert(1)', 'java\nscript:alert(1)', ' java script:alert(1)']) {
    const out = stripActive(`<a href="${value}">x</a>`);
    assert.match(out, /href="#"/, `not neutralized: ${JSON.stringify(value)}`);
    assert.doesNotMatch(out, /alert/i);
  }
});

test('rewrites unquoted and src attributes too', () => {
  const out = stripActive('<img src=jav&#x61;script:alert(1)><a href=JaVaScRiPt&colon;alert(1)>x</a>');
  assert.doesNotMatch(out, /javascript|alert/i);
  assert.match(out, /src="#"/);
});

test('rewrites encoded data:text/html and vbscript: URLs', () => {
  assert.match(stripActive('<a href="data&#58;text/html,<script>">x</a>'), /href="#"/);
  assert.match(stripActive('<a href="vbscript:msgbox(1)">x</a>'), /href="#"/);
});

test('keeps ordinary links untouched', () => {
  const html = '<a href="https://example.com/?a=1&b=2">x</a><a href="mailto:a@b.c">m</a><a href="#top">t</a>';
  assert.equal(stripActive(html), html);
});

test('still drops script tags and inline handlers', () => {
  const out = stripActive('<script>alert(1)</script><img src="x.png" onerror="alert(2)">');
  assert.doesNotMatch(out, /<script|onerror|alert/i);
  assert.match(out, /src="x\.png"/);
});

test('isActiveUrl sees through the bypass', () => {
  assert.equal(isActiveUrl('jav&#x61;script:alert(1)'), true);
  assert.equal(isActiveUrl('https://example.com'), false);
});
