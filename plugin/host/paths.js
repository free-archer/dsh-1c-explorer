/**
 * Path confinement for the 1C Explorer file API.
 *
 * The browser half reads source files through an HTTP route, which does NOT run
 * through the tool sandbox. This module is therefore the whole file-access
 * boundary: every request resolves one configured codebase root, then one
 * relative path under it, and anything that escapes that root (via `..`, an
 * absolute path, or a symlink) is rejected with a typed error instead of a stack
 * trace.
 *
 * @module dsh-1c-explorer/host/paths
 */

import { realpathSync } from 'node:fs'
import { join } from 'node:path'

/** Rejected path or root a caller must surface as a 400. */
export class PathPolicyError extends Error {
  /**
   * @param {string} code - stable machine code (`ROOT_UNKNOWN`, `PATH_ESCAPE`, ...).
   * @param {string} message - human-readable explanation.
   */
  constructor(code, message) {
    super(message)
    this.name = 'PathPolicyError'
    this.code = code
  }
}

/** Normalize one root to an absolute path with no trailing separator. */
export function normalizeRoot(root) {
  if (typeof root !== 'string' || root.trim() === '') {
    throw new PathPolicyError('ROOT_INVALID', 'корень кодовой базы должен быть строкой')
  }
  return root.replace(/[/\\]+$/, '') || '/'
}

/**
 * One path in the form confinement checks compare: forward slashes and, on
 * Windows, lower case.
 *
 * `realpathSync` returns native separators (`C:\base\src\Module.bsl`) while the
 * resolution below joins the client path with `/`. Comparing the two forms
 * literally rejected every existing file on Windows as a symlink escape — the
 * tree opened, but `/file`, `/git/diff` and `bsl_read` answered `PATH_ESCAPE`.
 * Windows paths are also case-insensitive, so the drive letter and the root's
 * casing must not decide whether a file is inside.
 * @param {string} path - absolute or relative path.
 * @returns {string} comparable form.
 */
function comparablePath(path) {
  const posix = String(path).replace(/\\/g, '/')
  return process.platform === 'win32' ? posix.toLowerCase() : posix
}

/**
 * Whether `child` is `parent` itself or lives under it. Separator style and, on
 * Windows, letter case do not matter; both arguments are expected to be
 * absolute.
 * @param {string} parent - resolved root path.
 * @param {string} child - resolved candidate path.
 */
export function isInside(parent, child) {
  const base = comparablePath(parent)
  const target = comparablePath(child)
  if (target === base) return true
  const prefix = base.endsWith('/') ? base : `${base}/`
  return target.startsWith(prefix)
}

/**
 * Resolve a client-supplied relative path under one root.
 *
 * Rules: the relative part is separator-normalized, `..` segments are rejected
 * outright (no silent normalization), the result must stay inside the root, and
 * when the target already exists its realpath must stay inside the root's
 * realpath (symlink escape).
 *
 * @param {string} root - absolute root path.
 * @param {string} [rel] - client path, either separator style, relative to the root.
 * @returns {string} absolute path inside the root (native spelling).
 * @throws {PathPolicyError} on any escape attempt.
 */
export function resolveUnderRoot(root, rel) {
  const base = normalizeRoot(root)
  const raw = typeof rel === 'string' ? rel : ''
  // Both separators count as separators: a client or tool on Windows may spell
  // `..\..\secret` and that must hit the same rejection as `../../secret`.
  const segments = raw.split(/[/\\]/).filter((segment) => segment !== '' && segment !== '.')
  for (const segment of segments) {
    if (segment === '..') {
      throw new PathPolicyError('PATH_ESCAPE', 'переход вверх по дереву (..) запрещён')
    }
    if (segment.includes('\0')) {
      throw new PathPolicyError('PATH_INVALID', 'недопустимые символы в пути')
    }
  }
  // `join` returns the native spelling: `readdir`/`readFile`/`realpath` compare
  // better with it, and a caller that hands the path back sees one separator
  // style instead of `C:\root/sub/file`.
  const absolute = segments.length === 0 ? base : join(base, ...segments)
  if (!isInside(base, absolute)) {
    throw new PathPolicyError('PATH_ESCAPE', 'путь выходит за пределы корня кодовой базы')
  }
  let real
  try {
    real = realpathSync(absolute)
  } catch {
    return absolute // target does not exist yet: the lexical check above stands
  }
  let realBase
  try {
    realBase = realpathSync(base)
  } catch {
    return absolute
  }
  if (!isInside(realBase, real)) {
    throw new PathPolicyError('PATH_ESCAPE', 'символическая ссылка выводит за пределы корня')
  }
  return absolute
}

/**
 * Pick the root a request addresses: by index into the configured list, or by
 * exact path match (the client echoes back what `/roots` returned).
 * @param {readonly string[]} roots - configured roots.
 * @param {string | number | null | undefined} selector - index or path.
 * @returns {string} the chosen root.
 * @throws {PathPolicyError} when the selector names no configured root.
 */
export function selectRoot(roots, selector) {
  if (roots.length === 0) {
    throw new PathPolicyError('ROOT_UNKNOWN', 'не настроен ни один корень кодовой базы')
  }
  if (selector === undefined || selector === null || selector === '') return roots[0]
  const asIndex = typeof selector === 'number' ? selector : /^\d+$/.test(String(selector)) ? Number(selector) : NaN
  if (!Number.isNaN(asIndex)) {
    if (asIndex < 0 || asIndex >= roots.length) {
      throw new PathPolicyError('ROOT_UNKNOWN', `корень #${asIndex} не существует`)
    }
    return roots[asIndex]
  }
  const wanted = normalizeRoot(String(selector))
  const found = roots.find((root) => normalizeRoot(root) === wanted)
  if (found === undefined) {
    throw new PathPolicyError('ROOT_UNKNOWN', `корень ${wanted} не входит в список разрешённых`)
  }
  return found
}
