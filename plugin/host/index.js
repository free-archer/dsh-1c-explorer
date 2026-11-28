/**
 * dsh-1c-explorer — host half.
 *
 * A 1C (BSL) code explorer for DeepSeek Harness. This half owns everything
 * privileged:
 *
 *   - the JSON API behind `/dsh-1c-explorer/api` (tree, file, outline, search,
 *     config, focus) with one path-confinement boundary (`paths.js`);
 *   - the `bsl_*` tools (`outline`, `read`, `find`, and the guarded `edit`);
 *   - the "editor target" system-prompt section, so short replies address the
 *     fragment the user is looking at;
 *   - the persisted plugin config (codebase roots + enforcement mode).
 *
 * Enforcement modes (SPEC §5.4): `strict` registers `bsl_edit`, which physically
 * cannot write outside the target fragment; `soft` keeps only the read tools and
 * leaves edits to the built-in `edit` tool, with the boundaries stated in the
 * prompt protocol.
 *
 * @module dsh-1c-explorer
 */

import { existsSync } from 'node:fs'

import { createHandler } from './api.js'
import { rootsFor } from './codebase.js'
import { configPath, loadConfig, normalizeConfig, saveConfig } from './config.js'
import { createFocusStore, renderFocus } from './focus.js'
import { createTools } from './tools.js'
import { ENFORCEMENT } from '../shared/bsl-context.js'

/** Cordis plugin name (also the loader entry name and the client bundle id). */
export const name = 'dsh-1c-explorer'
/** Hard dependencies: the HTTP carrier plus the two registries this plugin feeds. */
export const inject = ['webServer', 'tools', 'systemPrompt']

/** Public mount point of this plugin's JSON API. */
export const API_PREFIX = '/dsh-1c-explorer/api'

/**
 * Effective configuration: the saved file wins, the composition config seeds the
 * defaults on first boot.
 * @param {object} compositionConfig - the `config` field of the plugin row.
 * @returns {{ roots: string[], enforcement: 'strict' | 'soft' }} effective config.
 */
export function resolveConfig(compositionConfig = {}) {
  const saved = loadConfig()
  if (existsSync(configPath())) return saved
  return normalizeConfig({
    roots: compositionConfig?.roots ?? [],
    enforcement: compositionConfig?.enforcement ?? saved.enforcement,
  })
}

/**
 * Mount the plugin.
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {{ roots?: string[], enforcement?: 'strict' | 'soft' }} [compositionConfig] - plugin row config.
 */
export function apply(ctx, compositionConfig = {}) {
  const state = {
    config: resolveConfig(compositionConfig),
    focus: createFocusStore(),
  }

  /** Session workspace, when the id names a live agent. */
  const sessionCwdOf = (sessionId) => {
    if (typeof sessionId !== 'string' || sessionId === '') return undefined
    const agent = ctx.get('agents')?.get?.(sessionId)
    return agent?.session?.header?.cwd
  }

  /** Tool definitions; `bsl_edit` is registered only in strict mode. */
  const tools = createTools({ getConfig: () => state.config })
  const editTool = tools.find((tool) => tool.name === 'bsl_edit')
  const readTools = tools.filter((tool) => tool.name !== 'bsl_edit')

  /** Register/unregister the guarded writer as the enforcement mode changes. */
  let disposeEdit = null
  const syncEnforcement = () => {
    const wantsEdit = state.config.enforcement === ENFORCEMENT.strict
    if (wantsEdit && disposeEdit === null) {
      disposeEdit = ctx.tools.register(editTool)
    } else if (!wantsEdit && disposeEdit !== null) {
      disposeEdit()
      disposeEdit = null
    }
  }

  for (const tool of readTools) {
    ctx.effect(() => ctx.tools.register(tool), `dsh-1c-explorer: ${tool.name} tool`)
  }

  ctx.effect(() => {
    syncEnforcement()
    return () => {
      disposeEdit?.()
      disposeEdit = null
    }
  }, 'dsh-1c-explorer: bsl_edit tool')

  // The editor target, rendered into every model step of the addressing session.
  ctx.effect(
    () =>
      ctx.systemPrompt.context({
        name: '1c-explorer:target',
        order: 60,
        text: (context) => {
          const record = state.focus.get(context?.agent?.session?.id)
          return renderFocus(record, state.config.enforcement)
        },
      }),
    'dsh-1c-explorer: editor target section',
  )

  const handler = createHandler({
    getConfig: () => state.config,
    getRoots: (sessionId) => rootsFor(sessionCwdOf(sessionId), state.config),
    updateConfig: (patch) => {
      state.config = saveConfig({ ...state.config, ...patch })
      syncEnforcement()
      return state.config
    },
    focus: state.focus,
  })

  ctx.effect(
    () => ctx.webServer.register({ kind: 'prefix', path: API_PREFIX, handler }),
    'dsh-1c-explorer: json api route',
  )

  ctx.logger?.debug?.('dsh-1c-explorer: roots %o, enforcement %s', state.config.roots, state.config.enforcement)
}
