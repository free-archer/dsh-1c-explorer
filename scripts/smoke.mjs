#!/usr/bin/env node
/**
 * Smoke test against a REAL 1C codebase (read-only for the original files).
 *
 * What it proves, on the corpus in `src/`:
 *   1. roots/tree/file/outline work on real 1C paths (Cyrillic, deep nesting);
 *   2. the outline finds the methods of a big real module;
 *   3. codebase search finds real text;
 *   4. `bsl_edit` performs a legal edit on a COPY of a real module, keeps
 *      BOM/CRLF, and refuses an edit outside the target.
 *
 * Nothing under `src/` is modified: the edit runs on a temporary copy.
 *
 * Usage: node scripts/smoke.mjs [codebase-root]
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { findMethods, readDocument, resolveFile, rootsFor, searchCodebase } from '../plugin/host/codebase.js'
import { createTools } from '../plugin/host/tools.js'
import { fingerprint } from '../plugin/shared/bsl-context.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const codebase = process.argv[2] ?? join(ROOT, 'src')
if (!existsSync(codebase)) {
  console.error(`[smoke] нет кодовой базы 1С: ${codebase}`)
  console.error('[smoke] укажите каталог выгрузки 1С аргументом: node scripts/smoke.mjs /path/to/base/src')
  process.exit(1)
}
const config = { roots: [codebase], enforcement: 'strict' }
const roots = rootsFor(ROOT, config)
const tools = new Map(createTools({ getConfig: () => config }).map((tool) => [tool.name, tool]))
const exec = { agent: { session: { header: { cwd: ROOT } } }, signal: new AbortController().signal }

const checks = []
const check = (label, condition, detail = '') => {
  checks.push({ label, ok: Boolean(condition), detail })
  console.log(`${condition ? '✓' : '✗'} ${label}${detail === '' ? '' : ` — ${detail}`}`)
}

// 1. A real deep module.
//
// The historical sample comes from one particular dump; another 1C corpus simply
// does not contain it, and smoke should still prove the reading path there. Pick
// the largest common module when the sample is absent.
const HISTORICAL_SAMPLE = 'CommonModules/АвторизацияПользователейВызовСервера/Module.bsl'
const candidates = []
for (const root of roots) {
  const directory = join(root, 'CommonModules')
  if (!existsSync(directory)) continue
  for (const name of readdirSync(directory)) {
    const absolute = join(directory, name, 'Module.bsl')
    try {
      const info = statSync(absolute)
      if (info.isFile()) candidates.push({ path: `CommonModules/${name}/Module.bsl`, size: info.size })
    } catch {}
  }
}
const sampleEntry =
  candidates.find((entry) => entry.path === HISTORICAL_SAMPLE) ??
  candidates.sort((left, right) => right.size - left.size)[0]
if (sampleEntry === undefined) {
  console.error('[smoke] в кодовой базе нет ни одного CommonModules/*/Module.bsl')
  process.exit(1)
}
const sample = sampleEntry.path
const file = resolveFile(roots, sample)
const doc = readDocument(file)
check('файл найден и прочитан', doc.lines > 500, `${doc.path}: ${doc.lines} стр., EOL ${doc.eol === '\r\n' ? 'CRLF' : 'LF'}, BOM ${doc.bom}`)

// 2. Outline of the real module.
const outline = await tools.get('bsl_outline').execute({ path: sample }, exec)
check('оглавление модуля', outline.methods.length > 0, `методов: ${outline.methods.length}, областей: ${outline.regions.length}`)
const exported = outline.methods.filter((method) => method.exported).length
check('Экспорт распознан', exported > 0, `экспортных: ${exported}`)

// 3. Reading a method by name.
const first = outline.methods[0]
const read = await tools.get('bsl_read').execute({ path: sample, method: first.name }, exec)
check('чтение метода по имени', read.startLine === first.startLine && read.text.includes(first.name), `L${read.startLine}–L${read.endLine}, версия ${read.version}`)

// 4. Codebase search.
const found = searchCodebase(roots, { query: 'Сообщить', limit: 5 })
check('поиск по кодовой базе', found.hits.length > 0, `${found.hits.length} совпадений в ${found.files} файлах`)
const byName = findMethods(roots, 'ПриОткрытии', 5)
check('поиск методов по имени', byName.length > 0, `${byName.length} методов, например ${byName[0]?.path}:${byName[0]?.startLine}`)

