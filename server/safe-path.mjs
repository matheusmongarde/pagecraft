import path from 'node:path';

/**
 * Resolve `rel` inside `base` and refuse anything that escapes it.
 *
 * The obvious implementation (`resolved.startsWith(base)`) is wrong: a sibling
 * folder whose name starts with the workspace name (`/work` vs `/work-backup`)
 * passes the prefix test, so `../work-backup/x` is served/written outside the
 * workspace. Compare with path.relative() instead, which is boundary-aware.
 *
 * Returns null for absolute paths, NUL bytes, `..` escapes and the base itself.
 * Lexical only: symlinks inside the workspace are not resolved.
 */
export function safeJoin(base, rel) {
  if (typeof rel !== 'string' || rel.includes('\0')) return null;
  const baseDir = path.resolve(base);
  const target = path.resolve(baseDir, rel);
  const fromBase = path.relative(baseDir, target);
  if (!fromBase || fromBase.startsWith('..') || path.isAbsolute(fromBase)) return null;
  return target;
}

export default safeJoin;
