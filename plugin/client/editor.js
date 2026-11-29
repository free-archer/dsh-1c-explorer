/**
 * CodeMirror 6 integration: the 1C language over the shared lexer, a highlight
 * style built from the theme's shiki tokens, the git quick-diff marks and a thin
 * imperative wrapper the tab drives.
 *
 * Highlighting note: the lexer (`../shared/bsl-lexer.js`) is the single source of
 * truth — CodeMirror only renders what it classifies, so the editor and the host
 * tools can never disagree about what a comment, a string or a method keyword is.
 *
 * Editing note: the document is editable (the user saves with Ctrl+S or the
 * «Сохранить» button; the host writes the file through its path policy). The
 * quick diff — added/removed/changed lines against `HEAD` — arrives as a separate
 * state effect, so re-marking never rebuilds the editor or loses the cursor.
 *
 * @module dsh-1c-explorer/client/editor
 */

import { EditorState, RangeSet, StateEffect, StateField } from '@codemirror/state'
import {
  Decoration,
  EditorView,
  GutterMarker,
  drawSelection,
  gutter,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from '@codemirror/view'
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
  // `min-width: 100%` makes a line's background span the whole editor width, the
  // way the quick-diff highlight reads in VS Code; long lines still widen it.
  '.cm-content': { padding: '8px 0 40px', minWidth: '100%' },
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

/**
 * Quick-diff marks from the git comparison: line backgrounds for added and
 * rewritten lines, and a narrow gutter for lines that were removed.
 *
 * The pastel backgrounds are mixed from DSH status tokens with a low share, and
 * the text colour is deliberately NOT touched: a readable module beats a coloured
 * one, so only the background changes.
 */
export const diffMarksTheme = EditorView.theme({
  '.cm-line.bslx-diff-added': {
    backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 14%, transparent)',
    boxShadow: 'inset 2px 0 0 color-mix(in srgb, var(--dsw-alias-state-success-primary) 55%, transparent)',
  },
  '.cm-line.bslx-diff-modified': {
    backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-warn-primary) 15%, transparent)',
    boxShadow: 'inset 2px 0 0 color-mix(in srgb, var(--dsw-alias-state-warn-primary) 55%, transparent)',
  },
  '.cm-bslx-diff-gutter': {
    backgroundColor: 'var(--dsw-alias-bg-base)',
    width: '10px',
    minWidth: '10px',
    opacity: '1',
  },
  '.cm-bslx-diff-gutter .cm-gutterElement': { padding: '0', display: 'flex', justifyContent: 'center' },
  '.bslx-gmark-del': {
    width: '0',
    height: '0',
    marginTop: '5px',
    borderLeft: '5px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 85%, transparent)',
    borderTop: '4px solid transparent',
    borderBottom: '4px solid transparent',
    display: 'block',
  },
})

/**
 * Effect carrying a fresh set of quick-diff marks.
 *
 * @type {StateEffectType<{ added: number[], modified: number[], removedAt: Array<{ line: number, count: number }> }>}
 */
const setDiffMarks = StateEffect.define()

/** Gutter marker of one block of removed lines. */
class RemovedMarker extends GutterMarker {
  /** @param {number} count - how many lines disappeared here. */
  constructor(count) {
    super()
    this.count = count
  }

  /** @param {RemovedMarker} other - marker to compare with. */
  eq(other) {
    return other.count === this.count
  }

  toDOM() {
    const element = document.createElement('span')
    element.className = 'bslx-gmark-del'
    element.title = `В git-версии здесь удалено строк: ${this.count}`
    return element
  }
}

/**
 * Build the decorations and gutter marks for one document state.
 * @param {import('@codemirror/state').Text} doc - document.
 * @param {{ added?: number[], modified?: number[], removedAt?: Array<{ line: number, count: number }> }} marks - 1-based line numbers.
 */
function marksFor(doc, marks) {
  const lines = []
  const addLine = (lineNumber, className) => {
    const bounded = Math.max(1, Math.min(lineNumber, doc.lines))
    lines.push(Decoration.line({ class: className }).range(doc.line(bounded).from))
  }
  for (const line of marks.added ?? []) addLine(line, 'bslx-diff-added')
  for (const line of marks.modified ?? []) addLine(line, 'bslx-diff-modified')
  const gutters = []
  for (const gap of marks.removedAt ?? []) {
    const bounded = Math.max(1, Math.min(gap.line, doc.lines))
    gutters.push(new RemovedMarker(gap.count).range(doc.line(bounded).from))
  }
  lines.sort((left, right) => left.from - right.from)
  gutters.sort((left, right) => left.from - right.from)
  return { decorations: Decoration.set(lines, true), gutter: RangeSet.of(gutters, true) }
}