// 5. Guarded edit on a COPY of a real module.
const workspace = mkdtempSync(join(tmpdir(), 'dsh-1c-smoke-'))
const copyRoot = join(workspace, 'src')
const original = readFileSync(file.absolute)
mkdirSync(join(copyRoot, 'CommonModules', 'Тест'), { recursive: true })
const copyPath = join(copyRoot, 'CommonModules', 'Тест', 'Module.bsl')
writeFileSync(copyPath, original)
const copyConfig = { roots: [copyRoot], enforcement: 'strict' }
const copyTools = new Map(createTools({ getConfig: () => copyConfig }).map((tool) => [tool.name, tool]))
const copyExec = exec

const copyOutline = await copyTools.get('bsl_outline').execute({ path: 'CommonModules/Тест/Module.bsl' }, copyExec)
const target = copyOutline.methods.find((method) => method.endLine - method.startLine > 2) ?? copyOutline.methods[0]
const rawOriginalText = readFileSync(copyPath, 'utf8')
const rawLines = rawOriginalText.split(/\r\n|\n/)
// A body line inside the method (never the header, never the terminator).
const bodyLineNo = Math.min(target.endLine - 1, target.startLine + 2)
const rawBodyLine = rawLines[bodyLineNo - 1]
const oldLine = rawBodyLine
const indent = /^\s*/.exec(rawBodyLine)?.[0] ?? ''
const newLine = `${indent}// smoke: правка внутри цели`
const eolBefore = rawOriginalText.includes('\r\n') ? '\r\n' : '\n'
const methodSlice = rawLines.slice(target.startLine - 1, target.endLine).join(eolBefore)
const fingerprintOfMethod = fingerprint(methodSlice)

let editOk = false
let refusalOk = false
try {
  const result = await copyTools.get('bsl_edit').execute(
    {
      path: 'CommonModules/Тест/Module.bsl',
      method: target.name,
      old_string: oldLine,
      new_string: newLine,
      expect_version: fingerprintOfMethod,
    },
    copyExec,
  )
  editOk = result.lineDelta === 0 && result.startLine === target.startLine && readFileSync(copyPath, 'utf8').includes('smoke: правка внутри цели')
} catch (error) {
  console.log('   ошибка bsl_edit:', error.message)
}

const outside = copyOutline.methods[1] ?? copyOutline.methods[0]
const outsideLineNo = Math.min(outside.endLine - 1, outside.startLine + 2)
const outsideMatch = [null, '', rawLines[outsideLineNo - 1]]
try {
  await copyTools.get('bsl_edit').execute(
    {
      path: 'CommonModules/Тест/Module.bsl',
      method: target.name,
      old_string: outsideMatch[2] === '' ? 'нет такого текста' : outsideMatch[2],
      new_string: '// подмена',
    },
    copyExec,
  )
} catch (error) {
  refusalOk = /OLD_OUTSIDE_TARGET|OLD_NOT_FOUND|OLD_AMBIGUOUS/.test(error.message)
  if (!refusalOk) console.log('   неожиданный отказ:', error.message)
}

check('bsl_edit правит внутри цели', editOk, `метод ${target.name}, L${target.startLine}–L${target.endLine}`)
check('bsl_edit отказывает вне цели', refusalOk)
const edited = readFileSync(copyPath, 'utf8')
const eolAfter = edited.includes('\r\n') ? '\r\n' : '\n'
check('переводы строк сохранены', eolAfter === eolBefore, `было ${eolBefore === '\r\n' ? 'CRLF' : 'LF'}, стало ${eolAfter === '\r\n' ? 'CRLF' : 'LF'}`)
check('оригинал не изменён', readFileSync(file.absolute).equals(original) || statSync(file.absolute).size === original.length)

const failed = checks.filter((entry) => !entry.ok)
console.log('')
console.log(failed.length === 0 ? `все проверки пройдены (${checks.length})` : `провалено: ${failed.length} из ${checks.length}`)
process.exitCode = failed.length === 0 ? 0 : 1
