/**
 * Back/forward history of definition jumps.
 *
 * "Go to definition" without a way back is a trap: a click moves the panel to
 * another module, and the file it left is gone from the screen. The history keeps
 * the last positions in memory only — the same rule as the editor target and the
 * panel view (D10/D26): a stale position restored after a reload is worse than no
 * position at all.
 *
 * A position is `{ root, path, line, ch }`; anything else is ignored, so a jump
 * from an empty panel cannot poison the stack.
 *
 * @module dsh-1c-explorer/client/navigation-history
 */

/** How many jumps are remembered in one direction. */
export const HISTORY_LIMIT = 50

/**
 * Whether a value is a usable position.
 * @param {unknown} value - candidate.
 * @returns {boolean} true for `{ path, line }` with a real line number.
 */
export function isPosition(value) {
  return value !== null
    && typeof value === 'object'
    && typeof value.path === 'string'
    && value.path !== ''
    && Number.isFinite(value.line)
    && value.line >= 1
}

/**
 * Create a two-stack history.
 *
 * @param {number} [limit] - maximum depth in each direction.
 * @returns {{
 *   push: (position: object | null) => void,
 *   back: (current: object | null) => object | null,
 *   forward: (current: object | null) => object | null,
 *   clear: () => void,
 * }} the history.
 */
export function createHistory(limit = HISTORY_LIMIT) {
  const width = Number.isFinite(limit) && limit >= 1 ? Math.floor(limit) : HISTORY_LIMIT
  /** Positions to return to, most recent last. */
  let back = []
  /** Positions undone by "back", most recent last. */
  let forward = []

  /** Push one position, keeping the stack bounded. */
  const remember = (stack, position) => {
    stack.push({ ...position })
    if (stack.length > width) stack.shift()
  }

  return {
    /** Remember where a jump started; a new jump forgets the forward path. */
    push(position) {
      if (!isPosition(position)) return
      remember(back, position)
      forward = []
    },
    /** Pop the previous position, remembering the current one for `forward`. */
    back(current) {
      const target = back.pop()
      if (target === undefined) return null
      if (isPosition(current)) remember(forward, current)
      return target
    },
    /** Pop a position undone by `back`. */
    forward(current) {
      const target = forward.pop()
      if (target === undefined) return null
      if (isPosition(current)) remember(back, current)
      return target
    },
    clear() {
      back = []
      forward = []
    },
  }
}
