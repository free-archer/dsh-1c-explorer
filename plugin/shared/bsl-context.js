/**
 * The "targeted edit" protocol: how a selection in the 1C explorer becomes an
 * unambiguous instruction for the agent.
 *
 * Three pieces, all rendered from one {@link EditorTarget}:
 *   1. the user message (a machine-readable header + the fragment + rules), so
 *      the request stays self-describing in the conversation history;
 *   2. the system-prompt section, so short replies ("добавь проверку") still
 *      resolve to the same fragment;
 *   3. the tool description, so `bsl_edit` states the same boundaries.
 *
 * @module dsh-1c-explorer/shared/bsl-context
 */

/** Enforcement modes: how strongly a fragment edit is contained. */
export const ENFORCEMENT = {
  /** Edits must go through `bsl_edit`, which cannot write outside the target. */
  strict: 'strict',
  /** `bsl_edit` is unavailable; the boundaries live in the prompt protocol. */
  soft: 'soft',
}

/**
 * @typedef {object} EditorTarget
 * @property {string} path - path relative to the codebase root.
 * @property {string} root - codebase root the path belongs to.
 * @property {number} startLine - first selected line, 1-based.
 * @property {number} endLine - last selected line, 1-based inclusive.
 * @property {string} code - the fragment text.
 * @property {string} fingerprint - content fingerprint of the fragment.
 * @property {number} totalLines - lines in the whole file.
 * @property {string | null} method - method name when the target is a whole method.
 * @property {string[]} directives - method annotations (`&НаКлиенте`, …).
 * @property {boolean} exported - whether the method is exported.
 * @property {'method' | 'selection' | 'file'} kind - what the user picked.
 */

/**
 * A short, stable content fingerprint (two FNV-1a passes, different offsets).
 *
 * Not cryptographic on purpose: it only has to answer "did this exact fragment
 * change since I looked at it", and it must be cheap in the browser and in Node
 * without async crypto or a dependency.
 *
 * @param {string} text - fragment text.
 * @returns {string} 16 hex characters.
 */
export function fingerprint(text) {
  let a = 0x811c9dc5
  let b = 0x01000193 ^ 0x5bf03635
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    a ^= code
    a = Math.imul(a, 0x01000193) >>> 0
    b = (b + code) >>> 0
    b = Math.imul(b, 0x85ebca6b) >>> 0
    b = (b ^ (b >>> 13)) >>> 0
  }
  const hex = (value) => value.toString(16).padStart(8, '0')
  return `${hex(a)}${hex(b)}`
}

/**
 * Build a target out of a method pick or a raw selection.
 * @param {object} input - what the UI knows.
 * @param {string} input.path - path relative to the root.
 * @param {string} [input.root] - codebase root.
 * @param {string} input.text - the whole file text.
 * @param {number} input.startLine - first line, 1-based.
 * @param {number} input.endLine - last line, 1-based inclusive.
 * @param {object} [input.method] - outline method entry when the whole method is targeted.
 * @param {'method' | 'selection' | 'file'} [input.kind] - selection kind.
 * @returns {EditorTarget} the target.
 */
export function buildTarget({ path, root = '', text, startLine, endLine, method = null, kind = 'selection' }) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(/\r\n|\n/)
  const from = Math.max(1, Math.min(startLine, lines.length))
  const to = Math.max(from, Math.min(endLine, lines.length))
  const code = lines.slice(from - 1, to).join(eol)
  return {
    path,
    root,
    startLine: from,
    endLine: to,
    code,
    fingerprint: fingerprint(code),
    totalLines: lines.length,
    method: method === null ? null : method.name,
    directives: method === null ? [] : [...(method.directives ?? [])],
    exported: method === null ? false : method.exported === true,
    kind,
  }
}

/** Human line range (`L19–L30`). */
export function formatRange(target) {
  return `L${target.startLine}–L${target.endLine}`
}

/** One-line summary of what was picked (`ПриОткрытии (&НаКлиенте), строки 19–30`). */
export function describeTarget(target) {
  const lines = target.endLine - target.startLine + 1
  const method = target.method === null
    ? target.kind === 'file' ? 'весь файл' : 'выделение'
    : `${target.method}${target.directives.length > 0 ? ` (${target.directives.join(', ')})` : ''}${target.exported ? ', Экспорт' : ''}`
  return `${method}, строки ${target.startLine}–${target.endLine} (${lines} стр.)`
}

/**
 * Render the user message that carries the target to the agent.
 * @param {EditorTarget} target - what the user picked.
 * @param {object} options - extra context.
 * @param {string} options.task - the user's own instruction.
 * @param {'strict' | 'soft'} [options.enforcement] - enforcement mode in effect.
 * @returns {string} the message text.
 */
export function renderPromptMessage(target, { task, enforcement = ENFORCEMENT.strict }) {
  const lines = target.endLine - target.startLine + 1
  const mode = enforcement === ENFORCEMENT.strict
    ? 'ТОЛЬКО ЭТОТ УЧАСТОК — правки вне диапазона запрещены'
    : 'ТОЛЬКО ЭТОТ УЧАСТОК — правки вне диапазона не делать'
  const header = [
    '[1C-редактор] цель правки',
    `файл: ${target.path}`,
    target.method === null ? null : `метод: ${describeTarget(target)}`,
    `диапазон: ${formatRange(target)} (${lines} стр., ${target.code.length} симв.)`,
    `режим: ${mode}`,
    `версия цели: ${target.fingerprint}`,
  ].filter((line) => line !== null)

  const editRule = enforcement === ENFORCEMENT.strict
    ? `1. Меняй только код внутри ${formatRange(target)} в указанном файле, через инструмент bsl_edit.`
    : `1. Меняй только код внутри ${formatRange(target)} в указанном файле (штатным edit); bsl_edit в этом режиме недоступен.`

  return [
    ...header,
    '',
    '```bsl',
    target.code,
    '```',
    '',
    `Задача: ${task.trim()}`,
    '',
    'Правила работы:',
    editRule,
    '2. Если задача требует правок вне диапазона — сначала объясни и спроси разрешение.',
    '3. Читать файл целиком, оглавление и искать по кодовой базе можно (bsl_outline / bsl_read / bsl_find / grep).',
    '4. Если содержимое цели изменилось (версия не совпала) — перечитай её перед правкой.',
  ].join('\n')
}

/**
 * Render the system-prompt section that keeps short replies addressed.
 * @param {EditorTarget} target - the current editor target.
 * @param {object} [options] - section options.
 * @param {string} [options.enforcement] - enforcement mode in effect.
 * @param {string} [options.updatedAt] - when the target was captured.
 * @returns {string} the section text.
 */
export function renderFocusSection(target, { enforcement = ENFORCEMENT.strict, updatedAt = '' } = {}) {
  return [
    '### Текущая цель 1C-редактора (dsh-1c-explorer)',
    `Активный файл: ${target.path}`,
    target.method === null
      ? `Цель: ${target.kind === 'file' ? 'весь файл' : 'выделенный фрагмент'}, ${formatRange(target)}`
      : `Активный метод: ${target.method}${target.directives.length > 0 ? ` (${target.directives.join(', ')})` : ''}, ${formatRange(target)}`,
    `Режим: точная правка (${enforcement}). Версия цели: ${target.fingerprint}.${updatedAt === '' ? '' : ` Обновлено: ${updatedAt}.`}`,
    'Если пользователь говорит «здесь», «в этом методе», «этот участок» — он имеет в виду именно эту цель.',
  ].join('\n')
}
