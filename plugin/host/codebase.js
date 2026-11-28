/**
 * Codebase resolution: which roots a call may touch, and how a path becomes a
 * concrete file.
 *
 * Two callers share this module:
 *   - the browser API (no agent context), which passes the session id it belongs
 *     to and gets that session workspace as the derived root;
 *   - the `bsl_*` tools, which pass the calling agent and read
 *     `exec.agent.session.header.cwd`.
 *
 * Every path is confined by {@link resolveUnderRoot}: no `..`, no symlink escape,
 * and only roots from the resolved list.
 *
 * @module dsh-1c-explorer/host/codebase
 */

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { parseOutline, sliceLines } from '../shared/bsl-outline.js'
import { PathPolicyError, normalizeRoot, resolveUnderRoot } from './paths.js'

/** Files above this size are refused as documents (range reads still work via tools). */
export const MAX_DOCUMENT_BYTES = 4 * 1024 * 1024

/**
 * Roots a call may use: explicit config roots first, then the session workspace
 * and its `src` (the conventional 1C dump location).
 * @param {string | undefined} sessionCwd - session workspace path.
 * @param {{ roots: string[], enforcement: string }} config - plugin config.
 * @returns {string[]} roots in priority order, existing directories only.
 */
export function rootsFor(sessionCwd, config) {
  const roots = []
  const add = (candidate) => {
    if (typeof candidate !== 'string' || candidate.trim() === '') return
    const normalized = normalizeRoot(candidate)
    if (roots.includes(normalized)) return
    try {
      if (!statSync(normalized).isDirectory()) return
    } catch {
      return
    }
    roots.push(normalized)
  }
  for (const root of config.roots ?? []) add(root)
  if (typeof sessionCwd === 'string' && sessionCwd !== '') {
    add(join(sessionCwd, 'src'))
    add(sessionCwd)
  } else {
    add(join(process.cwd(), 'src'))
    add(process.cwd())
  }
  return roots
}

/**
 * Resolve a client/tool path to one file inside one of the allowed roots.
 * @param {readonly string[]} roots - allowed roots.
 * @param {string} path - absolute path or path relative to any root.
 * @returns {{ root: string, path: string, absolute: string }} the resolved file.
 * @throws {PathPolicyError} when the path is outside every root or is not a file.
 */
