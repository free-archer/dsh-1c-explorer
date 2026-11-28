/**
 * Line diff for the explorer's "what did the agent change" panel.
 *
 * Deliberately not a minimal-edit diff: the panel only needs to answer "which
 * lines changed and where", and after the agent edits a fragment the changed
 * block is what matters. Common prefix/suffix trimming gives that in O(n) for
 * any file size, where a full LCS would cost seconds on a 5 000-line module.
 *
 * @module dsh-1c-explorer/shared/bsl-diff
 */

/** How many changed lines one hunk renders before it is truncated. */
const HUNK_RENDER_LIMIT = 400

/**
 * Split text into lines without a trailing empty element for a final newline.
 * @param {string} text - document text.
 * @returns {string[]} lines.
 */
function toLines(text) {
  const lines = text.split(/\r\n|\n/)
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  return lines
}

/**
 * Compare two versions of a module.
 * @param {string} before - text the user is looking at.
 * @param {string} after - freshly read text.
 * @returns {{ changed: boolean, hunks: Array<{ startLine: number, removed: string[], added: string[], truncated: boolean }>, addedCount: number, removedCount: number }} the change summary; `startLine` is 1-based in `before`.
 */
export function lineDiff(before, after) {
  if (before === after) return { changed: false, hunks: [], addedCount: 0, removedCount: 0 }
  const beforeLines = toLines(before)
  const afterLines = toLines(after)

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

  const removed = beforeLines.slice(prefix, beforeLines.length - suffix)
  const added = afterLines.slice(prefix, afterLines.length - suffix)
  const truncated = removed.length > HUNK_RENDER_LIMIT || added.length > HUNK_RENDER_LIMIT
  return {
    changed: removed.length > 0 || added.length > 0,
    hunks: truncated
      ? [{ startLine: prefix + 1, removed: removed.slice(0, HUNK_RENDER_LIMIT), added: added.slice(0, HUNK_RENDER_LIMIT), truncated: true }]
      : [{ startLine: prefix + 1, removed, added, truncated: false }],
    addedCount: added.length,
    removedCount: removed.length,
  }
}
