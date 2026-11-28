#!/usr/bin/env node
/**
 * Install this plugin into a DSH profile (default: `web`) — Linux, macOS, Windows.
 *
 * Steps:
 *   1. build the client bundle (`scripts/build.mjs`);
 *   2. verify the package is loadable (`scripts/verify-load.mjs`);
 *   3. back the profile manifest up;
 *   4. run the DSH CLI's `plugin add` from the DESKTOP deployment, so `pnpm` is the
 *      bundled one — the plain `dsh` shim on PATH may point at a different (or
 *      broken) installation;
 *   5. check the result: the dependency in the profile manifest and the package in
 *      its `node_modules`.
 *
 * Platform differences live in `scripts/lib/install-plan.mjs`: Linux/macOS run the
 * CLI under the Electron binary with `ELECTRON_RUN_AS_NODE=1`, while a Windows
 * deployment ships a real node (`assets/dsh-node.exe`) plus `assets/bin/pnpm.cmd`.
 *
 * After a successful install the DSH app must be restarted: the client-modules
 * registry serves `/plugins/<id>/client.js` from the boot graph.
 *
 * Usage:
 *   node scripts/install.mjs [--dry-run] [--uninstall] [--target <spec>]
 *
 * `--target` installs something other than this checkout — typically a GitHub spec:
 *
 *   node scripts/install.mjs --target github:owner/dsh-1c-explorer
 *
 * A remote target skips the local build/verify steps (there is nothing local to
 * build): the published repository already carries the built `lib/client.js`.
 *
 * Env overrides: DSH_APP_DIR, DSH_DESKTOP_BINARY, DSH_PROFILE, DSH_HOME.
 */

import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildInstallPlan, missingDeploymentHint, resolveDeployment } from './lib/install-plan.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const PKG = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
const PLATFORM = process.platform
const PROFILE = process.env.DSH_PROFILE ?? 'web'
const DRY_RUN = process.argv.includes('--dry-run')
const ACTION = process.argv.includes('--uninstall') ? 'remove' : 'add'
/** `--target value` or `--target=value`; default is this checkout. */
function targetArgument() {
  const flagIndex = process.argv.findIndex((argument) => argument === '--target' || argument.startsWith('--target='))
  if (flagIndex === -1) return null
  const inline = process.argv[flagIndex].startsWith('--target=')
  const value = inline ? process.argv[flagIndex].slice('--target='.length) : process.argv[flagIndex + 1]
  return value !== undefined && value !== '' ? value : null
}
const SPEC = targetArgument()
const LOCAL = SPEC === null || SPEC === ROOT || SPEC === '.'
const TARGET = ACTION === 'remove' ? PKG.name : (SPEC ?? ROOT)
const profileDir = join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'profiles', PROFILE)

/** Print one shell-quoted command for copy/paste on this platform. */
function quote(value) {
  return PLATFORM === 'win32' ? `"${value}"` : `'${value.replace(/'/g, "'\\''")}'`
}

// ---- 1. locate the deployment -------------------------------------------------
const deployment = resolveDeployment({ platform: PLATFORM, env: process.env, exists: existsSync })
if (deployment === null) {
  console.error('[install] ' + missingDeploymentHint(PLATFORM))
  process.exit(1)
}
const plan = buildInstallPlan({
  platform: PLATFORM,
  appDir: deployment.appDir,
  entry: deployment.entry,
  env: process.env,
  action: ACTION,
  target: TARGET,
  profile: PROFILE,
})
for (const [label, path] of [
  ['deployment', deployment.appDir],
  ['CLI entry', deployment.entry],
  ['runner', `${plan.command} (${plan.runner})`],
  ['bundled pnpm', plan.env.DSH_DESKTOP_PNPM_CLI],
]) {
  console.log(`[install] ${label}: ${path}`)
}
if (!existsSync(plan.env.DSH_DESKTOP_PNPM_CLI)) {
  console.error(`[install] рядом с приложением нет бандл-pnpm: ${plan.env.DSH_DESKTOP_PNPM_CLI}`)
  console.error('[install] обновите настольное приложение DSH — в этой сборке нет pnpm для установки плагинов')
  process.exit(1)
}

