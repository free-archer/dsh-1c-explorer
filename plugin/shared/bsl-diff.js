/**
 * Line diff for the explorer: the "what did the agent change" panel and the git
 * review surfaces (quick-diff line marks in the editor and the side-by-side
 * comparison window).
 *
 * Two algorithms live here on purpose:
 *
 *  - {@link lineDiff} — common prefix/suffix trimming only. Cheap and exact for
 *    the case it was written for: the agent rewrote one fragment, so the changed
 *    block is all that differs. Used by the "файл изменился" flow.
 *  - {@link diffLines} — a patience diff (common prefix/suffix, unique-line
 *    anchors, LIS, recursion). Whole-file comparisons against `HEAD` have edits
 *    scattered over the module, and trimming alone would paint everything
 *    between the first and the last edit as changed.
 *
 * Everything is a pure function over text, so numbering and pairing are testable
 * without a browser.
 *
 * @module dsh-1c-explorer/shared/bsl-diff
 */

/** How many changed lines one hunk renders before it is truncated. */
const HUNK_RENDER_LIMIT = 400

/** Files above this line count are compared coarsely instead of by anchors. */
const ANCHOR_DIFF_MAX_LINES = 40000
/**
 * Region size below which the in-between part is compared exactly (LCS) instead
 * of being reported as one changed block. Repeated lines — `КонецЕсли`,
 * `КонецПроцедуры`, blank lines — are never unique, so a module full of them
 * would otherwise lose the lines both versions share.
 */
const LCS_MAX_CELLS = 400000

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
 * Split text into lines for diffing: an empty text has NO lines (so a brand-new
 * file reads as "every line added" instead of "line 1 modified").
 * @param {string} text - document text.
 * @returns {string[]} lines.
 */
