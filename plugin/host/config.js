/**
 * Plugin configuration: codebase roots and the enforcement mode.
 *
 * Stored as JSON under `${DSH_HOME:-~/.dsh}/dsh-1c-explorer/config.json` so it
 * survives restarts without depending on the settings-service schema (which
 * would force a zod peer dependency). The browser half reads and patches it
 * through `/api/config`; the host half reads it on every tool call, so a change
 * takes effect immediately.
 *
 * @module dsh-1c-explorer/host/config
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import { ENFORCEMENT } from '../shared/bsl-context.js'
import { CODE_FONT_SIZE, normalizeCodeFontSize } from '../shared/ui-prefs.js'

/**
 * Syntax palettes the browser half can apply.
 *
 * `dsh` inherits the editor's shiki token colours, so it follows the app theme
 * (light/dark) without any override. The rest are fixed colour sets for people who
 * prefer a familiar editor look: ZCode (light), VS Code Light+ and VS Code Dark+.
 * Their colours are declared in `plugin/client/styles.js` as `--bslx-*` variables.
 */
export const PALETTES = ['dsh', 'zcode', 'vscode-light', 'vscode-dark']

/**
 * Identifiers of palettes removed in 0.7.1, mapped to their replacement.
 *
 * Accepting them keeps an older `config.json` usable: an unknown palette makes
 * `normalizeConfig` throw, and `loadConfig` then falls back to defaults — which
 * would silently drop the user's codebase roots along with the palette.
 */
export const LEGACY_PALETTES = { contrast: 'vscode-dark', light: 'vscode-light' }

/** Default configuration. */
export const DEFAULT_CONFIG = {
  /** Explicit codebase roots; empty means "derive from the session workspace". */
  roots: [],
  /** How strongly fragment edits are contained. */
  enforcement: ENFORCEMENT.strict,
  /** Syntax highlighting palette (`dsh` = follow the app theme). */
  palette: 'dsh',
  /** Code font size in CSS pixels; applied as the `--bslx-code-font-size` variable. */
  codeFontSize: CODE_FONT_SIZE.defaultValue,
}

/** Directory holding the plugin's own state. */
export function configDir() {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  return join(home, 'dsh-1c-explorer')
}

/** Path of the configuration file. */
export function configPath() {
  return join(configDir(), 'config.json')
}

/**
 * Validate and normalize one configuration object.
 * @param {unknown} raw - parsed JSON or a patch.
 * @returns {{ roots: string[], enforcement: 'strict' | 'soft', palette: string, codeFontSize: number }}
 *   normalized config.
 * @throws {Error} when a field has an unusable value.
 */
export function normalizeConfig(raw) {
  const value = raw !== null && typeof raw === 'object' ? raw : {}
  const roots = []
  if (value.roots !== undefined) {
    if (!Array.isArray(value.roots) || value.roots.some((root) => typeof root !== 'string' || root.trim() === '')) {
      throw new Error('1c-explorer: config.roots должен быть массивом непустых строк')
    }
    for (const root of value.roots) {
      const normalized = root.replace(/[/\\]+$/, '') || '/'
      if (!roots.includes(normalized)) roots.push(normalized)
    }
  }
  const enforcement = value.enforcement === undefined ? DEFAULT_CONFIG.enforcement : value.enforcement
  if (enforcement !== ENFORCEMENT.strict && enforcement !== ENFORCEMENT.soft) {
    throw new Error(`1c-explorer: config.enforcement должен быть "${ENFORCEMENT.strict}" или "${ENFORCEMENT.soft}"`)
  }
  const requested = value.palette === undefined ? DEFAULT_CONFIG.palette : value.palette
  const palette = typeof requested === 'string' ? LEGACY_PALETTES[requested] ?? requested : requested
  if (!PALETTES.includes(palette)) {
    throw new Error(`1c-explorer: config.palette должен быть одним из: ${PALETTES.join(', ')}`)
  }
  const codeFontSize = value.codeFontSize === undefined
    ? DEFAULT_CONFIG.codeFontSize
    : normalizeCodeFontSize(value.codeFontSize)
  return { roots, enforcement, palette, codeFontSize }
}

/**
 * Read the configuration, falling back to defaults for a missing or broken file.
 * @param {string} [path] - configuration path (tests pass a temp file).
 * @returns {{ roots: string[], enforcement: 'strict' | 'soft', palette: string, codeFontSize: number }} config.
 */
export function loadConfig(path = configPath()) {
  try {
    return normalizeConfig(JSON.parse(readFileSync(path, 'utf8')))
  } catch {
    return { ...DEFAULT_CONFIG, roots: [] }
  }
}

/**
 * Persist a configuration object, creating the directory on first use.
 * @param {object} config - configuration to store (normalized on the way in).
 * @param {string} [path] - configuration path (tests pass a temp file).
 * @returns {{ roots: string[], enforcement: 'strict' | 'soft', palette: string, codeFontSize: number }}
 *   what was written.
 */
export function saveConfig(config, path = configPath()) {
  const normalized = normalizeConfig(config)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(normalized, null, 2)}\n`, 'utf8')
  return normalized
}
