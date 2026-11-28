import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'

import {
  appDirCandidates,
  buildInstallPlan,
  missingDeploymentHint,
  resolveDeployment,
  resolveRunner,
} from '../scripts/lib/install-plan.mjs'

/** Predicate that "finds" only the paths listed. */
const only = (...paths) => (candidate) => paths.includes(candidate)

// Composed with the same join() chain the implementation uses: on a non-Windows
// host this yields mixed separators, which is exactly what the resolver produces.
const WIN_ENV = { LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local', PROGRAMFILES: 'C:\\Program Files', Path: 'C:\\Windows\\system32' }
const WIN_APP = join(WIN_ENV.LOCALAPPDATA, 'Programs', 'deepseek-harness-desktop', 'resources', 'app')
const WIN_ENTRY = join(WIN_APP, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')

test('windows candidates cover Local Programs and Program Files', () => {
  const candidates = appDirCandidates('win32', WIN_ENV)
  assert.ok(candidates.includes(join('C:\\Users\\dev\\AppData\\Local', 'Programs', 'deepseek-harness-desktop', 'resources', 'app')))
  assert.ok(candidates.includes(join('C:\\Program Files', 'DeepSeek Harness', 'resources', 'app')))
  assert.equal(appDirCandidates('win32', { ...WIN_ENV, DSH_APP_DIR: 'D:\\dsh\\resources\\app' }).length, 1)
})

test('linux and macOS candidates are absolute and overridable', () => {
  assert.ok(appDirCandidates('linux', {}).includes('/opt/DeepSeek Harness/resources/app'))
  assert.ok(appDirCandidates('darwin', {}).includes('/Applications/DeepSeek Harness.app/Contents/Resources/app'))
  assert.deepEqual(appDirCandidates('linux', { DSH_APP_DIR: '/srv/dsh/resources/app' }), ['/srv/dsh/resources/app'])
})

test('deployment resolution picks the directory that actually has the CLI', () => {
  const missing = resolveDeployment({ platform: 'win32', env: WIN_ENV, exists: only() })
  assert.equal(missing, null)

  const found = resolveDeployment({ platform: 'win32', env: WIN_ENV, exists: only(WIN_ENTRY) })
  assert.deepEqual(found, { appDir: WIN_APP, entry: WIN_ENTRY })

  const explicit = resolveDeployment({
    platform: 'linux',
    env: { DSH_APP_DIR: '/srv/dsh/resources/app' },
    exists: only(join('/srv/dsh/resources/app', 'node_modules/@deepseek-ai/dsh/lib/bin.js')),
  })
  assert.equal(explicit?.appDir, '/srv/dsh/resources/app')

  assert.match(missingDeploymentHint('win32'), /DSH_APP_DIR/)
})

test('windows runs the bundled node, no Electron-as-node trick', () => {
  const plan = buildInstallPlan({
    platform: 'win32',
    appDir: WIN_APP,
    entry: WIN_ENTRY,
    env: WIN_ENV,
    target: 'C:\\work\\dsh-1c-explorer',
  })
  assert.equal(plan.command, join(WIN_APP, 'assets', 'dsh-node.exe'))
  assert.equal(plan.env.ELECTRON_RUN_AS_NODE, undefined)
  assert.equal(plan.env.DSH_DESKTOP_NODE_EXECUTABLE, join(WIN_APP, 'assets', 'dsh-node.exe'))
  assert.equal(plan.env.DSH_DESKTOP_PNPM_CLI, join(WIN_APP, 'node_modules', 'pnpm', 'bin', 'pnpm.cjs'))
  assert.ok(plan.env.PATH.startsWith(join(WIN_APP, 'assets', 'bin')))
  assert.deepEqual(plan.args, [WIN_ENTRY, 'plugin', '--profile', 'web', 'add', 'C:\\work\\dsh-1c-explorer'])
})

test('windows PATH uses a semicolon even when built on another OS', () => {
  const plan = buildInstallPlan({
    platform: 'win32',
    appDir: WIN_APP,
    entry: WIN_ENTRY,
    env: WIN_ENV,
    target: 'C:\\work\\plugin',
    delimiter: ';',
  })
  assert.match(plan.env.PATH, /;C:\\Windows\\system32$/)
})

test('linux and macOS run the Electron binary as node', () => {
  const linux = buildInstallPlan({
    platform: 'linux',
    appDir: '/opt/DeepSeek Harness/resources/app',
    entry: '/opt/DeepSeek Harness/resources/app/node_modules/@deepseek-ai/dsh/lib/bin.js',
    env: { PATH: '/usr/bin' },
    target: '/work/plugin',
  })
  assert.equal(linux.command, join('/opt/DeepSeek Harness', 'deepseek-harness'))
  assert.equal(linux.env.ELECTRON_RUN_AS_NODE, '1')

  const mac = buildInstallPlan({
    platform: 'darwin',
    appDir: '/Applications/DeepSeek Harness.app/Contents/Resources/app',
    entry: '/Applications/DeepSeek Harness.app/Contents/Resources/app/node_modules/@deepseek-ai/dsh/lib/bin.js',
    env: { PATH: '/usr/bin' },
    target: '/work/plugin',
  })
  assert.equal(mac.command, join('/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness'))
  assert.equal(mac.env.ELECTRON_RUN_AS_NODE, '1')

  const overridden = resolveRunner({
    platform: 'linux',
    appDir: '/opt/x/resources/app',
    env: { DSH_DESKTOP_BINARY: '/custom/electron' },
  })
  assert.equal(overridden.executable, '/custom/electron')
})

test('remove action forwards the package name instead of the path', () => {
  const plan = buildInstallPlan({
    platform: 'linux',
    appDir: '/opt/DeepSeek Harness/resources/app',
    entry: '/opt/DeepSeek Harness/resources/app/node_modules/@deepseek-ai/dsh/lib/bin.js',
    action: 'remove',
    target: 'dsh-1c-explorer',
  })
  assert.deepEqual(plan.args.slice(-3), ['web', 'remove', 'dsh-1c-explorer'])
})
