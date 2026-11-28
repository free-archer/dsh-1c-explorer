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
 * Whether `child` is `parent` itself or lives under it. Both arguments must be
 * absolute, already-resolved POSIX paths.
 * @param {string} parent - resolved root path.
 * @param {string} child - resolved candidate path.
 */
export function isInside(parent, child) {
  if (child === parent) return true
  const prefix = parent.endsWith('/') ? parent : `${parent}/`
  return child.startsWith(prefix)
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
 * @param {string} [rel] - client path, POSIX separators, relative to the root.
 * @returns {string} absolute path inside the root.
 * @throws {PathPolicyError} on any escape attempt.
 */
export function resolveUnderRoot(root, rel) {
  const base = normalizeRoot(root)
  const raw = typeof rel === 'string' ? rel : ''
  const segments = raw.split('/').filter((segment) => segment !== '' && segment !== '.')
  for (const segment of segments) {
    if (segment === '..') {
      throw new PathPolicyError('PATH_ESCAPE', 'переход вверх по дереву (..) запрещён')
    }
    if (segment.includes('\0')) {
      throw new PathPolicyError('PATH_INVALID', 'недопустимые символы в пути')
    }
  }
  const absolute = segments.length === 0 ? base : `${base}/${segments.join('/')}`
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
