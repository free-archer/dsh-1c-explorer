/**
 * Right-panel (dsh-better-sidebar) variant of the 1C explorer.
 *
 * The tab reuses `ExplorerTab` in its compact `layout="sidebar"` mode and feeds
 * it the composer actions of the same Session through the composer bridge, so
 * «Чат» keeps working when the explorer is docked in the right panel instead of
 * the Conversation view strip.
 *
 * @module dsh-1c-explorer/client/SidebarTab
 */

import { useEffect, useState } from 'react'

import { ExplorerTab } from './ExplorerTab.jsx'
import { composerActions, dropComposerActions, putComposerActions, subscribeComposer } from './composer-bridge.js'

/**
 * Invisible probe registered in `conversation.composer.dock`: it records the
 * Session's composer actions and removes them when the composer unmounts.
 * @param {object} props - session-scoped slot props.
 * @param {string} props.sessionId - the Session whose composer is mounted.
 * @param {{ setDraft: Function, submit: Function }} [props.inputActions] - live composer actions.
 * @returns {null} renders nothing.
 */
export function ComposerBridge({ sessionId, inputActions }) {
  useEffect(() => {
    if (sessionId === undefined || inputActions === undefined) return undefined
    putComposerActions(sessionId, inputActions)
    return () => dropComposerActions(sessionId, inputActions)
  }, [sessionId, inputActions])
  return null
}

/**
 * The explorer as a right-panel tab.
 * @param {object} props - tab props from dsh-better-sidebar.
 * @param {string} props.sessionId - the Session the panel is opened for.
 * @param {boolean} [props.visible] - whether this tab is active and the panel is open.
 */
export function ExplorerSidebarTab({ sessionId, visible = true }) {
  const [actions, setActions] = useState(() => composerActions(sessionId))

  useEffect(() => {
    const sync = () => setActions(composerActions(sessionId))
    sync()
    return subscribeComposer(sessionId, sync)
  }, [sessionId])

  return <ExplorerTab sessionId={sessionId} inputActions={actions} layout={'sidebar'} visible={visible} />
}

/**
 * Tab icon: an object tree (the same glyph reads at 14–22 px).
 * @param {object} props - icon props.
 * @param {number} [props.size] - rendered edge length in px.
 */
export function ExplorerIcon({ size = 16 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox={'0 0 16 16'}
      fill={'none'}
      stroke={'currentColor'}
      strokeWidth={'1.25'}
      strokeLinecap={'round'}
      strokeLinejoin={'round'}
      aria-hidden={'true'}
      focusable={'false'}
    >
      <rect x={'1.25'} y={'1.25'} width={'5.5'} height={'4'} rx={'1'} />
      <rect x={'9.25'} y={'6.25'} width={'5.5'} height={'4'} rx={'1'} />
      <rect x={'9.25'} y={'11.5'} width={'5.5'} height={'3.25'} rx={'1'} />
      <path d={'M4 5.25v5.5a1 1 0 0 0 1 1h3.75'} />
    </svg>
  )
}
