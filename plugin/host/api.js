/**
 * HTTP JSON API for the 1C Explorer browser half.
 *
 * The client bundle is a plain browser module: it cannot touch the filesystem, so
 * every read goes through this prefix route registered on `ctx.webServer`.
 * Responses are always JSON; failures carry a stable `code` so the UI can show a
 * message instead of a broken panel.
 *
 * Routes (all under `/dsh-1c-explorer/api`):
 *   GET    /health              liveness + effective config
 *   GET    /roots               codebase roots for a session
 *   GET    /tree                one directory listing
 *   GET    /file                one module with rewrite metadata
 *   GET    /stat                size + mtime, for cheap change polling
 *   GET    /outline             methods and regions of one module
 *   GET    /search              codebase-wide literal/regexp search
 *   GET    /objects             codebase-wide 1C object search by name/synonym
 *   GET    /config              plugin configuration
 *   POST   /config              patch plugin configuration
 *   POST   /focus               remember the editor target for a session
 *   DELETE /focus               drop the editor target
 *
 * @module dsh-1c-explorer/host/api
 */

import { createHash } from 'node:crypto'
import { statSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { normalizeConfig, saveConfig } from './config.js'
import {
  findMethods,
  numberedSlice,
  readDocument,
  resolveFile,
  rootsFor,
  searchCodebase,
  searchObjects,
} from './codebase.js'
import { PathPolicyError, resolveUnderRoot, selectRoot } from './paths.js'
import { fingerprint } from '../shared/bsl-context.js'

/** Files above this size are listed but not served as text. */
export const MAX_TEXT_BYTES = 2 * 1024 * 1024
/** Directories that are noise inside a 1C dump and stay hidden by default. */
const HIDDEN_DIRS = new Set(['.git', '.svn', 'node_modules', '.idea', '.vscode'])
/** Extensions the tree treats as source (everything else is listed, not opened as code). */
const SOURCE_EXT = /\.(bsl|os)$/i

/** Write one JSON response. */
function sendJson(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

/** Short content hash used as the fragment version in the context protocol. */
export function contentHash(text) {
  return createHash('sha1').update(text, 'utf8').digest('hex').slice(0, 12)
}

/**
 * Split a raw source buffer into text plus the metadata a rewrite must preserve.
 * @param {Buffer} bytes - file contents.
 */
export function decodeSource(bytes) {
  const bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
  const body = bom ? bytes.subarray(3) : bytes
  const text = body.toString('utf8')
  const crlf = (text.match(/\r\n/g) ?? []).length
  const lf = (text.match(/[^\r]\n/g) ?? []).length
  return {
    text,
    bom,
    eol: crlf >= lf ? '\r\n' : '\n',
    lines: text === '' ? 1 : text.split(/\r\n|\n/).length,
  }
}

/**
 * One directory listing under a root.
 * @param {string} root - configured codebase root.
 * @param {string} [rel] - directory path relative to the root.
 */
export async function listTree(root, rel) {
  const absolute = resolveUnderRoot(root, rel)
  const info = await stat(absolute)
  if (!info.isDirectory()) throw new PathPolicyError('NOT_A_DIRECTORY', 'ожидался каталог')
  const dirents = await readdir(absolute, { withFileTypes: true })
  const entries = []
  const parent = (rel ?? '').replace(/^\/+|\/+$/g, '')
  for (const dirent of dirents) {
    if (dirent.name.startsWith('.') && HIDDEN_DIRS.has(dirent.name)) continue
    const entryPath = `${absolute}/${dirent.name}`
    const isDir = dirent.isDirectory()
    if (!isDir && !dirent.isFile()) continue
    let size = 0
    if (!isDir) {
      try {
        size = (await stat(entryPath)).size
      } catch {
        continue
      }
    }
    entries.push({
      name: dirent.name,
      kind: isDir ? 'dir' : 'file',
      path: parent === '' ? dirent.name : `${parent}/${dirent.name}`,
      ...(isDir ? {} : { size, source: SOURCE_EXT.test(dirent.name) }),
    })
  }
  entries.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1
    return a.name.localeCompare(b.name, 'ru')
  })
  return { root, path: rel ?? '', entries }
}

