/**
 * Right-panel variant of the 1C explorer.
 *
 * The panel is DSH's native right Sidebar (`@deepseek-ai/dsh-client-ui-sidebar-right`),
 * which accepts a tab type in two stages — a static definition for
 * `ctx.sidebarRightTabs` and a body under `sidebar.right.pane.tab` keyed by the
 * definition id. The body is a session-scoped slot, so it receives `sessionId`
 * and the composer's `inputActions` from the framework: no bridge, and «Чат»
 * works exactly as in the conversation-view tab.
 *
 * @module dsh-1c-explorer/client/RightPanelTab
 */

import { ExplorerTab } from './ExplorerTab.jsx'

/** This implementation's identity in the tab system; also the body's slot key. */
export const RIGHT_PANEL_TAB_ID = 'dsh-1c-explorer'
/** The tab kind the guide capsule opens (a page type: no resource patterns). */
export const RIGHT_PANEL_TAB_KIND = '1c-explorer'

/** Chip text and guide capsule copy. */
const TITLE = () => '1C Explorer'
const DESCRIPTION = () => 'Дерево кодовой базы 1С: модули, поиск по коду и оглавление методов'

/**
 * The static tab type: what the right Sidebar registers once and routes by kind.
 * @returns {object} the `ctx.sidebarRightTabs.register` argument.
 */
export function rightPanelTabDefinition() {
  return {
    id: RIGHT_PANEL_TAB_ID,
    kind: RIGHT_PANEL_TAB_KIND,
    // Another package's type; the band only matters when a resource is claimed,
    // and a page type claims none.
    priority: 'extension',
    title: TITLE,
    guide: [{
      id: 'explorer',
      order: 30,
      title: TITLE,
      description: DESCRIPTION,
      icon: ExplorerIcon,
    }],
  }
}

/**
 * One tab body in the right panel.
 * @param {object} props - session-scoped slot props.
 * @param {string} props.sessionId - the Session the panel belongs to.
 * @param {{ setDraft: Function, submit: Function }} [props.inputActions] - composer actions.
 * @param {Function} props.useTabInfo - framework hook: `() => ({ tab, panel, sidebar })`.
 */
export function ExplorerRightPanelTab({ sessionId, inputActions, useTabInfo }) {
  const { tab } = useTabInfo()
  return (
    <ExplorerTab
      sessionId={sessionId}
      inputActions={inputActions}
      layout={'sidebar'}
      visible={tab.visible !== false}
    />
  )
}

/**
 * Guide capsule glyph (the same object-tree mark the tab strip shows).
 * @param {object} props - icon props from the sidebar kit.
 * @param {number} [props.size] - rendered edge length in px.
 * @param {string} [props.className] - class from the kit's icon slot.
 */
export function ExplorerIcon({ size = 14, className }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox={'0 0 16 16'}
      className={className}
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