function diffLinesOf(text) {
  if (text === '') return []
  return toLines(text)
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

/**
 * Longest increasing subsequence of `(index, value)` pairs, by value.
 * @param {Array<[number, number]>} pairs - candidate anchors, ascending by index.
 * @returns {Array<[number, number]>} the anchors that may be kept together.
 */
function longestIncreasing(pairs) {
  if (pairs.length === 0) return []
  const tails = []
  const previous = new Array(pairs.length).fill(-1)
  for (let index = 0; index < pairs.length; index += 1) {
    const value = pairs[index][1]
    let low = 0
    let high = tails.length
    while (low < high) {
      const mid = (low + high) >> 1
      if (pairs[tails[mid]][1] < value) low = mid + 1
      else high = mid
    }
    if (low > 0) previous[index] = tails[low - 1]
    tails[low] = index
  }
  const result = []
  let cursor = tails[tails.length - 1]
  while (cursor !== -1) {
    result.push(pairs[cursor])
    cursor = previous[cursor]
  }
  return result.reverse()
}

/**
 * Exact longest-common-subsequence matching for one small region.
 *
 * Patience anchors are computed from unique lines only; a region with none (the
 * same `КонецПроцедуры` twice on both sides) still usually shares lines. The
 * dynamic program is bounded by {@link LCS_MAX_CELLS}, so it only runs on the
 * small stretches between anchors.
 *
 * @param {string[]} before - old lines.
 * @param {string[]} after - new lines.
 * @param {number} beforeFrom - first old index (inclusive).
 * @param {number} beforeTo - last old index (exclusive).
 * @param {number} afterFrom - first new index (inclusive).
 * @param {number} afterTo - last new index (exclusive).
 * @param {Array<[number, number]>} pairs - matched line pairs sink.
 */
function lcsMatches(before, after, beforeFrom, beforeTo, afterFrom, afterTo, pairs) {
  const rows = beforeTo - beforeFrom
  const columns = afterTo - afterFrom
  if (rows <= 0 || columns <= 0 || rows * columns > LCS_MAX_CELLS) return
  const width = columns + 1
  const table = new Uint32Array((rows + 1) * width)
  for (let row = rows - 1; row >= 0; row -= 1) {
    for (let column = columns - 1; column >= 0; column -= 1) {
      table[row * width + column] = before[beforeFrom + row] === after[afterFrom + column]
        ? table[(row + 1) * width + column + 1] + 1
        : Math.max(table[(row + 1) * width + column], table[row * width + column + 1])
    }
  }
  let row = 0
  let column = 0
  while (row < rows && column < columns) {
    if (before[beforeFrom + row] === after[afterFrom + column]) {
      pairs.push([beforeFrom + row, afterFrom + column])
      row += 1
      column += 1
    } else if (table[(row + 1) * width + column] >= table[row * width + column + 1]) {
      row += 1
    } else {
      column += 1
    }
  }
}

/**
 * Anchored (patience) line matching: recursively keep lines that occur exactly
 * once on each side and grow monotonically. Regions without such anchors fall
 * back to an exact match when they are small enough, so repeated 1C keywords do
 * not turn into removals and re-additions. Everything else stays a change block —
 * which is exactly how a code diff reads.
 *
 * @param {string[]} before - old lines.
 * @param {string[]} after - new lines.
 * @param {number} beforeFrom - first old index (inclusive).
 * @param {number} beforeTo - last old index (exclusive).
 * @param {number} afterFrom - first new index (inclusive).
 * @param {number} afterTo - last new index (exclusive).
 * @param {Array<[number, number]>} pairs - matched line pairs sink.
 * @param {number} [depth] - recursion guard.
 */
function anchorMatches(before, after, beforeFrom, beforeTo, afterFrom, afterTo, pairs, depth = 0) {
  while (beforeFrom < beforeTo && afterFrom < afterTo && before[beforeFrom] === after[afterFrom]) {
    pairs.push([beforeFrom, afterFrom])
    beforeFrom += 1
    afterFrom += 1
  }
  while (beforeTo > beforeFrom && afterTo > afterFrom && before[beforeTo - 1] === after[afterTo - 1]) {
    beforeTo -= 1
    afterTo -= 1
    pairs.push([beforeTo, afterTo])
  }
  if (beforeFrom >= beforeTo || afterFrom >= afterTo) return
  if (depth > 64) return

  const beforeCount = new Map()
  for (let index = beforeFrom; index < beforeTo; index += 1) {
    beforeCount.set(before[index], (beforeCount.get(before[index]) ?? 0) + 1)
  }
  const afterCount = new Map()
  const afterIndex = new Map()
  for (let index = afterFrom; index < afterTo; index += 1) {
    afterCount.set(after[index], (afterCount.get(after[index]) ?? 0) + 1)
    afterIndex.set(after[index], index)
  }

  const candidates = []
  for (let index = beforeFrom; index < beforeTo; index += 1) {
    const line = before[index]
    if (beforeCount.get(line) !== 1 || afterCount.get(line) !== 1) continue
    candidates.push([index, afterIndex.get(line)])
  }
  if (candidates.length === 0) {
    lcsMatches(before, after, beforeFrom, beforeTo, afterFrom, afterTo, pairs)
    return
  }

  const anchors = longestIncreasing(candidates)
  let oldCursor = beforeFrom
  let newCursor = afterFrom
  for (const [oldIndex, newIndex] of anchors) {
    anchorMatches(before, after, oldCursor, oldIndex, newCursor, newIndex, pairs, depth + 1)
    pairs.push([oldIndex, newIndex])
    oldCursor = oldIndex + 1
    newCursor = newIndex + 1
  }
  anchorMatches(before, after, oldCursor, beforeTo, newCursor, afterTo, pairs, depth + 1)
}

/**
 * Raw line operations between two texts, in reading order (a change block lists
 * deletions before insertions, as a unified diff does).
 *
 * @param {string[]} before - old lines.
 * @param {string[]} after - new lines.
 * @returns {Array<{ k: ' ' | '-' | '+', oldNo: number | null, newNo: number | null, text: string }>} operations with 1-based numbers.
 */
export function lineOps(before, after) {
  const pairs = []
  if (before.length + after.length <= ANCHOR_DIFF_MAX_LINES) {
    anchorMatches(before, after, 0, before.length, 0, after.length, pairs)
  }
  pairs.sort((left, right) => left[0] - right[0] || left[1] - right[1])

  const ops = []
  let oldCursor = 0
  let newCursor = 0
  for (const [oldIndex, newIndex] of pairs) {
    while (oldCursor < oldIndex) {
      ops.push({ k: '-', oldNo: oldCursor + 1, newNo: null, text: before[oldCursor] })
      oldCursor += 1
    }
    while (newCursor < newIndex) {
      ops.push({ k: '+', oldNo: null, newNo: newCursor + 1, text: after[newCursor] })
      newCursor += 1
    }
    ops.push({ k: ' ', oldNo: oldIndex + 1, newNo: newIndex + 1, text: before[oldIndex] })
    oldCursor = oldIndex + 1
    newCursor = newIndex + 1
  }
  while (oldCursor < before.length) {
    ops.push({ k: '-', oldNo: oldCursor + 1, newNo: null, text: before[oldCursor] })
    oldCursor += 1
  }
  while (newCursor < after.length) {
    ops.push({ k: '+', oldNo: null, newNo: newCursor + 1, text: after[newCursor] })
    newCursor += 1
  }
  return ops
}

/**
 * Group raw operations into unified-diff hunks with surrounding context.
 *
 * @param {Array<{ k: ' ' | '-' | '+', oldNo: number | null, newNo: number | null, text: string }>} ops - operations.
 * @param {number} [context] - unchanged lines kept around each change block.
 * @returns {Array<{ oldStart: number, oldLines: number, newStart: number, newLines: number, lines: Array<{ k: ' ' | '-' | '+', oldNo: number | null, newNo: number | null, text: string }> }>} hunks.
 */
export function toHunks(ops, context = 4) {
  const hunks = []
  let cursor = 0
  while (cursor < ops.length) {
    while (cursor < ops.length && ops[cursor].k === ' ') cursor += 1
    if (cursor >= ops.length) break
    const start = cursor
    let lastChange = cursor
    let scan = cursor
    while (scan < ops.length) {
      if (ops[scan].k !== ' ') {
        lastChange = scan
        scan += 1
        continue
      }
      let run = scan
      while (run < ops.length && ops[run].k === ' ') run += 1
      if (run === ops.length || run - scan > 2 * context) break
      scan = run
    }
    const from = Math.max(0, start - context)
    const to = Math.min(ops.length, lastChange + 1 + context)
    const lines = ops.slice(from, to)
    let oldStart = 0
    let newStart = 0
    for (const line of lines) {
      if (line.oldNo !== null && oldStart === 0) oldStart = line.oldNo
      if (line.newNo !== null && newStart === 0) newStart = line.newNo
    }
    const oldLines = lines.filter((line) => line.oldNo !== null).length
    const newLines = lines.filter((line) => line.newNo !== null).length
    hunks.push({
      oldStart: oldStart === 0 ? 1 : oldStart,
      oldLines,
      newStart: newStart === 0 ? 1 : newStart,
      newLines,
      lines,
    })
    cursor = Math.max(to, lastChange + 1)
  }
  return hunks
}

/**
 * Whole-file comparison for the git review surfaces.
 *
 * @param {string} before - old text (usually the `HEAD` version; `''` for a new file).
 * @param {string} after - new text (the working copy).
 * @param {object} [options] - comparison options.
 * @param {number} [options.context] - unchanged lines around each change block (default 4).
 * @returns {{ changed: boolean, hunks: ReturnType<typeof toHunks>, addedCount: number, removedCount: number }} the change summary.
 */
export function diffLines(before, after, { context = 4 } = {}) {
  if (before === after) return { changed: false, hunks: [], addedCount: 0, removedCount: 0 }
  const ops = lineOps(diffLinesOf(before), diffLinesOf(after))
  let addedCount = 0
  let removedCount = 0
  for (const op of ops) {
    if (op.k === '+') addedCount += 1
    else if (op.k === '-') removedCount += 1
  }
  return {
    changed: addedCount > 0 || removedCount > 0,
    hunks: toHunks(ops, context),
    addedCount,
    removedCount,
  }
}

/**
 * Line marks for the editor's gutter and line backgrounds.
 *
 * `@`-numbers are 1-based lines of the NEW text:
 *   - `added` — line exists only in the new text;
 *   - `modified` — line was rewritten (paired with a removed line);
 *   - `removedAt` — a block of removed lines that no longer exists, anchored
 *     BEFORE `line` (`count` is how many lines disappeared).
 *
 * @param {ReturnType<typeof toHunks>} hunks - hunks of {@link diffLines}.
 * @returns {{ added: number[], modified: number[], removedAt: Array<{ line: number, count: number }> }} marks.
 */
export function lineMarks(hunks) {
  const added = []
  const modified = []
  const removedAt = []
  for (const hunk of hunks) {
    let lastNew = hunk.newStart - 1
    let index = 0
    while (index < hunk.lines.length) {
      const line = hunk.lines[index]
      if (line.k === ' ') {
        lastNew = line.newNo ?? lastNew
        index += 1
        continue
      }
      const minus = []
      const plus = []
      while (index < hunk.lines.length && hunk.lines[index].k !== ' ') {
        if (hunk.lines[index].k === '-') minus.push(hunk.lines[index])
        else plus.push(hunk.lines[index])
        index += 1
      }
      const paired = Math.min(minus.length, plus.length)
      for (let position = 0; position < plus.length; position += 1) {
        const newNo = plus[position].newNo
        if (newNo === null) continue
        if (position < paired) modified.push(newNo)
        else added.push(newNo)
        lastNew = newNo
      }
      // Deletions with no replacement line, and the tail of a block that removed
      // more lines than it added, have no line of their own in the new text: the
      // mark goes to the gap right after the last surviving line of the block.
      if (minus.length > plus.length) {
        removedAt.push({ line: lastNew + 1, count: minus.length - plus.length })
      }
    }
  }
  return { added, modified, removedAt }
}

/**
 * Aligned rows for the side-by-side comparison window: a removed line and the
 * line that replaced it share one row, so the user reads them next to each other
 * instead of two separate lists.
 *
 * @param {ReturnType<typeof toHunks>} hunks - hunks of {@link diffLines}.
 * @returns {Array<{ kind: 'hunk' | 'ctx' | 'chg' | 'del' | 'add', text?: string, oldNo?: number | null, newNo?: number | null, oldText?: string, newText?: string }>} rows.
 */
export function diffRows(hunks) {
  const rows = []
  for (const hunk of hunks) {
    rows.push({
      kind: 'hunk',
      text: `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
    })
    let index = 0
    while (index < hunk.lines.length) {
      const line = hunk.lines[index]
      if (line.k === ' ') {
        rows.push({ kind: 'ctx', oldNo: line.oldNo, newNo: line.newNo, oldText: line.text, newText: line.text })
        index += 1
        continue
      }
      const minus = []
      const plus = []
      while (index < hunk.lines.length && hunk.lines[index].k !== ' ') {
        if (hunk.lines[index].k === '-') minus.push(hunk.lines[index])
        else plus.push(hunk.lines[index])
        index += 1
      }
      const count = Math.max(minus.length, plus.length)
      for (let position = 0; position < count; position += 1) {
        const oldLine = minus[position]
        const newLine = plus[position]
        rows.push({
          kind: oldLine !== undefined && newLine !== undefined ? 'chg' : oldLine !== undefined ? 'del' : 'add',
          oldNo: oldLine === undefined ? null : oldLine.oldNo,
          newNo: newLine === undefined ? null : newLine.newNo,
          oldText: oldLine === undefined ? '' : oldLine.text,
          newText: newLine === undefined ? '' : newLine.text,
        })
      }
    }
  }
  return rows
}
