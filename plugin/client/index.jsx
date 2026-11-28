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
import { ComposerBridge, ExplorerIcon, ExplorerSidebarTab } from './SidebarTab.jsx'
import { CSS } from './styles.js'

/** Client services this half needs before it activates. */
export const inject = ['slots']

/**
 * Register the stylesheet, the conversation-view tab, and — when
 * dsh-better-sidebar is installed — the same explorer as a right-panel tab.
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

  // The right-panel tab is not a Conversation view, so it has no `inputActions`
  // prop. This invisible dock entry lends it the composer of the same Session.
  ctx.effect(
    () =>
      ctx.slots.inject('conversation.composer.dock', () =>
        ctx.slots.register(
          {
            name: 'conversation.composer.dock',
            id: 'bsl-composer-bridge',
            order: 90,
          },
          (props) => <ComposerBridge sessionId={props.sessionId} inputActions={props.inputActions} />,
        ),
      ),
    'dsh-1c-explorer: composer bridge',
  )

  // Optional service: in profiles without dsh-better-sidebar this fiber simply
  // never activates, and the conversation-view tab keeps working on its own.
  ctx.inject(['betterSidebar'], (panelCtx) => {
    panelCtx.effect(
      () =>
        panelCtx.betterSidebar.registerTab({
          id: 'bsl-explorer',
          title: () => '1C Explorer',
          description: () => 'Дерево кодовой базы 1С: модули, поиск и оглавление методов',
          icon: (size) => <ExplorerIcon size={size} />,
          order: 30,
          single: true,
          component: ({ scope, visible }) => <ExplorerSidebarTab sessionId={scope.sessionId} visible={visible} />,
        }),
      'dsh-1c-explorer: right-panel tab',
    )
  })
}
