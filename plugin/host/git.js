/**
 * Git review data for the explorer: which files changed and what they looked
 * like at `HEAD`.
 *
 * The whole module is read-only. Git is an optional capability here — a 1C dump
 * is often a plain directory rather than a repository, so every entry point
 * answers "not available" instead of throwing, and the UI simply hides the
 * review surface.
 *
 * Paths: git reports repository-relative paths; the API and the browser speak
 * root-relative paths. Both directions go through {@link repoRelative} /
 * {@link rootRelative}, so a codebase root that is a SUBDIRECTORY of the
 * repository works as well as a repository root.
 *
 * @module dsh-1c-explorer/host/git
 */

import { execFile } from 'node:child_process'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { relative } from 'node:path'

import { PathPolicyError, normalizeRoot, resolveUnderRoot } from './paths.js'

/** Git commands are bounded: a huge repository must not hang the UI. */
const GIT_TIMEOUT_MS = 15000
/** stdout/stderr ceiling for one git call. */
const GIT_MAX_BUFFER = 32 * 1024 * 1024
/** Files above this size are not diffed in the browser. */
export const MAX_GIT_TEXT_BYTES = 2 * 1024 * 1024
/** Changed files one `/git/status` answer lists. */
const MAX_STATUS_FILES = 400
/** How long a "not a repository" verdict is trusted, in milliseconds. */
const NEGATIVE_CACHE_MS = 10000

/** root path → { repoRoot: string | null, at: number } */
const repoCache = new Map()

/**
 * The text of a child-process result, whichever shape the runtime hands over.
 *
 * Node's `execFile` calls back with a string, and its promisified form resolves
 * `{ stdout }`. A host that replaces `child_process` may resolve the raw string
 * instead — in the DSH host `promisify(execFile)` resolved the string itself, so
 * destructuring `{ stdout }` produced `undefined` and `stdout.trim()` threw
 * `Cannot read properties of undefined`: every repository answered 500 on
 * `/git/status` while a non-repository looked fine.
 * @param {unknown} value - callback result, promisified result or error field.
 * @returns {string | null} the text, or null when there is none.
 */
export function outputText(value) {
  if (typeof value === 'string') return value
  if (Buffer.isBuffer(value)) return value.toString('utf8')
  if (value !== null && typeof value === 'object' && typeof value.stdout === 'string') return value.stdout
  return null
}

/**
 * Run one git command; resolves null when git is missing or the command fails.
 *
 * Deliberately callback-based: `util.promisify(execFile)` is not portable across
 * hosts that wrap `child_process` (see {@link outputText}), and a crash here used
 * to turn "repository has changes" into a 500 instead of an empty list.
 * @param {string} cwd - working directory.
 * @param {string[]} args - arguments (no shell).
 * @returns {Promise<string | null>} stdout, or null on any failure.
 */
function git(cwd, args) {
  return new Promise((resolve) => {
    try {
      execFile(
        'git',
        ['-C', cwd, ...args],
        { timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER, encoding: 'utf8', windowsHide: true },
        (error, stdout) => {
          // No error: even an empty string is a legitimate answer (`git show` of an
          // empty file). With an error an empty stdout means "nothing to show" — a
          // missing path in HEAD must not look like an existing empty file.
          if (error === null || error === undefined) {
            resolve(outputText(stdout))
            return
          }
          const fromError = outputText(error.stdout)
          resolve(fromError !== null && fromError !== '' ? fromError : null)
        },
      )
    } catch {
      resolve(null)
    }
  })
}

/**
 * Repository root of a codebase root, or null when the root is not inside one.
 * @param {string} root - codebase root (absolute).
 * @returns {Promise<string | null>} repository top level.
 */
export async function repoRootOf(root) {
  const base = normalizeRoot(root)
  const cached = repoCache.get(base)
  const now = Date.now()
  if (cached !== undefined && (cached.repoRoot !== null || now - cached.at < NEGATIVE_CACHE_MS)) {
    return cached.repoRoot
  }
  const stdout = await git(base, ['rev-parse', '--show-toplevel'])
  const repoRoot = typeof stdout === 'string' ? stdout.trim() : ''
  const resolved = repoRoot === '' ? null : normalizeRoot(canonicalPath(repoRoot))
  repoCache.set(base, { repoRoot: resolved, at: now })
  return resolved
}

/** Drop cached repository verdicts (tests and an explicit UI refresh). */
export function clearGitCache() {
  repoCache.clear()
}

