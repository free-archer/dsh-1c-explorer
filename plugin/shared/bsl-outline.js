/**
 * 1C (BSL) outline: methods and `#Область` regions with 1-based line ranges.
 *
 * The outline is what makes "click a method, edit only that method" possible, so
 * the rules are deliberately strict: only a line whose significant text (comments
 * stripped) starts with `Процедура`/`Функция` opens a method, only `#Область`
 * opens a region, and a method closes at the first `КонецПроцедуры`/
 * `КонецФункции`. An unterminated method runs to the end of the file — the same
 * interpretation an editor applies while typing.
 *
 * @module dsh-1c-explorer/shared/bsl-outline
 */

import { REGION_CLOSE, REGION_OPEN, lexDocument, significantText } from './bsl-lexer.js'

/** Method kinds, as written in Russian 1C code. */
export const METHOD_KINDS = { procedure: 'Процедура', function: 'Функция' }

/**
 * @typedef {object} OutlineMethod
 * @property {string} name - method name as written.
 * @property {'procedure' | 'function'} kind - declaration keyword.
 * @property {string[]} directives - annotations directly above (`&НаКлиенте`, …).
 * @property {boolean} exported - whether the signature ends with `Экспорт`.
 * @property {string} params - parameter list text between the parentheses.
 * @property {number} startLine - first annotation line (or the signature line).
 * @property {number} signatureLine - the `Процедура`/`Функция` line.
 * @property {number} endLine - the closing `КонецПроцедуры`/`КонецФункции` line.
 * @property {string[]} region - enclosing `#Область` names, outermost first.
 *
 * @typedef {object} OutlineRegion
 * @property {string} name - region name as written.
 * @property {number} startLine - the `#Область` line.
 * @property {number} endLine - the matching `#КонецОбласти` line (last line when unclosed).
 * @property {number} depth - nesting depth, 0 for a top-level region.
 */

