/**
 * 1C (BSL) lexer — the single source of truth for syntax classification.
 *
 * Pure functions, zero dependencies: the browser uses them to build CodeMirror
 * highlight decorations, the host uses them to find methods and to validate
 * edits, and the tests use them directly. Rules follow the TextMate grammar in
 * `git/vsc-language-1c-bsl/syntaxes/1c.tmLanguage.json` (keywords, `//` line
 * comments, `"`-strings with `""` escapes and multi-line continuation,
 * `'20240101'` date literals, `#Область`-preprocessor, `&НаКлиенте`-annotations),
 * simplified to one regex-free scanner so it stays understandable.
 *
 * @module dsh-1c-explorer/shared/bsl-lexer
 */

/** Control/definition keywords shown as `keyword`. Russian forms plus the 1C English aliases. */
export const KEYWORDS = new Set([
  // definitions
  'процедура', 'функция', 'конецпроцедуры', 'конецфункции', 'перем', 'знач', 'экспорт',
  'асинх', 'новый', 'неопределено', 'истина', 'ложь', 'null', 'undefined',
  'procedure', 'function', 'endprocedure', 'endfunction', 'var', 'val', 'export',
  'async', 'new', 'true', 'false',
  // control flow
  'если', 'тогда', 'иначе', 'иначеесли', 'конецесли', 'для', 'каждого', 'из', 'по',
  'цикл', 'конеццикла', 'пока', 'продолжить', 'прервать', 'возврат',
  'попытка', 'исключение', 'конецпопытки', 'вызватьисключение', 'перейти', 'выполнить',
  'ждать', 'добавитьобработчик',
  'if', 'then', 'else', 'elsif', 'endif', 'for', 'each', 'in', 'to', 'do', 'enddo',
  'while', 'continue', 'break', 'return', 'try', 'except', 'endtry', 'raise', 'goto',
  'execute', 'await',
])

/** Keywords that read better as operators (`НЕ`, `И`, `ИЛИ`). */
export const OPERATOR_KEYWORDS = new Set(['не', 'и', 'или', 'not', 'and', 'or'])

/**
 * Brackets, coloured as their own group. Angle brackets are NOT here: in 1C
 * `<`, `>` and `<>` are comparisons, not delimiters, so they are operators.
 */
export const BRACKETS = new Set(['(', ')', '[', ']', '{', '}'])

/** Arithmetic and comparison operators; the two-character forms are matched first. */
export const OPERATORS = new Set(['=', '+', '-', '*', '/', '<', '>'])

/** Preprocessor directives that open/close a region (the outline nests on them). */
export const REGION_OPEN = new Set(['#область', '#region'])
export const REGION_CLOSE = new Set(['#конецобласти', '#endregion'])

/** Any other preprocessor directive still highlights as `meta`. */
export const PREPROCESSOR = new Set([
  '#если', '#тогда', '#иначе', '#конецесли', '#вставить', '#конецвставки',
  '#удаление', '#конецудаления', '#использовать', '#конециспользования',
  '#if', '#then', '#else', '#endif', '#insert', '#endinsert', '#delete', '#enddelete',
])

/**
 * Query language inside `"…"` string literals.
 *
 * A 1C developer reads queries as code, not as strings, so a literal that starts
 * with `ВЫБРАТЬ`/`SELECT` is lexed a second time: its keywords become
 * `queryKeyword` tokens while the rest stays `string`. This mirrors the nested
 * `query` repository of the TextMate grammar (`1c-query.tmLanguage.json`).
 */
export const QUERY_KEYWORDS = new Set([
  'выбрать', 'из', 'где', 'сгруппировать', 'упорядочить', 'по', 'имеющие',
  'объединить', 'все', 'различные', 'первые', 'как', 'внутреннее', 'левое',
  'правое', 'полное', 'соединение', 'в', 'не', 'и', 'или', 'для', 'изменения',
  'выбор', 'когда', 'тогда', 'иначе', 'конец', 'добавить', 'удалить',
  'истина', 'ложь', 'неопределено', 'null',
  'select', 'from', 'where', 'group', 'order', 'having', 'union', 'all', 'distinct',
  'top', 'as', 'inner', 'left', 'right', 'full', 'join', 'on', 'in', 'not', 'and',
  'or', 'for', 'update', 'case', 'when', 'then', 'else', 'end', 'insert', 'delete',
  'into', 'values', 'true', 'false', 'undefined',
])