/**
 * One source file as text plus rewrite metadata.
 * @param {string} root - configured codebase root.
 * @param {string} rel - file path relative to the root.
 */
export async function readSource(root, rel) {
  const absolute = resolveUnderRoot(root, rel)
  const info = await stat(absolute)
  if (!info.isFile()) throw new PathPolicyError('NOT_A_FILE', 'ожидался файл')
  if (info.size > MAX_TEXT_BYTES) {
    throw new PathPolicyError('FILE_TOO_LARGE', `файл больше ${MAX_TEXT_BYTES} байт — открывайте диапазоном`)
  }
  const decoded = decodeSource(await readFile(absolute))
  return {
    root,
    path: rel,
    ...decoded,
    size: info.size,
    mtime: info.mtimeMs,
    hash: contentHash(decoded.text),
    source: SOURCE_EXT.test(rel),
  }
}

/** Read and parse a JSON request body (bounded). */
async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 512 * 1024) throw new PathPolicyError('BODY_TOO_LARGE', 'тело запроса слишком большое')
    chunks.push(chunk)
  }
  if (chunks.length === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new PathPolicyError('BODY_INVALID', 'тело запроса не является JSON')
  }
}

/**
 * Build the prefix-route handler.
 * @param {object} deps - plugin state.
 * @param {string[]} [deps.roots] - static roots (tests and simple deployments).
 * @param {() => { roots: string[], enforcement: string }} [deps.getConfig] - live config reader.
 * @param {(sessionId: string | null) => string[]} [deps.getRoots] - session-aware root resolver.
 * @param {(config: object) => object} [deps.updateConfig] - persist a config patch.
 * @param {{ set: Function, get: Function, clear: Function }} [deps.focus] - editor-target registry.
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void>} the handler.
 */
