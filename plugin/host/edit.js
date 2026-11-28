/**
 * The guarded fragment editor.
 *
 * Requirement: when a request comes from the 1C explorer, the agent must not be
 * able to modify code outside the fragment the user picked. This module is that
 * guarantee at the only place that can enforce it — the write path:
 *
 *   - the replacement happens INSIDE the target slice only, so "outside" bytes
 *     are literally copied through;
 *   - `old_string` must occur exactly once inside the target (else the edit is
 *     refused, with a separate code when it exists elsewhere in the file);
 *   - the module is re-parsed before and after, and the edit is refused when the
 *     structural skeleton changed: a method cannot lose its name/kind/directives,
 *     cannot move its start line, and no method may appear or disappear.
 *
 * Everything here is a pure function over text so the rules are testable without
 * touching a file.
 *
 * @module dsh-1c-explorer/host/edit
 */

import { fingerprint } from '../shared/bsl-context.js'
import { REGION_CLOSE, REGION_OPEN, lexDocument, significantText } from '../shared/bsl-lexer.js'
import { parseOutline, sliceLines } from '../shared/bsl-outline.js'

/** Refused edit with a stable machine code. */
export class EditGuardError extends Error {
  /**
   * @param {string} code - stable code (`OLD_OUTSIDE_TARGET`, `STRUCTURE_BROKEN`, …).
   * @param {string} message - explanation shown to the agent and the user.
   */
  constructor(code, message) {
    super(message)
    this.name = 'EditGuardError'
    this.code = code
  }
}

/**
 * Count the structural keywords a module's skeleton is made of.
 *
 * The outline parser deliberately ignores declarations nested inside a method
 * body (that is what makes "unterminated method" editable), so a nested
 * `Процедура Вставка()` inside another method is invisible to
 * {@link structuralProblem}. These counts close that hole: no edit may add or
 * remove a declaration, a terminator, or a region marker.
 *
 * @param {string} text - module source.
 * @returns {{ declarations: number, terminators: number, regionOpen: number, regionClose: number }} counts.
 */
export function skeletonCounts(text) {
  const counts = { declarations: 0, terminators: 0, regionOpen: 0, regionClose: 0 }
  for (const row of lexDocument(text)) {
    const significant = significantText(row)
    if (significant === '') continue
    const first = row.tokens.find((token) => token.type !== 'comment')
    if (first !== undefined && first.start === 0 && (first.type === 'string' || first.type === 'queryKeyword')) {
      // Line starts inside a multi-line string literal: it is data, not skeleton.
      continue
    }
    const word = first === undefined ? '' : significant.slice(0, first.end - first.start).toLowerCase()
    if (first?.type === 'preprocessor' && REGION_OPEN.has(word)) {
      counts.regionOpen += 1
      continue
    }
    if (first?.type === 'preprocessor' && REGION_CLOSE.has(word)) {
      counts.regionClose += 1
      continue
    }
    if (/^(?:(?:асинх|async)\s+)?(процедура|функция|procedure|function)(?![\p{L}\p{N}_])/iu.test(significant)) {
      counts.declarations += 1
      continue
    }
    if (/^(конецпроцедуры|конецфункции|endprocedure|endfunction)(?![\p{L}\p{N}_])/iu.test(significant)) {
      counts.terminators += 1
    }
  }
  return counts
}

/** Compare skeleton counts of two texts and describe the first difference. */
export function skeletonProblem(before, after) {
  const labels = {
    declarations: 'объявлений методов',
    terminators: 'закрывающих КонецПроцедуры/КонецФункции',
    regionOpen: 'открытий #Область',
    regionClose: 'закрытий #КонецОбласти',
  }
  for (const key of Object.keys(labels)) {
    if (before[key] !== after[key]) {
      return `изменилось число ${labels[key]}: было ${before[key]}, стало ${after[key]}`
    }
  }
  return null
}

/** Line ending a text uses (majority wins). */
export function detectEol(text) {
  const crlf = (text.match(/\r\n/g) ?? []).length
  const lf = (text.match(/[^\r]\n/g) ?? []).length
  return crlf > lf ? '\r\n' : '\n'
}

