import assert from 'node:assert/strict'
import test from 'node:test'

/**
 * The panel rebuilds its editor when a remembered view is restored. These tests
 * pin the two editor helpers that make that restore faithful: the caret is part
 * of the reported selection, and re-applying a saved caret keeps the text and
 * the scroll offset (and never focuses the editor, so a chat switch does not
 * steal focus from the composer).
 *
 * They need devDependencies (`@codemirror/state`); a fresh handover archive
 * without `node_modules` SKIPS this suite instead of failing it.
 */
let currentSelection
let placeCaret
let restoreEditorPosition
let EditorState
let skipReason = null
try {
  ;({ EditorState } = await import('@codemirror/state'))
  ;({ currentSelection, placeCaret, restoreEditorPosition } = await import('../plugin/client/editor.js'))
} catch (error) {
  skipReason = `нужны devDependencies (npm install): ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`
}
const opts = skipReason === null ? {} : { skip: skipReason }

/**
 * The smallest stand-in for an EditorView: a real state, a scrollable box and a
 * `dispatch` that applies a transaction — exactly what the helpers touch.
 * @param {string} text - document text.
 */
function viewFor(text) {
  const view = {
    state: EditorState.create({ doc: text }),
    scrollDOM: { scrollTop: 0 },
    dispatch(spec) {
      this.state = this.state.update(spec).state
    },
  }
  return view
}

test('the selection reports the caret line and column', opts, () => {
  const view = viewFor('Первая\nВторая\nТретья')
  // A caret at "Третья" is line 3, column 0; a selection's head is the caret.
  view.dispatch({ selection: { anchor: 0, head: view.state.doc.line(3).from + 2 } })
  const selection = currentSelection(view)
  assert.deepEqual(selection.cursor, { line: 3, ch: 2 })
  assert.equal(selection.startLine, 1)
  assert.equal(selection.endLine, 3)
  assert.equal(selection.empty, false)
})

test('a collapsed caret at the end of a line keeps its column', opts, () => {
  const view = viewFor('Первая строка\nВторая')
  view.dispatch({ selection: { anchor: view.state.doc.line(2).from + 2 } })
  assert.deepEqual(currentSelection(view).cursor, { line: 2, ch: 2 })
})

test('restoring a position sets the caret and the scroll offset without touching the text', opts, () => {
  const view = viewFor('Первая\nВторая\nТретья')
  restoreEditorPosition(view, { cursor: { line: 2, ch: 3 }, scrollTop: 120 })
  const selection = currentSelection(view)
  assert.deepEqual(selection.cursor, { line: 2, ch: 3 })
  assert.equal(selection.empty, true)
  assert.equal(view.scrollDOM.scrollTop, 120)
  assert.equal(view.state.doc.toString(), 'Первая\nВторая\nТретья')
})

test('a position outside the document is clamped instead of throwing', opts, () => {
  const view = viewFor('Одна\nДве')
  restoreEditorPosition(view, { cursor: { line: 99, ch: 99 }, scrollTop: -5 })
  const selection = currentSelection(view)
  assert.equal(selection.cursor.line, 2)
  assert.equal(selection.cursor.ch, view.state.doc.line(2).length)
  assert.equal(view.scrollDOM.scrollTop, 0)
  // No cursor at all means the top of the file, not the end of the old one.
  restoreEditorPosition(view, {})
  assert.deepEqual(currentSelection(view).cursor, { line: 1, ch: 0 })
})

test('placeCaret lands on the definition line without selecting it', opts, () => {
  const view = viewFor('Первая\nВторая\nТретья')
  view.focus = () => {}
  // "Go to definition" puts the caret on the signature line: selecting it would
  // look like a deliberate fragment choice for the agent target.
  placeCaret(view, 2, 3)
  const selection = currentSelection(view)
  assert.deepEqual(selection.cursor, { line: 2, ch: 3 })
  assert.equal(selection.empty, true)
  assert.equal(selection.startLine, 2)
  assert.equal(selection.endLine, 2)
  // A line or column past the end of the module is clamped, not thrown.
  placeCaret(view, 99, 99)
  assert.equal(currentSelection(view).cursor.line, 3)
})