export function createHandler(deps) {
  const staticRoots = deps.roots ?? null

  /** Roots for one request: static in tests, session-aware in the plugin. */
  const rootsOf = (sessionId) => {
    if (deps.getRoots !== undefined) return deps.getRoots(sessionId)
    if (staticRoots !== null) return staticRoots
    return []
  }

  /**
   * Roots to search for ONE path. A `root` query parameter pins the lookup to that
   * root: with several published roots the same relative path can exist in more
   * than one, and the browser must be able to say which one it means.
   */
  const scopedRoots = (sessionId, rootParam) => {
    const roots = rootsOf(sessionId)
    if (rootParam === null || rootParam === '') return roots
    return [selectRoot(roots, rootParam)]
  }

  return async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const route = url.pathname.replace(/^\/dsh-1c-explorer\/api/, '') || '/'
    const sessionId = url.searchParams.get('sessionId')
    const allowed = route === '/config' ? ['GET', 'POST'] : route === '/focus' ? ['POST', 'DELETE'] : ['GET']
    if (!allowed.includes(req.method ?? 'GET')) {
      sendJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', route, method: req.method ?? null })
      return
    }
    try {
      if (req.method === 'GET' && route === '/health') {
        sendJson(res, 200, {
          ok: true,
          service: 'dsh-1c-explorer',
          roots: rootsOf(sessionId),
          config: deps.getConfig?.() ?? null,
        })
        return
      }
      if (req.method === 'GET' && route === '/roots') {
        const roots = rootsOf(sessionId)
        const described = []
        for (let index = 0; index < roots.length; index += 1) {
          const path = roots[index]
          let available = true
          try {
            available = (await stat(path)).isDirectory()
          } catch {
            available = false
          }
          described.push({ index, path, available })
        }
        sendJson(res, 200, { ok: true, roots: described })
        return
      }
      if (req.method === 'GET' && route === '/tree') {
        const root = selectRoot(rootsOf(sessionId), url.searchParams.get('root'))
        sendJson(res, 200, { ok: true, ...(await listTree(root, url.searchParams.get('path') ?? '')) })
        return
      }
      if (req.method === 'GET' && route === '/file') {
        const path = url.searchParams.get('path')
        if (path === null) throw new PathPolicyError('PATH_REQUIRED', 'не указан путь файла')
        const roots = rootsOf(sessionId)
        if (deps.getRoots !== undefined) {
          const file = resolveFile(scopedRoots(sessionId, url.searchParams.get('root')), path)
          const doc = readDocument(file)
          const info = statSync(file.absolute)
          sendJson(res, 200, {
            ok: true,
            root: doc.root,
            path: doc.path,
            text: doc.text,
            bom: doc.bom,
            eol: doc.eol,
            lines: doc.lines,
            size: info.size,
            mtime: info.mtimeMs,
            hash: contentHash(doc.text),
            source: SOURCE_EXT.test(doc.path),
            outline: doc.outline,
          })
          return
        }
        const root = selectRoot(roots, url.searchParams.get('root'))
        sendJson(res, 200, { ok: true, ...(await readSource(root, path)) })
        return
      }
      if (req.method === 'GET' && route === '/stat') {
        const path = url.searchParams.get('path')
        if (path === null) throw new PathPolicyError('PATH_REQUIRED', 'не указан путь файла')
        const file = resolveFile(scopedRoots(sessionId, url.searchParams.get('root')), path)
        const info = statSync(file.absolute)
        sendJson(res, 200, { ok: true, path: file.path, root: file.root, size: info.size, mtime: info.mtimeMs })
        return
      }
      if (req.method === 'GET' && route === '/outline') {
        const path = url.searchParams.get('path')
        if (path === null) throw new PathPolicyError('PATH_REQUIRED', 'не указан путь файла')
        const doc = readDocument(resolveFile(scopedRoots(sessionId, url.searchParams.get('root')), path))
        sendJson(res, 200, { ok: true, path: doc.path, root: doc.root, lines: doc.lines, outline: doc.outline })
        return
      }
      if (req.method === 'GET' && route === '/search') {
        const query = url.searchParams.get('q') ?? ''
        const regexp = url.searchParams.get('regexp') === '1'
        const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit') ?? 100)))
        const result = searchCodebase(rootsOf(sessionId), { query, regexp, limit })
        sendJson(res, 200, { ok: true, ...result })
        return
      }
      if (req.method === 'GET' && route === '/objects') {
        const query = url.searchParams.get('q') ?? ''
        const limit = Math.min(300, Math.max(1, Number(url.searchParams.get('limit') ?? 100)))
        const result = searchObjects(rootsOf(sessionId), { query, limit })
        sendJson(res, 200, { ok: true, ...result })
        return
      }
      if (route === '/config' && req.method === 'GET') {
        sendJson(res, 200, { ok: true, config: deps.getConfig?.() ?? null })
        return
      }
      if (route === '/config' && req.method === 'POST') {
        if (deps.updateConfig === undefined) {
          sendJson(res, 400, { ok: false, code: 'CONFIG_READONLY', error: 'конфигурация недоступна для записи' })
          return
        }
        const patch = await readBody(req)
        const next = deps.updateConfig(patch)
        sendJson(res, 200, { ok: true, config: next })
        return
      }
      if (route === '/focus' && req.method === 'POST') {
        const body = await readBody(req)
        if (deps.focus === undefined) {
          sendJson(res, 400, { ok: false, code: 'FOCUS_UNAVAILABLE', error: 'реестр цели недоступен' })
          return
        }
        const stored = deps.focus.set(body.sessionId ?? sessionId, body.target)
        sendJson(res, 200, { ok: true, focus: stored })
        return
      }
      if (route === '/focus' && req.method === 'DELETE') {
        deps.focus?.clear(sessionId)
        sendJson(res, 200, { ok: true })
        return
      }
      sendJson(res, 404, { ok: false, code: 'NOT_FOUND', route })
    } catch (error) {
      if (error instanceof PathPolicyError) {
        sendJson(res, 400, { ok: false, code: error.code, error: error.message })
        return
      }
      sendJson(res, 500, { ok: false, code: 'INTERNAL', error: error instanceof Error ? error.message : String(error) })
    }
  }
}

export { fingerprint, findMethods, numberedSlice, normalizeConfig, saveConfig }