/**
 * Count non-overlapping occurrences of a needle in a haystack.
 * @param {string} haystack - text to search.
 * @param {string} needle - text to find.
 */
export function countOccurrences(haystack, needle) {
  if (needle === '') return 0
  let count = 0
  let pos = haystack.indexOf(needle)
  while (pos !== -1) {
    count += 1
    pos = haystack.indexOf(needle, pos + needle.length)
  }
  return count
}

/**
 * Minimal changed-region description between two texts of the same slice.
 * @param {string} before - old slice text.
 * @param {string} after - new slice text.
 * @param {string} eol - line ending to split on.
 * @returns {{ removed: string[], added: string[], firstChangedLine: number }} the change summary.
 */
export function diffSlices(before, after, eol) {
  const beforeLines = before.split(eol)
  const afterLines = after.split(eol)
  let prefix = 0
  while (prefix < beforeLines.length && prefix < afterLines.length && beforeLines[prefix] === afterLines[prefix]) {
    prefix += 1
  }
  let suffix = 0
  while (
    suffix < beforeLines.length - prefix &&
    suffix < afterLines.length - prefix &&
    beforeLines[beforeLines.length - 1 - suffix] === afterLines[afterLines.length - 1 - suffix]
  ) {
    suffix += 1
  }
  return {
    removed: beforeLines.slice(prefix, beforeLines.length - suffix),
    added: afterLines.slice(prefix, afterLines.length - suffix),
    firstChangedLine: prefix,
  }
}

/**
 * Compare two outlines for structural damage.
 *
 * A line-count change inside the target legitimately shifts every method that
 * STARTS AFTER the target — that is `lineDelta`, and it is allowed. What is not
 * allowed: a rename, a changed kind/directives/export flag, a method appearing or
 * disappearing, a shift of a method that starts before the target, or a shift by
 * anything other than `lineDelta`.
 *
 * @param {{ methods: Array<{name: string, kind: string, startLine: number, directives: string[], exported: boolean}>, regions: unknown[] }} before - outline of the original.
 * @param {{ methods: Array<{name: string, kind: string, startLine: number, directives: string[], exported: boolean}>, regions: unknown[] }} after - outline of the edited text.
 * @param {string | null} methodName - the method being edited, when the target is a whole method.
 * @param {number} [lineDelta] - expected shift for methods after the target.
 * @param {number} [targetStart] - first line of the target, 1-based.
 * @returns {string | null} a refusal reason, or null when the structure survived.
 */
export function structuralProblem(before, after, methodName, lineDelta = 0, targetStart = Number.POSITIVE_INFINITY) {
  if (before.regions.length !== after.regions.length) {
    return `изменилось число областей: было ${before.regions.length}, стало ${after.regions.length}`
  }
  if (before.methods.length !== after.methods.length) {
    return `изменилось число методов: было ${before.methods.length}, стало ${after.methods.length}`
  }
  for (let index = 0; index < before.methods.length; index += 1) {
    const was = before.methods[index]
    const now = after.methods[index]
    if (was.name !== now.name) return `метод #${index + 1} переименован или исчез: «${was.name}» → «${now.name}»`
    if (was.kind !== now.kind) return `метод «${was.name}» сменил вид: ${was.kind} → ${now.kind}`
    const expectedStart = was.startLine > targetStart ? was.startLine + lineDelta : was.startLine
    if (now.startLine !== expectedStart) {
      return `метод «${was.name}» сдвинулся с строки ${was.startLine} на ${now.startLine} (ожидалось ${expectedStart})`
    }
  }
  if (methodName !== null) {
    const was = before.methods.find((method) => method.name === methodName)
    const now = after.methods.find((method) => method.name === methodName)
    if (was === undefined || now === undefined) return `метод «${methodName}» не найден после правки`
    if (was.exported !== now.exported) return `у метода «${methodName}» изменился признак Экспорт`
    if (was.directives.join(',') !== now.directives.join(',')) {
      return `у метода «${methodName}» изменились директивы: ${was.directives.join(',') || '—'} → ${now.directives.join(',') || '—'}`
    }
  }
  return null
}