/** Marks state: line decorations plus the removed-lines gutter. */
const diffMarksField = StateField.define({
  create: () => ({ decorations: Decoration.none, gutter: RangeSet.empty }),
  update(value, transaction) {
    if (!transaction.docChanged) {
      for (const effect of transaction.effects) {
        if (effect.is(setDiffMarks)) return marksFor(transaction.state.doc, effect.value)
      }
      return value
    }
    // The text moved under the marks: follow it until the next recompute arrives.
    return {
      decorations: value.decorations.map(transaction.changes),
      gutter: value.gutter.map(transaction.changes),
    }
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
})

/** The narrow gutter left of the line numbers: removed-line markers only. */
const diffGutter = gutter({
  class: 'cm-bslx-diff-gutter',
  markers: (view) => view.state.field(diffMarksField, false)?.gutter ?? RangeSet.empty,
})

/**
 * Replace the quick-diff marks of an open editor.
 * @param {EditorView} view - editor view.
 * @param {{ added?: number[], modified?: number[], removedAt?: Array<{ line: number, count: number }> }} marks - marks to apply.
 */
export function applyDiffMarks(view, marks) {
  view.dispatch({ effects: setDiffMarks.of(marks) })
}

/** Fresh editor state for one document. */
function stateFor(handlers, text) {
  return EditorState.create({
    doc: text,
    extensions: [
      diffMarksField,
      diffGutter,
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
      diffMarksTheme,
      keymap.of([
        // Ctrl/Cmd+S saves the module. Claimed before the browser's own "save
        // page" binding, which would otherwise write the whole DSH page.
        {
          key: 'Mod-s',
          preventDefault: true,
          run: () => {
            handlers.onSave?.()
            return true
          },
        },
        ...defaultKeymap,
        ...historyKeymap,
        ...searchKeymap,
        ...foldKeymap,
      ]),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) handlers.onChange?.(update.state.doc.toString())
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
 * Describe the current selection as 1-based lines, plus the caret itself.
 *
 * The caret is what a rebuilt panel puts back: lines alone would land on the
 * start of the line, not where the user was typing.
 *
 * @param {EditorView} view - editor view.
 * @returns {{ startLine: number, endLine: number, empty: boolean, from: number, to: number, cursor: { line: number, ch: number } }} selection info.
 */
export function currentSelection(view) {
  const range = view.state.selection.main
  const text = view.state.doc
  const headLine = text.lineAt(range.head)
  return {
    startLine: text.lineAt(range.from).number,
    endLine: text.lineAt(range.to).number,
    empty: range.empty,
    from: range.from,
    to: range.to,
    cursor: { line: headLine.number, ch: range.head - headLine.from },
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
 * @param {(text: string) => void} [options.onChange] - the user typed: current text, `\n`-separated.
 * @param {(scrollTop: number) => void} [options.onScroll] - the editor scrolled to this offset.
 * @param {() => void} [options.onSave] - Ctrl/Cmd+S inside the editor.
 * @returns {EditorView} the view.
 */
export function createEditor({ parent, text, onSelection, onSelectionAnchor, onContextMenu, onChange, onScroll, onSave }) {
  const view = new EditorView({
    state: stateFor({ onSelection, onSelectionAnchor, onContextMenu, onChange, onScroll, onSave }, text),
    parent,
  })
  // Scrolling moves the selection without dispatching an update, so the floating
  // button has to follow the text rather than stay where it was measured. The
  // offset is reported for the same reason: a rebuilt panel returns to it.
  view.scrollDOM.addEventListener('scroll', () => {
    emitSelectionAnchor(view, onSelectionAnchor)
    onScroll?.(view.scrollDOM.scrollTop)
  }, { passive: true })
  return view
}

/**
 * Replace the text of an open editor without creating a new view.
 *
 * Used when the file changed on disk (the agent edited it, or the user chose
 * «перечитать»): the cursor and the marks of the old text would be meaningless,
 * so the state is rebuilt from scratch and the view is scrolled to the top.
 *
 * @param {EditorView} view - editor view.
 * @param {object} handlers - the same callbacks `createEditor` received.
 * @param {string} text - new document text.
 */
export function resetEditorText(view, handlers, text) {
  view.setState(stateFor(handlers, text))
  view.scrollDOM.scrollTop = 0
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

/**
 * Put the caret (and the scroll offset) back where a previous view left them.
 *
 * Deliberately does NOT focus the editor: the panel is rebuilt during a chat
 * switch, and stealing focus from the composer would be worse than showing the
 * caret without a blinking cursor. The offset is re-applied after the first
 * layout pass, because CodeMirror measures its content after construction and
 * that can reset a scroll set too early.
 *
 * @param {EditorView} view - editor view.
 * @param {{ cursor?: { line: number, ch: number } | null, scrollTop?: number }} [position] - saved caret and offset.
 */
export function restoreEditorPosition(view, { cursor = null, scrollTop = 0 } = {}) {
  const doc = view.state.doc
  const lineNumber = Math.max(1, Math.min(Number.isFinite(cursor?.line) ? cursor.line : 1, doc.lines))
  const line = doc.line(lineNumber)
  const ch = Math.max(0, Math.min(Number.isFinite(cursor?.ch) ? cursor.ch : 0, line.length))
  view.dispatch({ selection: { anchor: line.from + ch } })
  const top = Number.isFinite(scrollTop) ? Math.max(0, scrollTop) : 0
  view.scrollDOM.scrollTop = top
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      if (view.dom?.isConnected !== false) view.scrollDOM.scrollTop = top
    })
  }
}
