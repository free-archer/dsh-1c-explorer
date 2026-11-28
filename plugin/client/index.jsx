/**
 * dsh-1c-explorer — browser half entry.
 *
 * Registers the stylesheet, one `conversation.view` tab ("1C"), and — when
 * dsh-better-sidebar is installed — the same explorer as a tab in the right
 * panel. The Conversation tab gets the session id and the composer's
 * `inputActions` from its slot contract; the right-panel tab borrows the same
 * composer through an invisible `conversation.composer.dock` entry.
 *
 * Bundled by `scripts/build.mjs` into `lib/client.js` in the `__ModuleLoader__`
 * wire format DSH serves at `/plugins/dsh-1c-explorer/client.js`.
 *
 * @module dsh-1c-explorer/client
 */

import { ExplorerTab } from './ExplorerTab.jsx'
import { ExplorerRightPanelTab, RIGHT_PANEL_TAB_ID, rightPanelTabDefinition } from './RightPanelTab.jsx'
import { CSS } from './styles.js'

/** Client services this half needs before it activates. */
export const inject = ['slots']

/**
 * Register the stylesheet, the conversation-view tab, and the native right-panel
 * tab (a `sidebarRightTabs` type plus its `sidebar.right.pane.tab` body).
 * @param {import('@deepseek-ai/cordis').Context} ctx - client plugin context.
 */
export function apply(ctx) {
  ctx.effect(() => {
    if (typeof document === 'undefined') return () => {}
    const existing = document.querySelector('style[data-dsh-1c-explorer-css]')
    if (existing !== null) return () => {}
    const tag = document.createElement('style')
    tag.dataset.dsh1cExplorerCss = '1'
    tag.textContent = CSS
    document.head.appendChild(tag)
    return () => {
      tag.remove()
    }
  }, 'dsh-1c-explorer: stylesheet')

  ctx.effect(
    () =>
      ctx.slots.inject('conversation.view', () =>
        ctx.slots.register(
          {
            name: 'conversation.view',
            id: 'bsl-explorer',
            order: 5,
            label: () => '1C',
          },
          (props) => <ExplorerTab sessionId={props.sessionId} inputActions={props.inputActions} />,
        ),
      ),
    'dsh-1c-explorer: conversation view tab',
  )

  // Native right Sidebar: the static type (a guide capsule opens it) and the
  // tab body. Both seats are optional services of DSH itself; profiles without
  // the right Sidebar simply never activate them.
  ctx.inject(['sidebarRightTabs'], (panelCtx) => {
    panelCtx.effect(
      () => panelCtx.sidebarRightTabs.register(rightPanelTabDefinition()),
      'dsh-1c-explorer: right-panel type',
    )
  })

  ctx.effect(
    () =>
      ctx.slots.inject('sidebar.right.pane.tab', () =>
        ctx.slots.register(
          { name: 'sidebar.right.pane.tab', key: RIGHT_PANEL_TAB_ID },
          (props) => (
            <ExplorerRightPanelTab
              sessionId={props.sessionId}
              inputActions={props.inputActions}
              useTabInfo={props.useTabInfo}
            />
          ),
        ),
      ),
    'dsh-1c-explorer: right-panel body',
  )
}
