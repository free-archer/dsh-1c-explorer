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
import { isAbsolute, join } from 'node:path'

import { findMethod, parseOutline, sliceLines } from '../shared/bsl-outline.js'
import { parseCallee } from '../shared/bsl-navigation.js'
import { PathPolicyError, isInside, normalizeRoot, resolveUnderRoot } from './paths.js'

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
  // `startsWith('/')` misses `C:\dump\src\Module.bsl` and `C:/dump/...`, which is
  // how tools and the CLI spell an absolute path on Windows.
  if (isAbsolute(candidate)) {
    for (const root of roots) {
      const normalized = normalizeRoot(root)
      // Separator style and Windows letter case must not decide which root owns
      // the path: both roots and the candidate can be spelled either way.
      if (isInside(normalized, candidate)) {
        const rel = candidate.slice(normalized.length).replace(/^[/\\]/, '').replace(/\\/g, '/')
        attempts.push({ root: normalized, rel })
      }
    }
    if (attempts.length === 0) {
      throw new PathPolicyError('PATH_OUTSIDE_ROOTS', `файл вне разрешённых корней: ${candidate}`)
    }
  } else {
    // Keep the relative path POSIX-shaped even when the caller used `\`: it is
    // echoed back to the browser and handed to git, both of which speak `/`.
    const rel = candidate.replace(/\\/g, '/')
    for (const root of roots) attempts.push({ root: normalizeRoot(root), rel })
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

/**
 * 1C configuration collections the object search understands, mapped to the
 * Russian type label a user expects to see. Both the EDT layout (`<Collection>/
 * <Name>/<Name>.mdo`) and the Designer XML dump (`<Collection>/<Name>.xml`) use
 * the English collection directory names.
 */
export const OBJECT_COLLECTIONS = {
  Catalogs: 'Справочник',
  Documents: 'Документ',
  DocumentJournals: 'Журнал документов',
  DataProcessors: 'Обработка',
  Reports: 'Отчёт',
  CommonModules: 'Общий модуль',
  CommonForms: 'Общая форма',
  CommonCommands: 'Общая команда',
  CommonTemplates: 'Общий макет',
  CommonPictures: 'Общая картинка',
  CommonAttributes: 'Общий реквизит',
  Enums: 'Перечисление',
  Constants: 'Константа',
  InformationRegisters: 'Регистр сведений',
  AccumulationRegisters: 'Регистр накопления',
  AccountingRegisters: 'Регистр бухгалтерии',
  CalculationRegisters: 'Регистр расчёта',
  ExchangePlans: 'План обмена',
  ChartsOfAccounts: 'План счетов',
  ChartsOfCharacteristicTypes: 'План видов характеристик',
  ChartsOfCalculationTypes: 'План видов расчёта',
  Subsystems: 'Подсистема',
  Roles: 'Роль',
  SessionParameters: 'Параметр сеанса',
  Styles: 'Стиль',
  StyleItems: 'Элемент стиля',
  FunctionalOptions: 'Функциональная опция',
  ScheduledJobs: 'Регламентное задание',
  EventSubscriptions: 'Подписка на событие',
  Tasks: 'Задача',
  BusinessProcesses: 'Бизнес-процесс',
  WebServices: 'Web-сервис',
  HTTPServices: 'HTTP-сервис',
  Sequences: 'Последовательность',
  FilterCriteria: 'Критерий отбора',
  SettingsStorages: 'Хранилище настроек',
}

/** Metadata files are tiny; anything larger is not a 1C object descriptor. */
const OBJECT_META_MAX_BYTES = 512 * 1024
/** Module files returned per object (the editor opens one of them). */
const OBJECT_MODULES_MAX = 12
/** Files walked below one object directory looking for modules. */
const OBJECT_WALK_MAX = 400

/**
 * Read the internal name and the Russian synonym out of one `.mdo`/`.xml`
 * object descriptor. Both the EDT (`<name>`, `<synonym><key>ru</key><value>…`)
 * and the Designer (`<Name>`, `<Synonym><v8:content>…`) spellings are accepted.
 * @param {string} file - absolute descriptor path.
 * @returns {{ name: string | null, synonym: string | null }} what the file says.
 */
function objectMetadata(file) {
  let text
  try {
    if (statSync(file).size > OBJECT_META_MAX_BYTES) return { name: null, synonym: null }
    text = readFileSync(file, 'utf8')
  } catch {
    return { name: null, synonym: null }
  }
  const name = /<name>([^<]{1,200})<\/name>/i.exec(text)?.[1]?.trim() ?? null
  const block = /<synonym>([\s\S]{0,400}?)<\/synonym>/i.exec(text)?.[1] ?? ''
  const synonym = block === ''
    ? null
    : /<(?:value|v8:content)>([^<]{1,200})<\/(?:value|v8:content)>/i.exec(block)?.[1]?.trim() ?? null
  return { name, synonym }
}

/**
 * Source files below one object directory, bounded by the walk budget.
 * @param {string} root - codebase root the paths are relative to.
 * @param {string} relative - object directory relative to the root.
 * @returns {string[]} relative module paths, in discovery order.
 */
function moduleFilesUnder(root, relative) {
  const found = []
  let budget = OBJECT_WALK_MAX
  const walk = (dirRelative) => {
    if (found.length >= OBJECT_MODULES_MAX || budget <= 0) return
    budget -= 1
    let entries
    try {
      // The object directory came from a listing, but the root still has to own
      // every path we touch: `resolveUnderRoot` is the access boundary, not an
      // afterthought for the routes.
      entries = readdirSync(resolveUnderRoot(root, dirRelative), { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (found.length >= OBJECT_MODULES_MAX) return
      if (entry.name.startsWith('.')) continue
      const childRelative = `${dirRelative}/${entry.name}`
      if (entry.isDirectory()) {
        walk(childRelative)
        continue
      }
      if (entry.isFile() && /\.(bsl|os)$/i.test(entry.name)) found.push(childRelative)
    }
  }
  walk(relative)
  return found
}

/**
 * Order module files by a preferred name list: an index in `order` wins, files
 * not listed keep their relative order at the end.
 * @param {string[]} files - relative module paths.
 * @param {string[]} order - lower-case file names, most wanted first.
 * @returns {string[]} a new, ordered array.
 */
function rankModuleFiles(files, order) {
  const rank = (path) => {
    const base = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
    const index = order.indexOf(base)
    return index < 0 ? order.length : index
  }
  return [...files].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b, 'ru'))
}

/**
 * Module files below one object directory, ordered by how likely the user wants
 * them: the object module first, then the manager module, then everything else.
 * @param {string} root - codebase root the paths are relative to.
 * @param {string} relative - object directory relative to the root.
 * @returns {string[]} relative module paths.
 */
function objectModules(root, relative) {
  return rankModuleFiles(moduleFilesUnder(root, relative), ['objectmodule.bsl', 'managermodule.bsl', 'module.bsl'])
}

/**
 * One collection directory entry matching a 1C name, case-insensitively: 1C
 * identifiers have no case, while the directory on disk may use any.
 * @param {string} root - codebase root.
 * @param {string} collection - dump directory of the collection (`Catalogs`, …).
 * @param {string} name - object name as written in code.
 * @returns {string | null} object directory relative to the root, or null.
 */
function findObjectDirectory(root, collection, name) {
  let entries
  try {
    entries = readdirSync(resolveUnderRoot(root, collection), { withFileTypes: true })
  } catch {
    return null
  }
  const wanted = name.toLowerCase()
  const match = entries.find((entry) => entry.isDirectory() && entry.name.toLowerCase() === wanted)
  return match === undefined ? null : `${collection}/${match.name}`
}

/** Module files to try for a call through a collection: the manager module owns it. */
const MANAGER_MODULE_ORDER = ['managermodule.bsl', 'objectmodule.bsl', 'module.bsl']
/** A common module file is called `Module.bsl` in both EDT and Designer dumps. */
const COMMON_MODULE_ORDER = ['module.bsl']

/**
 * Where a dotted 1C chain is declared.
 *
 * `ОбщийМодуль.Метод` resolves to the common module file, and
 * `Справочники.Объект.Метод` to the object's manager module (object module as a
 * fallback) — the two places a configuration dump actually keeps such a method.
 * A bare name is answered by the client from the live editor text, so it is not a
 * codebase lookup at all.
 *
 * The search is a directory listing plus one bounded module read per candidate:
 * no index, in keeping with D8, and a click never rescans the code base.
 *
 * @param {readonly string[]} roots - allowed roots, in priority order.
 * @param {string} chain - dotted chain as written in the code.
 * @returns {{ found: true, kind: 'common' | 'object', module: string, root: string, path: string,
 *   line: number, startLine: number, endLine: number, method: string }
 *   | { found: false, reason: 'not-a-call' | 'local' | 'module-not-found' | 'method-not-found',
 *       module?: string, root?: string, path?: string }} the definition, or why there is none.
 */
export function findDefinition(roots, chain) {
  const callee = parseCallee(chain)
  if (callee === null) return { found: false, reason: 'not-a-call' }
  if (callee.kind === 'local') return { found: false, reason: 'local' }
  const target = callee.kind === 'module'
    ? {
      kind: 'common',
      directory: 'CommonModules',
      object: callee.module,
      label: callee.module,
      order: COMMON_MODULE_ORDER,
    }
    : {
      kind: 'object',
      directory: callee.collection,
      object: callee.object,
      label: `${callee.collectionName}.${callee.object}`,
      order: MANAGER_MODULE_ORDER,
    }
  /** The module exists but the method it was asked for does not. */
  let missing = null
  for (const root of roots) {
    const objectDir = findObjectDirectory(root, target.directory, target.object)
    if (objectDir === null) continue
    const modules = rankModuleFiles(moduleFilesUnder(root, objectDir), target.order)
    if (modules.length === 0) continue
    for (const relative of modules) {
      let document
      try {
        document = readDocument(resolveFile([root], relative))
      } catch {
        continue
      }
      const method = findMethod(document.outline, callee.name)
      if (method === undefined) continue
      return {
        found: true,
        kind: target.kind,
        module: target.label,
        root,
        path: document.path,
        line: method.signatureLine,
        startLine: method.startLine,
        endLine: method.endLine,
        method: method.name,
      }
    }
    // Remember a module that exists but lacks the method: the client can say
    // "нет метода" instead of the far more worrying "нет модуля".
    missing ??= { root, path: modules[0] }
  }
  if (missing !== null) {
    return { found: false, reason: 'method-not-found', module: target.label, root: missing.root, path: missing.path }
  }
  return { found: false, reason: 'module-not-found', module: target.label }
}

/**
 * Search 1C configuration objects by their names — internal (`<Collection>/<Name>`)
 * and the Russian synonym from the descriptor, so a user can type either
 * `Номенклатура` or `Справочник.Номенклатура` and get the object, not a line hit.
 *
 * The corpus walk is bounded twice: `maxObjects` descriptors inspected and
 * `limit` matches returned. Directories are enumerated in collection order, so
 * the same query always produces the same list.
 *
 * @param {readonly string[]} roots - allowed roots.
 * @param {object} request - search request.
 * @param {string} request.query - needle, matched against names, synonyms and `Тип.Имя`.
 * @param {number} [request.limit] - maximum objects returned (default 100).
 * @param {number} [request.maxObjects] - maximum descriptors inspected (default 4000).
 * @returns {{
 *   objects: Array<{ root: string, collection: string, type: string, name: string, synonym: string | null, path: string, kind: string, modules: string[] }>,
 *   truncated: boolean,
 *   scanned: number,
 * }} results.
 */
export function searchObjects(roots, { query, limit = 100, maxObjects = 4000 } = {}) {
  const needle = typeof query === 'string' ? query.trim().toLowerCase() : ''
  if (needle === '') return { objects: [], truncated: false, scanned: 0 }
  const objects = []
  const seen = new Set()
  let scanned = 0
  let truncated = false

  /** One collection directory of one root. */
  const visitCollection = (root, collection) => {
    let entries
    try {
      entries = readdirSync(join(root, collection), { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (truncated) return
      if (entry.name.startsWith('.') || entry.name === 'Ext') continue
      let name = entry.name
      let metaFile = null
      let objectDir = null
      if (entry.isDirectory()) {
        objectDir = `${collection}/${entry.name}`
        let inner = []
        try {
          inner = readdirSync(join(root, objectDir))
        } catch {
          inner = []
        }
        const descriptor = inner.find((file) => file.toLowerCase() === `${entry.name.toLowerCase()}.mdo`)
          ?? inner.find((file) => /\.mdo$/i.test(file))
        if (descriptor !== undefined) metaFile = `${objectDir}/${descriptor}`
      } else if (entry.isFile() && /\.(mdo|xml)$/i.test(entry.name)) {
        name = entry.name.replace(/\.(mdo|xml)$/i, '')
        metaFile = `${collection}/${entry.name}`
        try {
          if (statSync(join(root, collection, name)).isDirectory()) objectDir = `${collection}/${name}`
        } catch {
          objectDir = null
        }
      } else {
        continue
      }
      scanned += 1
      if (scanned > maxObjects) {
        truncated = true
        return
      }
      const meta = metaFile === null ? { name: null, synonym: null } : objectMetadata(join(root, metaFile))
      const shownName = meta.name ?? name
      const synonym = meta.synonym
      const type = OBJECT_COLLECTIONS[collection]
      const keys = [name, shownName, synonym ?? '', type].map((value) => value.toLowerCase())
      const qualified = `${type}.${shownName}`.toLowerCase()
      if (!keys.some((value) => value.includes(needle)) && !qualified.includes(needle)) continue
      const key = `${root}::${collection}::${name}`
      if (seen.has(key)) continue
      seen.add(key)
      objects.push({
        root,
        collection,
        type,
        name: shownName,
        synonym,
        path: objectDir ?? `${collection}/${name}`,
        kind: entry.isDirectory() ? 'dir' : 'file',
        modules: objectDir === null ? [] : objectModules(root, objectDir),
      })
      if (objects.length >= limit) {
        truncated = true
        return
      }
    }
  }

  for (const root of roots) {
    for (const collection of Object.keys(OBJECT_COLLECTIONS)) {
      if (truncated) break
      visitCollection(root, collection)
    }
  }
  return { objects, truncated, scanned }
}
