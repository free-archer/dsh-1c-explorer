/**
 * CodeMirror 6 integration: the 1C language over the shared lexer, a highlight
 * style built from the theme's shiki tokens, and a thin imperative wrapper the
 * tab drives.
 *
 * Highlighting note: the lexer (`../shared/bsl-lexer.js`) is the single source of
 * truth — CodeMirror only renders what it classifies, so the editor and the host
 * tools can never disagree about what a comment, a string or a method keyword is.
 *
 * @module dsh-1c-explorer/client/editor
 */

import { EditorState } from '@codemirror/state'
import { EditorView, drawSelection, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view'
import {
  HighlightStyle,
  StreamLanguage,
  bracketMatching,
  codeFolding,
  foldGutter,
  foldKeymap,
  foldService,
  indentOnInput,
  syntaxHighlighting,
} from '@codemirror/language'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search'
import { tags } from '@lezer/highlight'

import { lexLine } from '../shared/bsl-lexer.js'
import { foldRangeFor, parseOutline } from '../shared/bsl-outline.js'

/** Keywords that open/close a routine get the "control" colour. */
const ROUTINE_KEYWORDS = /^(процедура|функция|конецпроцедуры|конецфункции|procedure|function|endprocedure|endfunction)$/iu

/** Lexer token type → highlighting tag name (resolved by `@lezer/highlight`). */
const TOKEN_TAG = {
  comment: 'lineComment',
  string: 'string',
  queryKeyword: 'keyword',
  date: 'atom',
  number: 'number',
  keyword: 'keyword',
  operatorKeyword: 'operatorKeyword',
  annotation: 'annotation',
  preprocessor: 'meta',
  punct: 'punctuation',
  identifier: null,
}

/**
 * The 1C stream language: one line of tokens from the shared lexer per line of
 * the document, with the multi-line string state carried in the CM state object.
 */
export const bslLanguage = StreamLanguage.define({
  name: 'bsl',
  startState: () => ({ lex: { inString: false }, tokens: null, index: 0 }),
  copyState: (state) => ({ lex: { ...state.lex }, tokens: state.tokens, index: state.index }),
  token(stream, state) {
    if (stream.sol() || state.tokens === null) {
      const result = lexLine(stream.string, state.lex)
      state.tokens = result.tokens
      state.lex = result.state
      state.index = 0
    }
    const tokens = state.tokens
    while (state.index < tokens.length && tokens[state.index].end <= stream.pos) state.index += 1
    const token = tokens[state.index]
    if (token === undefined) {
      if (stream.pos < stream.string.length) stream.pos = stream.string.length
      return null
    }
    if (stream.pos < token.start) {
      stream.pos = token.start
      return null
    }
    stream.pos = token.end
    if (token.type === 'keyword' && ROUTINE_KEYWORDS.test(stream.string.slice(token.start, token.end))) {
      return 'controlKeyword'
    }
    return TOKEN_TAG[token.type] ?? null
  },
})

/**
 * Colours resolve through the plugin's own `--bslx-*` variables, which fall back
 * to the theme's shiki tokens.
 *
 * That indirection is what makes palettes selectable: the default (`dsh`) defines
 * no `--bslx-*` values at all, so the editor follows the app theme (light/dark)
 * exactly as the rest of the shell; a named palette overrides the variables on the
 * tab root and nothing else changes.
 */
export const bslHighlightStyle = HighlightStyle.define([
  { tag: tags.lineComment, color: 'var(--bslx-comment, var(--shiki-token-comment, #7d8590))', fontStyle: 'italic' },
  { tag: tags.comment, color: 'var(--bslx-comment, var(--shiki-token-comment, #7d8590))', fontStyle: 'italic' },
  { tag: tags.string, color: 'var(--bslx-string, var(--shiki-token-string, #a5d6a7))' },
  { tag: tags.atom, color: 'var(--bslx-date, var(--shiki-token-string-expression, #c3a6ff))' },
  { tag: tags.number, color: 'var(--bslx-number, var(--shiki-token-constant, #f0a45d))' },
  { tag: tags.keyword, color: 'var(--bslx-keyword, var(--shiki-token-keyword, #ff7b9c))' },
  { tag: tags.controlKeyword, color: 'var(--bslx-keyword, var(--shiki-token-keyword, #ff7b9c))', fontWeight: '600' },
  { tag: tags.operatorKeyword, color: 'var(--bslx-keyword, var(--shiki-token-keyword, #ff7b9c))' },
  { tag: tags.annotation, color: 'var(--bslx-annotation, var(--shiki-token-parameter, #7cc7ff))' },
  { tag: tags.meta, color: 'var(--bslx-preprocessor, var(--shiki-token-keyword, #ff7b9c))', fontStyle: 'italic' },
  { tag: tags.punctuation, color: 'var(--bslx-punct, var(--shiki-token-punctuation, #a0a6b1))' },
])

/**
 * Outline cache keyed by the immutable document object, so folding a gutter does
 * not re-parse the module on every frame.
 */
const outlineCache = new WeakMap()

/** Parsed outline of the document currently in `state`. */
function outlineOf(state) {
  const key = state.doc
  let outline = outlineCache.get(key)
  if (outline === undefined) {
    outline = parseOutline(key.toString())
    outlineCache.set(key, outline)
  }
  return outline
}

/**
 * Folding for 1C structure: an `#Область` closes at its `#КонецОбласти`, and a
 * method signature (or its annotation block) closes at its terminator line.
 */
const bslFoldService = foldService.of((state, lineStart) => {
  const line = state.doc.lineAt(lineStart)
  const range = foldRangeFor(outlineOf(state), line.number)
  if (range === null) return null
  const bounded = Math.min(range.endLine, state.doc.lines)
  return { from: line.to, to: state.doc.line(bounded).from }
})

/** Editor chrome, expressed with DSH alias tokens (light/dark follow the app). */
const theme = EditorView.theme({
  '&': {
    height: '100%',
    fontSize: '12.5px',
    backgroundColor: 'var(--dsw-alias-bg-base)',
    color: 'var(--dsw-alias-label-primary)',
  },
  '.cm-scroller': { fontFamily: 'var(--dsw-font-family-mono, monospace)', lineHeight: '1.5' },
  '.cm-content': { padding: '8px 0 40px' },
  '.cm-gutters': {
    backgroundColor: 'var(--dsw-alias-bg-base)',
    color: 'var(--dsw-alias-label-secondary)',
    border: 'none',
    opacity: '.65',
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--dsw-alias-label-primary) 6%, transparent)' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--dsw-alias-label-primary)' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': {
    backgroundColor: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 28%, transparent)',
  },
  '.cm-selectionMatch': { backgroundColor: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 18%, transparent)' },
})