// ---- 2. build + verify (local checkout only) ---------------------------------   --
if (!LOCAL) {
  console.log(`[install] удалённый источник ${TARGET}: локальная сборка и verify не нужны`)
}
if (ACTION === 'add' && LOCAL && !DRY_RUN) {
  console.log('[install] сборка клиентского бандла…')
  const build = spawnSync(process.execPath, [join(ROOT, 'scripts/build.mjs')], { stdio: 'inherit' })
  if (build.status !== 0) process.exit(build.status ?? 1)

  console.log('[install] проверка готовности к загрузке…')
  const verify = spawnSync(process.execPath, [join(ROOT, 'scripts/verify-load.mjs')], { stdio: 'inherit' })
  if (verify.status !== 0) {
    console.error('[install] проверка не пройдена — установка отменена')
    process.exit(verify.status ?? 1)
  }
}

// ---- 3. profile backup --------------------------------------------------------
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
const backups = []
if (ACTION === 'add' && !DRY_RUN && existsSync(profileDir)) {
  for (const name of ['package.json', 'pnpm-lock.yaml']) {
    const source = join(profileDir, name)
    if (!existsSync(source)) continue
    const target = `${source}.bak-${stamp}`
    try {
      copyFileSync(source, target)
      backups.push(target)
    } catch (error) {
      console.error(`[install] не удалось сделать резервную копию ${source}: ${error.message}`)
      process.exit(1)
    }
  }
  console.log(`[install] резервные копии профиля: ${backups.map((path) => path.slice(profileDir.length + 1)).join(', ') || 'нет файлов'}`)
}

// ---- 4. run the CLI ----------------------------------------------------------
console.log(`[install] dsh plugin --profile ${PROFILE} ${ACTION} ${TARGET}`)
console.log(`[install] команда: ${quote(plan.command)} ${plan.args.map(quote).join(' ')}`)
if (DRY_RUN) {
  console.log('[install] --dry-run: команда не выполнена')
  process.exit(0)
}

const child = spawn(plan.command, plan.args, { env: plan.env, stdio: 'inherit' })

child.on('error', (error) => {
  console.error(`[install] не удалось запустить ${plan.command}: ${error.message}`)
  console.error('[install] задайте исполняемый файл явно: DSH_DESKTOP_BINARY=<путь>')
  process.exit(1)
})

child.on('exit', (code) => {
  if (code !== 0) {
    console.error(`[install] ${ACTION === 'add' ? 'установка' : 'удаление'} не удалось (код ${code})`)
    process.exit(code ?? 1)
  }

  const profilePkg = join(profileDir, 'package.json')
  const installedDir = join(profileDir, 'node_modules', PKG.name)
  const declared = existsSync(profilePkg)
    ? JSON.parse(readFileSync(profilePkg, 'utf8'))?.dependencies?.[PKG.name]
    : undefined

  console.log('')
  console.log(`[install] профиль ${profileDir}`)
  console.log(`  зависимость: ${declared ?? 'нет'}`)
  console.log(`  каталог пакета: ${existsSync(installedDir) ? 'на месте' : 'отсутствует'}`)

  if (ACTION === 'remove') {
    console.log(declared === undefined && !existsSync(installedDir)
      ? '[install] удалено. Перезапустите приложение DSH.'
      : '[install] удаление не дало ожидаемого результата — проверьте профиль вручную')
    process.exitCode = declared === undefined && !existsSync(installedDir) ? 0 : 1
    return
  }

  if (declared === undefined || !existsSync(installedDir)) {
    console.error('[install] установка не дала ожидаемого результата — проверьте профиль вручную')
    process.exitCode = 1
    return
  }
  console.log('')
  console.log('[install] готово. Дальше:')
  console.log('  1. полностью закройте и снова откройте приложение DeepSeek Harness;')
  console.log('  2. в сессии появится вкладка «1C» рядом с «Chat».')
  console.log('')
  console.log('[install] откат: node scripts/install.mjs --uninstall')
  for (const backup of backups) console.log(`  или вернуть ${backup}`)
})