export function resolveFile(roots, path) {
  if (typeof path !== 'string' || path.trim() === '') {
    throw new PathPolicyError('PATH_REQUIRED', 'не указан путь файла')
  }
  const candidate = path.trim()
  const attempts = []
  if (candidate.startsWith('/')) {
    for (const root of roots) {
      const normalized = normalizeRoot(root)
      if (candidate === normalized || candidate.startsWith(`${normalized}/`)) {
        attempts.push({ root: normalized, rel: candidate.slice(normalized.length).replace(/^\//, '') })
      }
    }
    if (attempts.length === 0) {
      throw new PathPolicyError('PATH_OUTSIDE_ROOTS', `файл вне разрешённых корней: ${candidate}`)
    }
  } else {
    for (const root of roots) attempts.push({ root: normalizeRoot(root), rel: candidate })
  }

  for (const attempt of attempts) {
    let absolute
    try {
      absolute = resolveUnderRoot(attempt.root, attempt.rel)
    } catch (error) {
      if (error instanceof PathPolicyError && error.code === 'PATH_ESCAPE') continue
      throw error
    }
    if (!existsSync(absolute)) continue
    let info
    try {
      info = statSync(absolute)
    } catch {
      continue
    }
    if (!info.isFile()) continue
    return { root: attempt.root, path: attempt.rel === '' ? absolute.slice(attempt.root.length + 1) : attempt.rel, absolute }
  }

  throw new PathPolicyError('FILE_NOT_FOUND', `файл не найден в кодовой базе: ${candidate}`)
}

/**
 * Read one module as text plus its structural facts.
 * @param {{ root: string, path: string, absolute: string }} file - resolved file.
 * @returns {{ root: string, path: string, text: string, bom: boolean, eol: string, lines: number, outline: ReturnType<typeof parseOutline> }} document.
 */
export function readDocument(file) {
  const info = statSync(file.absolute)
  if (info.size > MAX_DOCUMENT_BYTES) {
    throw new PathPolicyError('FILE_TOO_LARGE', `файл больше ${MAX_DOCUMENT_BYTES} байт`)
  }
  const bytes = readFileSync(file.absolute)
  const bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
  const text = (bom ? bytes.subarray(3) : bytes).toString('utf8')
  const crlf = (text.match(/\r\n/g) ?? []).length
  const lf = (text.match(/[^\r]\n/g) ?? []).length
  const eol = crlf >= lf ? '\r\n' : '\n'
  return {
    root: file.root,
    path: file.path,
    text,
    bom,
    eol,
    lines: text === '' ? 1 : text.split(/\r\n|\n/).length,
    outline: parseOutline(text),
  }
}

/**
 * Write a module back, preserving the BOM and line endings of the original.
 * @param {string} absolute - file path.
 * @param {string} text - new text (without BOM).
 * @param {{ bom: boolean }} meta - original encoding facts.
 */
export function writeDocument(absolute, text, meta) {
  writeFileSync(absolute, meta.bom ? `\ufeff${text}` : text, 'utf8')
}

/**
 * Pre-read a range of lines for the model.
 * @param {string} text - module text.
 * @param {number} startLine - first line, 1-based.
 * @param {number} endLine - last line, 1-based inclusive.
 * @returns {string} numbered text (`   12 | …`), truncated by the caller.
 */
export function numberedSlice(text, startLine, endLine) {
  const body = sliceLines(text, startLine, endLine)
  if (body === '') return ''
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  return body
    .split(eol)
    .map((line, index) => `${String(startLine + index).padStart(5, ' ')} | ${line}`)
    .join('\n')
}

/**
 * Find method declarations by name across the allowed roots.
 * @param {readonly string[]} roots - allowed roots.
 * @param {string} name - method name (case-insensitive, substring allowed).
 * @param {number} [limit] - maximum hits.
 * @returns {Array<{ root: string, path: string, name: string, kind: string, startLine: number, endLine: number, exported: boolean }>} hits.
 */
export function findMethods(roots, name, limit = 20) {
  const wanted = name.trim().toLowerCase()
  const hits = []
  /** Absolute paths already visited: nested roots overlap, results must not. */
  const seen = new Set()
  if (wanted === '') return hits
  const walk = (root, relative) => {
    if (hits.length >= limit) return
    let entries
    try {
      entries = readdirSync(join(root, relative), { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (hits.length >= limit) return
      const entryPath = relative === '' ? entry.name : `${relative}/${entry.name}`
      if (entry.isDirectory()) {
        if (entry.name === '.git' || entry.name === 'node_modules') continue
        walk(root, entryPath)
        continue
      }
      if (!/\.(bsl|os)$/i.test(entry.name)) continue
      const absolute = join(root, entryPath)
      if (seen.has(absolute)) continue
      seen.add(absolute)
      let text
      try {
        text = readFileSync(absolute, 'utf8')
      } catch {
        continue
      }
      if (!text.includes(name) && !text.toLowerCase().includes(wanted)) continue
      const outline = parseOutline(text)
      for (const method of outline.methods) {
        if (!method.name.toLowerCase().includes(wanted)) continue
        hits.push({
          root,
          path: entryPath,
          name: method.name,
          kind: method.kind,
          startLine: method.startLine,
          endLine: method.endLine,
          exported: method.exported,
        })
        if (hits.length >= limit) return
      }
    }
  }
  for (const root of roots) walk(root, '')
  return hits
}

/**
 * Search the codebase for a literal (or regular expression) needle.
 *
 * Deliberately a streaming walk, not an index: a 1C dump of a few thousand
 * modules is scanned faster than an index can be maintained, and a stale index
 * would be worse than a slow honest answer.
 *
 * @param {readonly string[]} roots - allowed roots.
 * @param {object} request - search request.
 * @param {string} request.query - needle.
 * @param {boolean} [request.regexp] - treat the needle as a regular expression.
 * @param {number} [request.limit] - maximum hits (default 100).
 * @param {number} [request.maxFiles] - maximum files touched (default 4000).
 * @returns {{ hits: Array<{ root: string, path: string, line: number, text: string }>, truncated: boolean, files: number }} results.
 */
export function searchCodebase(roots, { query, regexp = false, limit = 100, maxFiles = 4000 }) {
  const needle = typeof query === 'string' ? query : ''
  if (needle === '') return { hits: [], truncated: false, files: 0 }
  const matcher = regexp ? new RegExp(needle, 'iu') : null
  const lowerNeedle = regexp ? '' : needle.toLowerCase()
  const hits = []
  /** Absolute paths already visited: nested roots overlap, results must not. */
  const seen = new Set()
  let files = 0
  let truncated = false

  const scanFile = (root, relative) => {
    const absolute = join(root, relative)
    if (seen.has(absolute)) return
    seen.add(absolute)
    let text
    try {
      if (statSync(absolute).size > MAX_DOCUMENT_BYTES) return
      text = readFileSync(absolute, 'utf8')
    } catch {
      return
    }
    files += 1
    const lines = text.split(/\r\n|\n/)
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index]
      const matched = matcher === null ? line.toLowerCase().includes(lowerNeedle) : matcher.test(line)
      if (!matched) continue
      hits.push({ root, path: relative, line: index + 1, text: line.slice(0, 400) })
      if (hits.length >= limit) {
        truncated = true
        return
      }
    }
  }

  const walk = (root, relative) => {
    if (truncated || files >= maxFiles) return
    let entries
    try {
      entries = readdirSync(join(root, relative), { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (truncated || files >= maxFiles) return
      const entryPath = relative === '' ? entry.name : `${relative}/${entry.name}`
      if (entry.isDirectory()) {
        if (entry.name === '.git' || entry.name === 'node_modules') continue
        walk(root, entryPath)
        continue
      }
      if (!/\.(bsl|os)$/i.test(entry.name)) continue
      scanFile(root, entryPath)
    }
  }

  for (const root of roots) walk(root, '')
  return { hits, truncated, files }
}