/**
 * Apply one guarded replacement inside a target range.
 *
 * @param {object} input - the edit request.
 * @param {string} input.text - current module text (no BOM).
 * @param {number} input.startLine - target first line, 1-based.
 * @param {number} input.endLine - target last line, 1-based inclusive.
 * @param {string | null} [input.method] - method name when the target is a whole method.
 * @param {string} input.oldString - text to replace; must occur once inside the target.
 * @param {string} input.newString - replacement text.
 * @param {string | null} [input.expectVersion] - fragment fingerprint the caller saw.
 * @returns {{ text: string, startLine: number, endLine: number, version: string, diff: ReturnType<typeof diffSlices>, lineDelta: number }} the new text and where the change landed.
 * @throws {EditGuardError} when the edit would leave the target or break the module skeleton.
 */
export function applyGuardedEdit({ text, startLine, endLine, method = null, oldString, newString, expectVersion = null }) {
  const eol = detectEol(text)
  const lines = text.split(/\r\n|\n/)
  const from = Number(startLine)
  const to = Number(endLine)

  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || from > lines.length) {
    throw new EditGuardError('TARGET_INVALID', `некорректный диапазон цели: ${startLine}–${endLine} (в файле ${lines.length} строк)`)
  }
  if (typeof oldString !== 'string' || oldString === '') {
    throw new EditGuardError('OLD_EMPTY', 'old_string не может быть пустым')
  }
  if (typeof newString !== 'string') {
    throw new EditGuardError('NEW_INVALID', 'new_string должен быть строкой')
  }
  if (oldString === newString) {
    throw new EditGuardError('NO_CHANGE', 'old_string и new_string совпадают — правка не нужна')
  }

  const boundedTo = Math.min(to, lines.length)
  const targetText = sliceLines(text, from, boundedTo)
  const version = fingerprint(targetText)

  if (expectVersion !== null && expectVersion !== undefined && expectVersion !== version) {
    throw new EditGuardError(
      'TARGET_CHANGED',
      `содержимое цели изменилось (ожидалась версия ${expectVersion}, сейчас ${version}) — перечитай фрагмент bsl_read и повтори правку`,
    )
  }

  const occurrences = countOccurrences(targetText, oldString)
  if (occurrences === 0) {
    const outside = countOccurrences(text, oldString)
    if (outside > 0) {
      throw new EditGuardError(
        'OLD_OUTSIDE_TARGET',
        `old_string встречается в файле ${outside} раз(а), но ни разу внутри цели L${from}–L${boundedTo} — правка вне цели запрещена`,
      )
    }
    throw new EditGuardError('OLD_NOT_FOUND', 'old_string не найден внутри цели — сверь текст через bsl_read')
  }
  if (occurrences > 1) {
    throw new EditGuardError(
      'OLD_AMBIGUOUS',
      `old_string встречается внутри цели ${occurrences} раза — добавь контекста, чтобы правка была однозначной`,
    )
  }

  const newTargetText = targetText.replace(oldString, () => newString)
  const newLines = newTargetText.split(/\r\n|\n/)
  const newText = [...lines.slice(0, from - 1), ...newLines, ...lines.slice(boundedTo)].join(eol)

  const lineDelta = newLines.length - (boundedTo - from + 1)
  const problem =
    skeletonProblem(skeletonCounts(text), skeletonCounts(newText)) ??
    structuralProblem(parseOutline(text), parseOutline(newText), method, lineDelta, from)
  if (problem !== null) {
    throw new EditGuardError('STRUCTURE_BROKEN', `правка ломает структуру модуля: ${problem}`)
  }

  const newEndLine = boundedTo + lineDelta
  return {
    text: newText,
    startLine: from,
    endLine: newEndLine,
    version: fingerprint(newTargetText),
    diff: diffSlices(targetText, newTargetText, eol),
    lineDelta,
  }
}