/** A string literal whose first word is a query opener. */
const QUERY_START = /^\s*(?:выбрать|select)(?![\p{L}\p{N}_])/iu

/**
 * Token kinds produced by {@link lexLine}. `plain` text (whitespace and anything
 * the lexer does not claim) is intentionally absence of a token.
 *
 * Brackets and operators are separate kinds rather than one `punct` bucket: the
 * palettes colour `()`/`[]`/`{}` differently from `=`/`+`/`<=`, which is how
 * VS Code and ZCode render 1C, and the lexer is the only place that decides it.
 *
 * @typedef {'comment' | 'string' | 'queryKeyword' | 'date' | 'number' | 'keyword'
 *   | 'operatorKeyword' | 'annotation' | 'preprocessor' | 'identifier' | 'bracket'
 *   | 'operator' | 'punct'}
 *   TokenKind
 *
 * @typedef {{ type: TokenKind, start: number, end: number }} Token
 */

/** Fresh lexer state: the multi-line string and query-literal flags survive a line break. */
export function createLexerState() {
  return { inString: false, inQuery: false }
}

/** Whether a code unit is a letter (Latin or Cyrillic), i.e. an identifier start. */
function isLetter(ch) {
  if (ch === undefined) return false
  return /[\p{L}_]/u.test(ch)
}

/** Whether a code unit continues an identifier. */
function isWordPart(ch) {
  if (ch === undefined) return false
  return /[\p{L}\p{N}_]/u.test(ch)
}

/**
 * Feed one line of source through the lexer.
 *
 * @param {string} text - one line without its line break (a trailing `\r` is tolerated).
 * @param {{ inString: boolean }} state - lexer state, mutated in place and returned.
 * @returns {{ tokens: Token[], state: { inString: boolean } }} tokens in text order.
 */
export function lexLine(text, state = createLexerState()) {
  const tokens = []
  const line = text.endsWith('\r') ? text.slice(0, -1) : text
  let pos = 0

  // A string opened on a previous line continues until its closing quote.
  if (state.inString) {
    const scanned = scanStringBody(line, 0)
    pushStringTokens(tokens, line, 0, scanned.end, state.inQuery, scanned.contentStart, scanned.contentEnd)
    state.inString = !scanned.closed
    if (scanned.closed) state.inQuery = false
    pos = scanned.end
  }

  while (pos < line.length) {
    const ch = line[pos]

    if (ch === ' ' || ch === '\t') {
      pos += 1
      continue
    }

    // Line comment: everything to the end of the line.
    if (ch === '/' && line[pos + 1] === '/') {
      tokens.push({ type: 'comment', start: pos, end: line.length })
      pos = line.length
      continue
    }

    if (ch === '"') {
      const scanned = scanStringBody(line, pos + 1)
      const isQuery = state.inQuery || QUERY_START.test(line.slice(pos + 1, scanned.contentEnd))
      pushStringTokens(tokens, line, pos, scanned.end, isQuery, scanned.contentStart, scanned.contentEnd)
      state.inString = !scanned.closed
      state.inQuery = isQuery && !scanned.closed
      pos = scanned.end
      continue
    }

    // Date literal: '20240101' or '20240101120000'. An unterminated quote is not
    // a date — fall through to punctuation so a stray quote cannot swallow code.
    if (ch === "'") {
      const match = /^'[^'\r\n]*'/.exec(line.slice(pos))
      if (match !== null) {
        tokens.push({ type: 'date', start: pos, end: pos + match[0].length })
        pos += match[0].length
        continue
      }
    }

    // Preprocessor directive: #Область, #Если, … (`#` then a word).
    if (ch === '#') {
      let end = pos + 1
      while (end < line.length && isWordPart(line[end])) end += 1
      if (end > pos + 1) {
        tokens.push({ type: 'preprocessor', start: pos, end })
        pos = end
        continue
      }
    }

    // Annotation / directive: &НаКлиенте, &Вместо("…").
    if (ch === '&') {
      let end = pos + 1
      while (end < line.length && isWordPart(line[end])) end += 1
      if (end > pos + 1) {
        tokens.push({ type: 'annotation', start: pos, end })
        pos = end
        continue
      }
    }

    if (/[0-9]/.test(ch)) {
      let end = pos
      while (end < line.length && /[0-9]/.test(line[end])) end += 1
      if (line[end] === '.' && /[0-9]/.test(line[end + 1] ?? '')) {
        end += 1
        while (end < line.length && /[0-9]/.test(line[end])) end += 1
      }
      tokens.push({ type: 'number', start: pos, end })
      pos = end
      continue
    }

    if (isLetter(ch)) {
      let end = pos
      while (end < line.length && isWordPart(line[end])) end += 1
      const word = line.slice(pos, end)
      const lower = word.toLowerCase()
      const type = KEYWORDS.has(lower)
        ? 'keyword'
        : OPERATOR_KEYWORDS.has(lower)
          ? 'operatorKeyword'
          : 'identifier'
      tokens.push({ type, start: pos, end })
      pos = end
      continue
    }

    // Two-character operators first, then single brackets/operators/punctuation.
    const two = line.slice(pos, pos + 2)
    if (two === '<>' || two === '<=' || two === '>=') {
      tokens.push({ type: 'operator', start: pos, end: pos + 2 })
      pos += 2
      continue
    }
    const one = line[pos]
    const type = BRACKETS.has(one) ? 'bracket' : OPERATORS.has(one) ? 'operator' : 'punct'
    tokens.push({ type, start: pos, end: pos + 1 })
    pos += 1
  }

  return { tokens, state }
}