/** Fresh editor state for one document. */
function stateFor(handlers, text) {
  return EditorState.create({
    doc: text,
    extensions: [
      lineNumbers(),
      history(),
      drawSelection(),
      highlightActiveLine(),
      highlightActiveLineGutter(),
      highlightSelectionMatches(),
      bracketMatching(),
      indentOnInput(),
      codeFolding(),
      foldGutter({ openText: '▾', closedText: '▸' }),
      bslFoldService,
      bslLanguage,
      syntaxHighlighting(bslHighlightStyle),
      theme,
      keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, ...foldKeymap]),
      EditorView.updateListener.of((update) => {
        if (!update.selectionSet && !update.docChanged) return
        handlers.onSelection?.(currentSelection(update.view))
        emitSelectionAnchor(update.view, handlers.onSelectionAnchor)
      }),
      EditorView.domEventHandlers({
        contextmenu: (event, view) => {
          // A right-click on a live selection belongs to the explorer (ask the agent
          // about this fragment); elsewhere the browser menu is left alone.
          if (view.state.selection.main.empty) return false
          event.preventDefault()
          handlers.onContextMenu?.({ x: event.clientX, y: event.clientY })
          return true
        },
      }),
    ],
  })
}

/**
 * Report where a live selection ends, in viewport coordinates, so the tab can
 * float its "ask the agent" button next to it. An empty selection reports null.
 *
 * @param {EditorView} view - editor view.
 * @param {((anchor: { left: number, top: number, bottom: number } | null) => void) | undefined} onAnchor - sink.
 */
export function emitSelectionAnchor(view, onAnchor) {
  if (onAnchor === undefined) return
  const range = view.state.selection.main
  if (range.empty) {
    onAnchor(null)
    return
  }
  const coords = view.coordsAtPos(range.to)
  onAnchor(coords === null ? null : { left: coords.left, top: coords.top, bottom: coords.bottom })
}

/**
 * Describe the current selection as 1-based lines.
 * @param {EditorView} view - editor view.
 * @returns {{ startLine: number, endLine: number, empty: boolean, from: number, to: number }} selection info.
 */
export function currentSelection(view) {
  const range = view.state.selection.main
  const text = view.state.doc
  return {
    startLine: text.lineAt(range.from).number,
    endLine: text.lineAt(range.to).number,
    empty: range.empty,
    from: range.from,
    to: range.to,
  }
}

/**
 * Create the editor for one file.
 *
 * @param {object} options - editor options.
 * @param {HTMLElement} options.parent - host element.
 * @param {string} options.text - document text.
 * @param {(selection: { startLine: number, endLine: number, empty: boolean, from: number, to: number }) => void} [options.onSelection] - selection callback.
 * @param {(anchor: { left: number, top: number, bottom: number } | null) => void} [options.onSelectionAnchor] - selection position callback (viewport coordinates).
 * @param {(at: { x: number, y: number }) => void} [options.onContextMenu] - right-click on a live selection.
 * @returns {EditorView} the view.
 */
export function createEditor({ parent, text, onSelection, onSelectionAnchor, onContextMenu }) {
  const view = new EditorView({
    state: stateFor({ onSelection, onSelectionAnchor, onContextMenu }, text),
    parent,
  })
  // Scrolling moves the selection without dispatching an update, so the floating
  // button has to follow the text rather than stay where it was measured.
  view.scrollDOM.addEventListener('scroll', () => emitSelectionAnchor(view, onSelectionAnchor), { passive: true })
  return view
}

/**
 * Select a line range and reveal it.
 * @param {EditorView} view - editor view.
 * @param {number} startLine - first line, 1-based.
 * @param {number} endLine - last line, 1-based.
 */
export function selectLines(view, startLine, endLine) {
  const doc = view.state.doc
  const from = doc.line(Math.min(startLine, doc.lines)).from
  const to = doc.line(Math.min(endLine, doc.lines)).to
  view.dispatch({
    selection: { anchor: from, head: to },
    effects: EditorView.scrollIntoView(from, { y: 'center' }),
  })
  view.focus()
}
