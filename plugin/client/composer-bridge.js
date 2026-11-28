/**
 * Composer bridge for the right-panel tab.
 *
 * The `conversation.view` tab receives the composer's `inputActions` through its
 * slot props. The right-panel tab (registered in dsh-better-sidebar) lives in
 * another surface, so it gets no such prop — but the same Session composer is
 * still the only place a prompt can be delivered to.
 *
 * A session-scoped slot inside the Conversation (`conversation.composer.dock`)
 * inherits `sessionId` and `inputActions` as standard props. `ComposerBridge`
 * renders nothing there and only records the actions; the right-panel tab then
 * addresses the composer of its own Session. Registrations are reference
 * counted by the action object, so a remount or a plugin reload cannot leave a
 * stale action set behind.
 *
 * @module dsh-1c-explorer/client/composer-bridge
 */

/** Live `inputActions` per Session id. */
const actionsBySession = new Map()
/** Change listeners per Session id, used by the right-panel tab's React state. */
const listenersBySession = new Map()

/** Notify every listener of one Session. */
function emit(sessionId) {
  const listeners = listenersBySession.get(sessionId)
  if (listeners === undefined) return
  for (const listener of listeners) listener()
}

/**
 * Publish the composer actions of one Session.
 * @param {string} sessionId - the Session the composer belongs to.
 * @param {{ setDraft: Function, submit: Function }} actions - live composer actions.
 */
export function putComposerActions(sessionId, actions) {
  if (sessionId === undefined || sessionId === null || actions === undefined || actions === null) return
  actionsBySession.set(sessionId, actions)
  emit(sessionId)
}

/**
 * Retract the published actions of one Session, unless they were already
 * replaced by a newer mount.
 * @param {string} sessionId - the Session the composer belongs to.
 * @param {{ setDraft: Function, submit: Function }} [actions] - the exact object to retract.
 */
export function dropComposerActions(sessionId, actions) {
  if (sessionId === undefined || sessionId === null) return
  const current = actionsBySession.get(sessionId)
  if (current === undefined) return
  if (actions !== undefined && current !== actions) return
  actionsBySession.delete(sessionId)
  emit(sessionId)
}

/**
 * Read the composer actions of one Session.
 * @param {string} sessionId - the Session to read.
 * @returns {{ setDraft: Function, submit: Function } | undefined} the actions, when a composer is mounted.
 */
export function composerActions(sessionId) {
  if (sessionId === undefined || sessionId === null) return undefined
  return actionsBySession.get(sessionId)
}

/**
 * Subscribe to the composer actions of one Session.
 * @param {string} sessionId - the Session to follow.
 * @param {Function} listener - called whenever the published actions change.
 * @returns {Function} disposer.
 */
export function subscribeComposer(sessionId, listener) {
  if (sessionId === undefined || sessionId === null) return () => {}
  const listeners = listenersBySession.get(sessionId) ?? new Set()
  listeners.add(listener)
  listenersBySession.set(sessionId, listeners)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) listenersBySession.delete(sessionId)
  }
}