/** Signature line: optional `Асинх`, the keyword, the name and a possibly empty parameter list. */
const SIGNATURE = /^(?:(?:асинх|async)\s+)?(процедура|функция|procedure|function)\s+([\p{L}_][\p{L}\p{N}_]*)\s*\(/iu
/** Trailing `Экспорт` after the closing parenthesis. */
const EXPORT_TAIL = /(?:^|\s)(экспорт|export)\s*$/iu
// NB: `\b` is ASCII-only and therefore never matches after a Cyrillic letter, so
// the terminator checks use an explicit "not an identifier character" lookahead.
const END_PROCEDURE = /^конецпроцедуры(?![\p{L}\p{N}_])/iu
const END_FUNCTION = /^конецфункции(?![\p{L}\p{N}_])/iu
const END_FUNCTION_ALIAS = /^end(?:procedure|function)(?![\p{L}\p{N}_])/iu

/**
 * Parse a whole module.
 * @param {string} text - module source.
 * @returns {{ methods: OutlineMethod[], regions: OutlineRegion[], totalLines: number }} the outline.
 */
export function parseOutline(text) {
  const rows = lexDocument(text)
  /** @type {OutlineMethod[]} */
  const methods = []
  /** @type {OutlineRegion[]} */
  const regions = []
  /** @type {OutlineRegion[]} */
  const openRegions = []
  /** @type {OutlineMethod | null} */
  let current = null
  let index = 0

  while (index < rows.length) {
    const row = rows[index]
    const text1 = significantText(row)
    const lineNo = row.line

    if (text1 === '') {
      index += 1
      continue
    }

    // Inside a method: only the terminator matters.
    if (current !== null) {
      if (END_PROCEDURE.test(text1) || END_FUNCTION.test(text1) || END_FUNCTION_ALIAS.test(text1)) {
        current.endLine = lineNo
        current = null
      }
      index += 1
      continue
    }

    const first = row.tokens.find((token) => token.type !== 'comment')
    if (first !== undefined && first.start === 0 && (first.type === 'string' || first.type === 'queryKeyword')) {
      // The line begins INSIDE a multi-line string literal: it is data, not code,
      // so a "Процедура …" line there must not open a method.
      index += 1
      continue
    }
    const keyword = first === undefined ? '' : row.text.slice(first.start, first.end).toLowerCase()

    if (first?.type === 'preprocessor' && REGION_OPEN.has(keyword)) {
      openRegions.push({
        name: text1.slice(first.end - first.start).trim(),
        startLine: lineNo,
        endLine: rows.length,
        depth: openRegions.length,
      })
      regions.push(openRegions[openRegions.length - 1])
      index += 1
      continue
    }
    if (first?.type === 'preprocessor' && REGION_CLOSE.has(keyword)) {
      const closed = openRegions.pop()
      if (closed !== undefined) closed.endLine = lineNo
      index += 1
      continue
    }

    const signature = SIGNATURE.exec(text1)
    if (signature !== null) {
      // A signature may wrap over several lines: keep appending until the
      // parentheses balance, then parse the joined text.
      let joined = text1
      let cursor = index
      while (countChar(joined, '(') > countChar(joined, ')') && cursor + 1 < rows.length) {
        cursor += 1
        joined += ` ${significantText(rows[cursor])}`
      }
      const parsed = parseSignature(joined, signature)
      if (parsed !== null) {
        const directives = collectDirectives(rows, index)
        current = {
          name: parsed.name,
          kind: parsed.kind,
          directives,
          exported: parsed.exported,
          params: parsed.params,
          startLine: directives.length > 0 ? index + 1 - directives.length : lineNo,
          signatureLine: lineNo,
          endLine: rows.length,
          region: openRegions.map((region) => region.name),
        }
        methods.push(current)
      }
      index = cursor + 1
      continue
    }

    index += 1
  }

  return { methods, regions, totalLines: rows.length }
}

/** Count occurrences of one character. */
function countChar(text, ch) {
  let count = 0
  for (const current of text) if (current === ch) count += 1
  return count
}

/**
 * Split a joined signature into its parts.
 * @param {string} joined - significant text, possibly spanning lines.
 * @param {RegExpExecArray} signature - the {@link SIGNATURE} match.
 */
function parseSignature(joined, signature) {
  const open = joined.indexOf('(', signature.index + signature[0].length - 1)
  let depth = 0
  let close = -1
  for (let pos = open; pos < joined.length; pos += 1) {
    if (joined[pos] === '(') depth += 1
    else if (joined[pos] === ')') {
      depth -= 1
      if (depth === 0) {
        close = pos
        break
      }
    }
  }
  if (close === -1) return null
  const keyword = signature[1].toLowerCase()
  return {
    kind: keyword === 'функция' || keyword === 'function' ? 'function' : 'procedure',
    name: signature[2],
    params: joined.slice(open + 1, close).trim(),
    exported: EXPORT_TAIL.test(joined.slice(close + 1)),
  }
}

/**
 * Collect the contiguous annotation block directly above a signature line.
 * @param {ReturnType<typeof lexDocument>} rows - lexed document.
 * @param {number} signatureIndex - index of the signature row.
 * @returns {string[]} annotation tokens in source order.
 */
function collectDirectives(rows, signatureIndex) {
  const directives = []
  for (let cursor = signatureIndex - 1; cursor >= 0; cursor -= 1) {
    const text = significantText(rows[cursor])
    if (text === '') break
    const first = rows[cursor].tokens.find((token) => token.type !== 'comment')
    if (first?.type !== 'annotation') break
    directives.unshift(rows[cursor].text.slice(first.start, first.end))
  }
  return directives
}

/**
 * Find one method by name (case-insensitive, first match wins).
 * @param {{ methods: OutlineMethod[] }} outline - parsed outline.
 * @param {string} name - method name.
 * @returns {OutlineMethod | undefined} the method, if any.
 */
export function findMethod(outline, name) {
  const wanted = name.trim().toLowerCase()
  return outline.methods.find((method) => method.name.toLowerCase() === wanted)
}

/**
 * Slice 1-based inclusive line ranges out of a document.
 * @param {string} text - module source.
 * @param {number} startLine - first line (1-based).
 * @param {number} endLine - last line (1-based, inclusive).
 * @returns {string} the slice joined with the document's own line ending.
 */
export function sliceLines(text, startLine, endLine) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(/\r\n|\n/)
  const from = Math.max(1, startLine)
  const to = Math.min(lines.length, endLine)
  if (to < from) return ''
  return lines.slice(from - 1, to).join(eol)
}

/**
 * Line of a character offset inside a document, 1-based.
 * @param {string} text - module source.
 * @param {number} offset - character offset.
 * @returns {number} 1-based line number.
 */
export function lineOfOffset(text, offset) {
  let line = 1
  for (let pos = 0; pos < offset && pos < text.length; pos += 1) {
    if (text[pos] === '\n') line += 1
  }
  return line
}

/**
 * Folding range that starts on one line, for the editor's fold gutter.
 *
 * A region folds to its `#КонецОбласти`; a method (from its annotation block or
 * signature) folds to its terminator. Regions win over methods: an `#Область` line
 * is never also a method line, so the order is only about precedence clarity.
 *
 * @param {{ methods: OutlineMethod[], regions: OutlineRegion[] }} outline - parsed outline.
 * @param {number} lineNumber - 1-based line the fold would start on.
 * @returns {{ startLine: number, endLine: number } | null} the fold range, or null when the line opens nothing.
 */
export function foldRangeFor(outline, lineNumber) {
  const region = outline.regions.find((entry) => entry.startLine === lineNumber)
  if (region !== undefined && region.endLine > lineNumber) {
    return { startLine: lineNumber, endLine: region.endLine }
  }
  const method = outline.methods.find(
    (entry) => entry.startLine === lineNumber || entry.signatureLine === lineNumber,
  )
  if (method !== undefined && method.endLine > lineNumber) {
    return { startLine: lineNumber, endLine: method.endLine }
  }
  return null
}
