/**
 * Navigation over 1C source: the symbol under the pointer and what a dotted chain
 * such as `Справочники.ТДС.НайтиТовар` means.
 *
 * The client asks this module "can this click be answered from the open module?",
 * and the host asks it "which file defines that chain?". One implementation, so
 * the underline, the click and the file lookup cannot disagree about what was
 * clicked — the shared-lexer rule, applied to navigation.
 *
 * Resolution is deliberately shallow: a chain is either local (`Метод`), a common
 * module (`ОбщийМодуль.Метод`) or a collection object (`Справочники.Объект.Метод`).
 * Anything else — `Запрос.Выполнить`, `Метаданные.Справочники.Товары` — has no
 * definition in a configuration dump, and saying so beats guessing.
 *
 * @module dsh-1c-explorer/shared/bsl-navigation
 */

/** First character of a 1C identifier: a letter of any script or `_` (never a digit). */
const IDENT_START = /[\p{L}_]/u
/** Rest of a 1C identifier: letters, digits and `_`. */
const IDENT_CHAR = /[\p{L}\p{N}_]/u

/**
 * Longest dotted chain worth resolving. 1C expressions deeper than this
 * (`А.Б.В.Г.Д…`) are not a module call but a property path.
 */
export const MAX_CHAIN_SEGMENTS = 6

/**
 * Qualifiers that mean "the module that is open right now".
 * `ЭтотОбъект.Метод` is a call of a method of the same module.
 */
const SELF_QUALIFIERS = new Set(['этотобъект', 'thisobject'])

/**
 * 1C collections addressed from code (`Справочники.Товары`) mapped to the dump
 * directory that holds the object (`Catalogs/Товары`). Both the Russian and the
 * English spelling are accepted: the same code base can be dumped either way, and
 * identifiers are case-insensitive in 1C.
 */
export const COLLECTION_DIRS = Object.freeze({
  справочники: 'Catalogs',
  catalogs: 'Catalogs',
  документы: 'Documents',
  documents: 'Documents',
  журналыдокументов: 'DocumentJournals',
  documentjournals: 'DocumentJournals',
  обработки: 'DataProcessors',
  dataprocessors: 'DataProcessors',
  отчеты: 'Reports',
  отчёты: 'Reports',
  reports: 'Reports',
  регистрысведений: 'InformationRegisters',
  informationregisters: 'InformationRegisters',
  регистрынакопления: 'AccumulationRegisters',
  accumulationregisters: 'AccumulationRegisters',
  регистрыбухгалтерии: 'AccountingRegisters',
  accountingregisters: 'AccountingRegisters',
  регистрырасчета: 'CalculationRegisters',
  calculationregisters: 'CalculationRegisters',
  планыобмена: 'ExchangePlans',
  exchangeplans: 'ExchangePlans',
  планысчетов: 'ChartsOfAccounts',
  chartsofaccounts: 'ChartsOfAccounts',
  планывидовхарактеристик: 'ChartsOfCharacteristicTypes',
  chartsofcharacteristictypes: 'ChartsOfCharacteristicTypes',
  планывидоврасчета: 'ChartsOfCalculationTypes',
  chartsofcalculationtypes: 'ChartsOfCalculationTypes',
  бизнеспроцессы: 'BusinessProcesses',
  businessprocesses: 'BusinessProcesses',
  задачи: 'Tasks',
  tasks: 'Tasks',
  перечисления: 'Enums',
  enums: 'Enums',
  константы: 'Constants',
  constants: 'Constants',
  последовательности: 'Sequences',
  sequences: 'Sequences',
})

/** Whether one character may continue an identifier. */
function isIdentChar(char) {
  return typeof char === 'string' && char !== '' && IDENT_CHAR.test(char)
}

/** Whether one character may start an identifier. */
function isIdentStart(char) {
  return typeof char === 'string' && char !== '' && IDENT_START.test(char)
}

/**
 * Whether a string is a whole 1C identifier.
 * @param {unknown} word - candidate.
 * @returns {boolean} true for `ИмяМетода`, false for `1abc`, `Имя.Метод` and `''`.
 */