/**
 * Canonical form of one path.
 *
 * Git prints the repository's canonical spelling (`C:/Users/local_x/Temp/...`),
 * while a workspace root may be an 8.3 short path (`C:\Users\LOCAL_~1\Temp\...`)
 * or differ in case. Comparing them literally mapped the root to `../../..`, so
 * every changed file looked like it lived outside the codebase root and
 * `gitFileDiff` asked for the wrong `HEAD` path. `realpath.native` removes the
 * difference; a path that cannot be resolved is returned as is.
 * @param {string} path - absolute path.
 * @returns {string} canonical path.
 */
function canonicalPath(path) {
  try {
    return realpathSync.native(path)
  } catch {
    return path
  }
}

/**
 * POSIX path of `target` relative to `base`; `''` when they are the same.
 * @param {string} base - absolute base.
 * @param {string} target - absolute target.
 */
function relativePosix(base, target) {
  const rel = relative(canonicalPath(base), canonicalPath(target))
  return rel.split('\\').join('/')
}

/** Whether a repository path starts with one repository-relative prefix. */
function startsWithPath(path, prefix) {
  if (process.platform === 'win32') return path.toLowerCase().startsWith(prefix.toLowerCase())
  return path.startsWith(prefix)
}

/**
 * Repository-relative path of one root-relative file path.
 * @param {string} repoRoot - repository top level.
 * @param {string} root - codebase root.
 * @param {string} relPath - path relative to the codebase root.
 * @returns {string} path relative to the repository root.
 */
export function repoRelative(repoRoot, root, relPath) {
  const prefix = relativePosix(normalizeRoot(repoRoot), normalizeRoot(root))
  const clean = relPath.replace(/^\/+/, '')
  return prefix === '' ? clean : `${prefix}/${clean}`
}

/**
 * Root-relative path of one repository-relative file path, or null when the file
 * lives outside this root.
 * @param {string} repoRoot - repository top level.
 * @param {string} root - codebase root.
 * @param {string} repoPath - path relative to the repository root.
 * @returns {string | null} path relative to the codebase root.
 */
function rootRelative(repoRoot, root, repoPath) {
  const prefix = relativePosix(normalizeRoot(repoRoot), normalizeRoot(root))
  if (prefix === '') return repoPath
  if (!startsWithPath(repoPath, `${prefix}/`)) return null
  return repoPath.slice(prefix.length + 1)
}

/**
 * Classify one porcelain status pair.
 * @param {string} index - staged status letter.
 * @param {string} worktree - worktree status letter.
 * @returns {'untracked' | 'conflicted' | 'added' | 'deleted' | 'renamed' | 'copied' | 'modified'} kind.
 */
function kindOf(index, worktree) {
  if (index === '?' || worktree === '?') return 'untracked'
  if (index === 'U' || worktree === 'U' || (index === 'A' && worktree === 'A') || (index === 'D' && worktree === 'D')) {
    return 'conflicted'
  }
  if (index === 'R' || worktree === 'R') return 'renamed'
  if (index === 'C' || worktree === 'C') return 'copied'
  if (index === 'A' || worktree === 'A') return 'added'
  if (index === 'D' || worktree === 'D') return 'deleted'
  return 'modified'
}

/**
 * Parse `git status --porcelain=v1 -z` output.
 * @param {string} stdout - NUL-separated status records.
 * @returns {Array<{ path: string, origPath: string | null, index: string, worktree: string, kind: string, staged: boolean, unstaged: boolean }>} entries (repository-relative).
 */
export function parsePorcelain(stdout) {
  const entries = []
  const parts = stdout.split('\0')
  let index = 0
  while (index < parts.length) {
    const record = parts[index]
    index += 1
    if (record.length < 4) continue
    const x = record[0]
    const y = record[1]
    const path = record.slice(3)
    let origPath = null
    // A rename/copy carries the original path in the next NUL-separated record.
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      if (index < parts.length) {
        origPath = parts[index]
        index += 1
      }
    }
    entries.push({
      path,
      origPath,
      index: x,
      worktree: y,
      kind: kindOf(x, y),
      staged: x !== ' ' && x !== '?',
      unstaged: y !== ' ' || x === '?',
    })
  }
  return entries
}

/**
 * Changed files of one codebase root.
 *
 * @param {string} root - codebase root (absolute).
 * @param {object} [options] - listing options.
 * @param {number} [options.limit] - maximum files returned (default 400).
 * @returns {Promise<{ available: boolean, root: string, repoRoot: string | null, files: Array<object>, truncated: boolean, reason: string | null }>} status.
 */
