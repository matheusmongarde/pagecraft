// Second-pass sanitizer for HTML coming from an imported .pagecraft.json.
// The editor already cleans markup with a real DOM; this pass is defense in
// depth, so it must see through the encodings an attacker can use to hide a
// scheme (e.g. `jav&#x61;script:` or `javascript&colon;`).

const NAMED_ENTITIES = {
  amp: '&',
  colon: ':',
  tab: '\t',
  newline: '\n',
  newline2: '\n',
  lpar: '(',
  rpar: ')',
  sol: '/',
  bsol: '\\',
  quest: '?',
  num: '#',
  percnt: '%',
  period: '.',
  comma: ',',
  semi: ';',
};

function fromCodePoint(code, fallback) {
  if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return fallback;
  try {
    return String.fromCodePoint(code);
  } catch {
    return fallback;
  }
}

/** Decode the character references a browser would decode inside an attribute value. */
export function decodeEntities(value) {
  return String(value)
    .replace(/&#x([0-9a-f]+);?/gi, (match, hex) => fromCodePoint(parseInt(hex, 16), match))
    .replace(/&#(\d+);?/g, (match, dec) => fromCodePoint(parseInt(dec, 10), match))
    .replace(/&([a-z][a-z0-9]+);?/gi, (match, name) => {
      const key = name.toLowerCase();
      return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, key) ? NAMED_ENTITIES[key] : match;
    });
}

/** True when a URL attribute points at a script-capable scheme, however it was encoded. */
export function isActiveUrl(value) {
  // URL parsers drop ASCII whitespace/control characters inside the scheme,
  // so `java\tscript:` and `java\nscript:` both run in a browser.
  const normalized = decodeEntities(value).replace(/[\u0000-\u0020\u007f]+/g, '').toLowerCase();
  return /^(?:javascript:|vbscript:|data:text\/html)/.test(normalized);
}

function neutralizeUrlAttributes(html) {
  return html.replace(
    /\b(href|src|action|formaction|xlink:href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
    (match, attr, doubleQuoted, singleQuoted, unquoted) => {
      const value = doubleQuoted ?? singleQuoted ?? unquoted ?? '';
      return isActiveUrl(value) ? `${attr}="#"` : match;
    }
  );
}

/** Crude second pass: no scripts, handlers or js: URLs (including entity-encoded ones). */
export function stripActive(html) {
  const element = 'script|iframe|object|embed|base|meta|frame|frameset|applet|form';
  const cleaned = String(html)
    // Whole paired element first, then any leftover opening/closing/void tag.
    .replace(new RegExp(`<\\s*(?:${element})\\b[^>]*>[\\s\\S]*?<\\s*\\/\\s*(?:${element})\\s*>`, 'gi'), '')
    .replace(new RegExp(`<\\s*\\/?\\s*(?:${element})\\b[^>]*>`, 'gi'), '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/<link\b(?![^>]*fonts\.googleapis\.com)[^>]*>/gi, '')
    .replace(/@import[^;]*;/gi, '');
  return neutralizeUrlAttributes(cleaned);
}
