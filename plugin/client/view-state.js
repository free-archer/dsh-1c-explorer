/**
 * Where the panel was last time: the open module, the expanded folders and the
 * cursor. Kept in memory only — nothing about a user's reading position is worth
 * writing to disk (the same reasoning as the ephemeral agent target, D10).
 *
 * The key is the codebase root, not the Session: the right panel is a tool the
 * user works in while switching between chats of the same workspace, so moving
 * to another chat must not close the module. Roots of another workspace never
 * match, and the panel starts fresh there instead of showing a path the host
 * would refuse.
 *
 * @module dsh-1c-explorer/client/view-state
 */

/** How many roots keep a remembered view; a long-lived page cannot grow forever. */
const MAX_VIEWS = 8

/** `scope::rootPath` → view. The scope keeps the tab and the right panel apart. */
const views = new Map()
/** Last view of each scope, to keep the panel continuous across chats. */
const lastByScope = new Map()

/**
 * Clamp a stored cursor into the shape the editor can use.
 * @param {unknown} value - whatever was stored (possibly nothing).
 * @returns {{ line: number, ch: number } | null} cursor or null.
 */
function cursorOf(value) {
  if (value === null || typeof value !== 'object') return null
  const line = Number.isFinite(value.line) ? Math.max(1, Math.trunc(value.line)) : 1
  const ch = Number.isFinite(value.ch) ? Math.max(0, Math.trunc(value.ch)) : 0
  return { line, ch }
}

/**
 * Remember one surface's view of one codebase root.
 *
 * Fields are normalized here, so the tab never has to defend against a malformed
 * record — and a draft is stored only as text, never written anywhere.
 *
 * @param {'tab' | 'sidebar'} scope - which surface the view belongs to.
 * @param {object | null} view - what the panel shows.
 * @param {string} view.rootPath - absolute root the paths are relative to.
 * @param {string[]} [view.expanded] - expanded folders, root-relative.
 * @param {string | null} [view.activePath] - open module, root-relative.
 * @param {{ line: number, ch: number } | null} [view.cursor] - caret position.
 * @param {number} [view.scrollTop] - editor scroll offset.
 * @param {'tree' | 'code'} [view.pane] - right panel pane on screen.
 * @param {boolean} [view.outlineOpen] - whether the methods column is shown.
 * @param {number} [view.outlineShare] - methods column share of the panel width.
 * @param {string | null} [view.draft] - unsaved editor text of an open module.
 * @param {string | null} [view.baseHash] - hash of the version the draft was typed over.
 */
export function rememberView(scope, view) {
  if (typeof scope !== 'string' || scope === '') return
  if (view === null || typeof view !== 'object') return
  const rootPath = view.rootPath
  if (typeof rootPath !== 'string' || rootPath === '') return
  const stored = {
    rootPath,
    expanded: Array.isArray(view.expanded)
      ? view.expanded.filter((path) => typeof path === 'string' && path !== '')
      : [],
    activePath: typeof view.activePath === 'string' ? view.activePath : null,
    cursor: cursorOf(view.cursor),
    scrollTop: Number.isFinite(view.scrollTop) ? Math.max(0, view.scrollTop) : 0,
    pane: view.pane === 'code' ? 'code' : 'tree',
    outlineOpen: view.outlineOpen === true,
    outlineShare: Number.isFinite(view.outlineShare) ? view.outlineShare : null,
    draft: typeof view.draft === 'string' ? view.draft : null,
    baseHash: typeof view.baseHash === 'string' ? view.baseHash : null,
  }
  const key = `${scope}::${rootPath}`
  views.delete(key)
  views.set(key, stored)
  lastByScope.set(scope, stored)
  while (views.size > MAX_VIEWS) views.delete(views.keys().next().value)
}

/**
 * The view this surface should show for any of the allowed roots.
 *
 * The last view wins while its root is still allowed — that is what keeps the
 * panel continuous when the next chat works in the same codebase. Otherwise a
 * remembered view of any allowed root is used (a chat that has never shown the
 * panel still opens the module of its workspace, if one was read before).
 *
 * @param {'tab' | 'sidebar'} scope - which surface asks.
 * @param {string[]} rootPaths - roots the current session allows.
 * @returns {object | null} the view to restore, or null for a fresh panel.
 */
export function pickView(scope, rootPaths) {
  const paths = Array.isArray(rootPaths) ? rootPaths.filter((path) => typeof path === 'string') : []
  if (typeof scope !== 'string' || paths.length === 0) return null
  const last = lastByScope.get(scope)
  if (last !== undefined && paths.includes(last.rootPath)) return last
  for (const path of paths) {
    const view = views.get(`${scope}::${path}`)
    if (view !== undefined) return view
  }
  return null
}

/**
 * Expanded folder paths of one root, without the `rootIndex::` prefix the tree
 * state uses. The index is not stable across sessions (the root list may be
 * reordered), the path is.
 *
 * @param {Set<string>} expanded - tree expansion keys.
 * @param {number} rootIndex - active root index those keys were built for.
 * @returns {string[]} folder paths relative to the root.
 */
export function expandedPaths(expanded, rootIndex) {
  if (!(expanded instanceof Set)) return []
  const prefix = `${rootIndex}::`
  const paths = []
  for (const key of expanded) {
    if (typeof key !== 'string' || !key.startsWith(prefix)) continue
    const path = key.slice(prefix.length)
    if (path !== '') paths.push(path)
  }
  return paths
}
