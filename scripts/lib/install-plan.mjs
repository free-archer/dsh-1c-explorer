/**
 * Where the DSH desktop deployment lives, and how to drive its CLI — per platform.
 *
 * The install flow differs enough between the platforms that it is worth its own
 * pure module (no spawn, no fs calls: an `exists` predicate is injected, so the
 * whole thing is unit-testable on any OS):
 *
 *   - **Linux**: the deployment is `<install>/resources/app` and the CLI runs under
 *     the Electron binary with `ELECTRON_RUN_AS_NODE=1` (that is exactly how the
 *     desktop app spawns the server), with the bundled `pnpm` shim on PATH.
 *   - **macOS**: same idea, the Electron binary is `Contents/MacOS/<Product>`.
 *   - **Windows**: no Electron-as-node trick is needed — the deployment ships a real
 *     node at `resources/app/assets/dsh-node.exe`, and `assets/bin/pnpm.cmd` is the
 *     bundled package manager to put on PATH.
 *
 * Every path can be overridden with an environment variable, because the installer
 * location is a deployment detail, not a contract.
 *
 * @module dsh-1c-explorer/scripts/install-plan
 */

import { delimiter as hostDelimiter, dirname, join } from 'node:path'

/** Relative path of the DSH CLI entry inside a deployment. */
export const CLI_ENTRY = join('node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
/** Relative path of the package manager shipped with the desktop app. */
export const PNPM_ENTRY = join('node_modules', 'pnpm', 'bin', 'pnpm.cjs')
/** Directory with the bundled `pnpm` / `pnpm.cmd` shims. */
export const TOOL_DIR = join('assets', 'bin')

/**
 * Candidate `resources/app` directories, most likely first.
 * @param {string} platform - `process.platform` value.
 * @param {NodeJS.ProcessEnv} env - environment to read overrides and roots from.
 * @returns {string[]} candidate directories.
 */
export function appDirCandidates(platform, env = {}) {
  const explicit = (env.DSH_APP_DIR ?? '').trim()
  if (explicit !== '') return [explicit]
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA ?? ''
    const programFiles = env.PROGRAMFILES ?? 'C:\\Program Files'
    const candidates = []
    for (const root of [join(local, 'Programs'), local].filter((entry) => entry !== '')) {
      candidates.push(join(root, 'deepseek-harness-desktop', 'resources', 'app'))
      candidates.push(join(root, 'DeepSeek Harness', 'resources', 'app'))
      candidates.push(join(root, 'dsh-desktop', 'resources', 'app'))
    }
    candidates.push(join(programFiles, 'DeepSeek Harness', 'resources', 'app'))
    candidates.push(join(programFiles, 'deepseek-harness-desktop', 'resources', 'app'))
    return candidates
  }
  if (platform === 'darwin') {
    return [
      '/Applications/DeepSeek Harness.app/Contents/Resources/app',
      '/Applications/DeepSeek Harness Desktop.app/Contents/Resources/app',
      join(env.HOME ?? '', 'Applications', 'DeepSeek Harness.app', 'Contents', 'Resources', 'app'),
    ]
  }
  return [
    '/opt/DeepSeek Harness/resources/app',
    '/opt/deepseek-harness/resources/app',
    join(env.HOME ?? '', '.local', 'share', 'deepseek-harness', 'resources', 'app'),
  ]
}

/**
 * Pick the deployment directory that actually contains the CLI.
 * @param {object} options - resolution inputs.
 * @param {string} options.platform - `process.platform` value.
 * @param {NodeJS.ProcessEnv} [options.env] - environment.
 * @param {(path: string) => boolean} options.exists - existence predicate.
 * @returns {{ appDir: string, entry: string } | null} the resolved deployment, or null when none is found.
 */
export function resolveDeployment({ platform, env = {}, exists }) {
  for (const appDir of appDirCandidates(platform, env)) {
    if (appDir === '') continue
    const entry = join(appDir, CLI_ENTRY)
    if (exists(entry)) return { appDir, entry }
  }
  return null
}