export async function gitChanges(root, { limit = MAX_STATUS_FILES } = {}) {
  const base = normalizeRoot(root)
  const repoRoot = await repoRootOf(base)
  if (repoRoot === null) {
    return {
      available: false,
      root: base,
      repoRoot: null,
      files: [],
      truncated: false,
      reason: 'этот корень не входит в git-репозиторий',
    }
  }
  // `-- .` keeps git from walking the whole repository; the paths it prints stay
  // repository-relative, so they are translated back to root-relative below.
  const stdout = await git(base, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.'])
  if (stdout === null) {
    return { available: false, root: base, repoRoot, files: [], truncated: false, reason: 'git не отвечает' }
  }
  const parsed = parsePorcelain(stdout)
  const files = []
  for (const entry of parsed) {
    const path = rootRelative(repoRoot, base, entry.path)
    if (path === null) continue
    const origPath = entry.origPath === null ? null : rootRelative(repoRoot, base, entry.origPath)
    files.push({ ...entry, path, origPath })
    if (files.length >= limit) break
  }
  files.sort((left, right) => left.path.localeCompare(right.path, 'ru'))
  return {
    available: true,
    root: base,
    repoRoot,
    files,
    truncated: files.length >= limit && parsed.length > files.length,
    reason: null,
  }
}

/**
 * Read one working-tree file as text, or describe why it has no text.
 * @param {string} absolute - absolute file path.
 * @returns {{ exists: boolean, text: string | null, binary: boolean, tooLarge: boolean }} file facts.
 */
function readText(absolute) {
  let info
  try {
    info = statSync(absolute)
  } catch {
    return { exists: false, text: null, binary: false, tooLarge: false }
  }
  if (!info.isFile()) return { exists: false, text: null, binary: false, tooLarge: false }
  if (info.size > MAX_GIT_TEXT_BYTES) return { exists: true, text: null, binary: false, tooLarge: true }
  let bytes
  try {
    bytes = readFileSync(absolute)
  } catch {
    return { exists: false, text: null, binary: false, tooLarge: false }
  }
  const head = bytes.subarray(0, Math.min(bytes.length, 8000))
  if (head.includes(0)) return { exists: true, text: null, binary: true, tooLarge: false }
  const bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
  return { exists: true, text: (bom ? bytes.subarray(3) : bytes).toString('utf8'), binary: false, tooLarge: false }
}

/**
 * Resolve a client path to a repository-relative path inside the root, refusing
 * anything that escapes it.
 * @param {string} root - codebase root.
 * @param {string} relPath - root-relative path.
 * @returns {string} repository-relative path.
 */
function checkedRepoPath(repoRoot, root, relPath) {
  if (typeof relPath !== 'string' || relPath.trim() === '') {
    throw new PathPolicyError('PATH_REQUIRED', 'не указан путь файла')
  }
  resolveUnderRoot(root, relPath)
  return repoRelative(repoRoot, root, relPath.trim())
}

/**
 * Old and new sides of one changed file, for the comparison window and for the
 * quick-diff marks in the editor.
 *
 * `base` is the file at `HEAD`; `basePath` lets a renamed file be compared with
 * its previous name. `current` is the working-tree file (null when deleted).
 *
 * @param {string} root - codebase root (absolute).
 * @param {string} relPath - root-relative path.
 * @param {object} [options] - comparison options.
 * @param {string | null} [options.basePath] - root-relative previous path for renames.
 * @returns {Promise<object>} the comparison; `available: false` when git cannot answer.
 */
export async function gitFileDiff(root, relPath, { basePath = null } = {}) {
  const base = normalizeRoot(root)
  const repoRoot = await repoRootOf(base)
  if (repoRoot === null) {
    return { available: false, reason: 'этот корень не входит в git-репозиторий', path: relPath, root: base }
  }
  const repoPath = checkedRepoPath(repoRoot, base, relPath)
  const headPath = basePath === null || basePath === '' ? repoPath : checkedRepoPath(repoRoot, base, basePath)

  const absolute = resolveUnderRoot(base, relPath)
  const current = readText(absolute)
  const head = await git(repoRoot, ['show', `HEAD:${headPath}`])
  let baseText = null
  let baseExists = false
  let baseBinary = false
  let baseTooLarge = false
  if (head !== null) {
    // `git show` returns the blob; an empty file is a legitimate 0-byte answer,
    // and a failed lookup already returned null above.
    baseExists = true
    if (head.length > MAX_GIT_TEXT_BYTES) baseTooLarge = true
    else if (head.includes('\u0000')) baseBinary = true
    else baseText = head
  }
  const headCommit = await git(repoRoot, ['rev-parse', '--short', 'HEAD'])
  return {
    available: true,
    root: base,
    path: relPath,
    repoRoot,
    head: headCommit === null ? null : headCommit.trim(),
    base: { exists: baseExists, text: baseText, binary: baseBinary, tooLarge: baseTooLarge },
    current: { exists: current.exists, text: current.text, binary: current.binary, tooLarge: current.tooLarge },
  }
}