/**
 * Scan a string body starting just after an opening quote (or from the start of
 * a continuation line). A doubled `""` is an escaped quote, not a terminator.
 * @param {string} line - line text.
 * @param {number} from - index to start scanning at.
 * @returns {{ end: number, closed: boolean, contentStart: number, contentEnd: number }} the end index,
 *   whether the string closed on this line, and the bounds of the literal's content.
 */
function scanStringBody(line, from) {
  let pos = from
  while (pos < line.length) {
    if (line[pos] === '"') {
      if (line[pos + 1] === '"') {
        pos += 2
        continue
      }
      return { end: pos + 1, closed: true, contentStart: from, contentEnd: pos }
    }
    pos += 1
  }
  return { end: line.length, closed: false, contentStart: from, contentEnd: line.length }
}

/**
 * Emit the tokens covering one string literal.
 *
 * Non-query literals stay a single `string` token. A query literal is emitted as
 * a run of pieces: `string` for the gaps and `queryKeyword` for every query
 * keyword inside, so the editor can colour the query language without a second
 * lexer pass. Offsets always cover `[start, end)` exactly once.
 *
 * @param {Token[]} tokens - accumulator.
 * @param {string} line - line text.
 * @param {number} start - literal start (the opening quote, or 0 on a continuation line).
 * @param {number} end - literal end (past the closing quote).
 * @param {boolean} isQuery - whether this literal is a query.
 * @param {number} contentStart - content start index.
 * @param {number} contentEnd - content end index.
 */
function pushStringTokens(tokens, line, start, end, isQuery, contentStart, contentEnd) {
  if (!isQuery) {
    tokens.push({ type: 'string', start, end })
    return
  }
  const content = line.slice(contentStart, contentEnd)
  let cursor = start
  const pattern = /[\p{L}_][\p{L}\p{N}_]*/gu
  for (const match of content.matchAll(pattern)) {
    const wordStart = contentStart + match.index
    if (!QUERY_KEYWORDS.has(match[0].toLowerCase())) continue
    if (wordStart > cursor) tokens.push({ type: 'string', start: cursor, end: wordStart })
    tokens.push({ type: 'queryKeyword', start: wordStart, end: wordStart + match[0].length })
    cursor = wordStart + match[0].length
  }
  if (cursor < end) tokens.push({ type: 'string', start: cursor, end })
}

/**
 * Tokenize a whole document.
 * @param {string} text - full source.
 * @returns {Array<{ line: number, tokens: Token[], text: string }>} per-line tokens, 1-based line numbers.
 */
export function lexDocument(text) {
  const state = createLexerState()
  const lines = text.split(/\r\n|\n/)
  return lines.map((line, index) => {
    const result = lexLine(line, state)
    return { line: index + 1, tokens: result.tokens, text: line }
  })
}

/**
 * The line's code with comments removed and surrounding whitespace trimmed —
 * what the structural parsers (outline, directive scan) work on.
 * @param {{ tokens: Token[], text: string }} lexed - one {@link lexDocument} row.
 * @returns {string} significant text.
 */
export function significantText(lexed) {
  let out = ''
  let cursor = 0
  for (const token of lexed.tokens) {
    if (token.type === 'comment') {
      out += lexed.text.slice(cursor, token.start)
      cursor = token.end
    }
  }
  out += lexed.text.slice(cursor)
  return out.trim()
}