export function isIdentifier(word) {
  if (typeof word !== 'string' || word === '') return false
  if (!isIdentStart(word[0])) return false
  for (let index = 1; index < word.length; index += 1) {
    if (!isIdentChar(word[index])) return false
  }
  return true
}

/**
 * The identifier at one offset, expanded to its whole word.
 *
 * An offset just past the last character of a word still belongs to that word:
 * that is how the click point of a "go to definition" gesture lands on the edge
 * of the symbol, and losing it there would feel like a broken editor.
 *
 * @param {string} text - one line or a whole document.
 * @param {number} offset - 0-based character offset into `text`.
 * @returns {{ word: string, start: number, end: number } | null} the word, or null.
 */
export function wordAt(text, offset) {
  if (typeof text !== 'string' || text === '') return null
  const bounded = Math.max(0, Math.min(Number.isFinite(offset) ? offset : 0, text.length - 1))
  let index = bounded
  if (!isIdentChar(text[index])) {
    if (index === 0 || !isIdentChar(text[index - 1])) return null
    index -= 1
  }
  let start = index
  while (start > 0 && isIdentChar(text[start - 1])) start -= 1
  let end = index + 1
  while (end < text.length && isIdentChar(text[end])) end += 1
  if (!isIdentStart(text[start])) return null
  return { word: text.slice(start, end), start, end }
}

/**
 * The dotted chain around one offset, e.g. `Справочники.ТДС.НайтиТовар`.
 *
 * A chain never crosses a line break: `text` is expected to be a single line, so
 * the editor can pass the line under the pointer instead of copying the whole
 * module on every mouse move. Segments are adjacent by construction — the dot is
 * checked to sit exactly between two words.
 *
 * @param {string} text - one line of code.
 * @param {number} offset - 0-based character offset into `text`.
 * @returns {{ text: string, start: number, end: number, segments: Array<{ word: string, start: number, end: number }> } | null} the chain, or null.
 */
export function chainAt(text, offset) {
  const word = wordAt(text, offset)
  if (word === null) return null
  const segments = [word]
  let start = word.start
  while (segments.length < MAX_CHAIN_SEGMENTS && start > 1 && text[start - 1] === '.') {
    const before = wordAt(text, start - 2)
    if (before === null || before.end !== start - 1) break
    segments.unshift(before)
    start = before.start
  }
  let end = segments[segments.length - 1].end
  while (segments.length < MAX_CHAIN_SEGMENTS && end + 1 < text.length && text[end] === '.') {
    const next = wordAt(text, end + 1)
    if (next === null || next.start !== end + 1) break
    segments.push(next)
    end = next.end
  }
  return {
    text: segments.map((segment) => segment.word).join('.'),
    start: segments[0].start,
    end,
    segments,
  }
}

/**
 * Classify a dotted chain.
 *
 * - `local` — a method of the open module (`Метод`, `ЭтотОбъект.Метод`);
 * - `module` — a common module call (`ОбщегоНазначения.Метод`);
 * - `object` — a manager-module call through a collection
 *   (`Справочники.Товары.Метод`, `Документы.Заказ.Метод`);
 * - `null` — not something a configuration dump can resolve.
 *
 * @param {string} chain - dotted chain, as {@link chainAt} returned it.
 * @returns {{ kind: 'local', name: string }
 *   | { kind: 'module', module: string, name: string }
 *   | { kind: 'object', collection: string, collectionName: string, object: string, name: string }
 *   | null} what the chain addresses.
 */
export function parseCallee(chain) {
  const text = typeof chain === 'string' ? chain.trim() : ''
  if (text === '') return null
  const parts = text.split('.')
  if (parts.length === 0 || parts.length > MAX_CHAIN_SEGMENTS) return null
  if (!parts.every((part) => isIdentifier(part))) return null
  if (parts.length === 1) return { kind: 'local', name: parts[0] }
  if (parts.length === 2) {
    const [qualifier, name] = parts
    if (SELF_QUALIFIERS.has(qualifier.toLowerCase())) return { kind: 'local', name }
    return { kind: 'module', module: qualifier, name }
  }
  if (parts.length !== 3) return null
  const [collectionName, object, name] = parts
  const collection = COLLECTION_DIRS[collectionName.toLowerCase()]
  if (collection === undefined) return null
  return { kind: 'object', collection, collectionName, object, name }
}