/**
 * Node executable that runs the CLI, and whether it needs Electron-as-node.
 * @param {object} options - inputs.
 * @param {string} options.platform - platform.
 * @param {string} options.appDir - resolved `resources/app`.
 * @param {NodeJS.ProcessEnv} options.env - environment (may override the binary).
 * @returns {{ executable: string, electronAsNode: boolean, source: string }} the runner.
 */
export function resolveRunner({ platform, appDir, env = {} }) {
  const override = (env.DSH_DESKTOP_BINARY ?? '').trim()
  if (override !== '') return { executable: override, electronAsNode: platform !== 'win32', source: 'DSH_DESKTOP_BINARY' }

  if (platform === 'win32') {
    // Windows deployments ship a plain node — no Electron-as-node dance needed.
    return { executable: join(appDir, 'assets', 'dsh-node.exe'), electronAsNode: false, source: 'assets/dsh-node.exe' }
  }
  if (platform === 'darwin') {
    // <Product>.app/Contents/Resources/app → <Product>.app/Contents/MacOS/<Product>
    const contents = dirname(dirname(appDir))
    return { executable: join(contents, 'MacOS', 'DeepSeek Harness'), electronAsNode: true, source: 'Contents/MacOS' }
  }
  const installRoot = dirname(dirname(appDir))
  return { executable: join(installRoot, 'deepseek-harness'), electronAsNode: true, source: 'install root' }
}

/**
 * Full command plan for `dsh plugin --profile <profile> add|remove <target>`.
 * @param {object} options - inputs.
 * @param {string} options.platform - platform.
 * @param {string} options.appDir - resolved `resources/app`.
 * @param {string} options.entry - resolved CLI entry.
 * @param {NodeJS.ProcessEnv} [options.env] - base environment.
 * @param {'add'|'remove'} [options.action] - pnpm-style action forwarded to the CLI.
 * @param {string} options.target - package path or name.
 * @param {string} [options.profile] - profile name (default `web`).
 * @param {string} [options.delimiter] - PATH separator of the TARGET platform (`;` on Windows).
 * @returns {{ command: string, args: string[], env: NodeJS.ProcessEnv, cwd: string, runner: string }} the spawn plan.
 */
export function buildInstallPlan({
  platform,
  appDir,
  entry,
  env = {},
  action = 'add',
  target,
  profile = 'web',
  delimiter = platform === 'win32' ? ';' : hostDelimiter,
}) {
  const runner = resolveRunner({ platform, appDir, env })
  const toolDir = join(appDir, TOOL_DIR)
  const path = [toolDir, env.PATH ?? env.Path ?? ''].filter((part) => part !== '').join(delimiter)
  const childEnv = {
    ...env,
    PATH: path,
    DSH_DESKTOP_NODE_EXECUTABLE: runner.executable,
    DSH_DESKTOP_PNPM_CLI: join(appDir, PNPM_ENTRY),
    ...(runner.electronAsNode ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
  }
  return {
    command: runner.executable,
    args: [entry, 'plugin', '--profile', profile, action, target],
    env: childEnv,
    cwd: dirname(appDir),
    runner: runner.source,
  }
}

/**
 * Human-readable reason a plan cannot be built.
 * @param {string} platform - platform.
 * @returns {string} guidance for the operator.
 */
export function missingDeploymentHint(platform) {
  const paths = appDirCandidates(platform, {}).slice(0, 3).join('\n  ')
  return [
    'не найдена установка DSH (нет файла node_modules/@deepseek-ai/dsh/lib/bin.js).',
    'Проверенные каталоги:',
    `  ${paths}`,
    'Задайте каталог явно: DSH_APP_DIR="<...>/resources/app" (Windows: set DSH_APP_DIR=<...>\\resources\\app)',
  ].join('\n')
}
