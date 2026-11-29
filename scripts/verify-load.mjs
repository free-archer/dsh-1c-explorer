#!/usr/bin/env node
/**
 * Pre-flight check for installing this plugin into a DSH profile.
 *
 * Everything the DSH loader will look at, verified from the package alone:
 *   1. `package.json` declares `dsh.client.platform = "web"` and resolves
 *      `exports["./client"]` to a file that exists (client-modules requirement);
 *   2. the built bundle starts with `window.__ModuleLoader__.load` and registers
 *      the id that equals the package name (the loader entry name);
 *   3. `dsh.bundle.patch` points at an existing composition patch whose single
 *      `insert` row uses that same name (duplicate rows crash the loader);
 *   4. the host entry exports `name`, `inject` and `apply`.
 *
 * Exits non-zero with a readable reason when something would fail at boot, so the
 * install script and CI can gate on it. Run: `node scripts/verify-load.mjs`.
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const failures = []
const check = (label, condition, detail = '') => {
  console.log(`${condition ? '✓' : '✗'} ${label}${detail === '' ? '' : ` — ${detail}`}`)
  if (!condition) failures.push(label)
}

const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
check('имя пакета', typeof pkg.name === 'string' && pkg.name !== '', pkg.name)

// 1. Client declaration and bundle path.
const client = pkg.dsh?.client
check('dsh.client.platform = web', client?.platform === 'web', String(client?.platform))
const clientExport = typeof pkg.exports?.['./client'] === 'string'
  ? pkg.exports['./client']
  : pkg.exports?.['./client']?.default
check('exports["./client"] объявлен', typeof clientExport === 'string', String(clientExport))
const clientPath = clientExport === undefined ? '' : join(ROOT, clientExport)
check('клиентский бандл собран', existsSync(clientPath), clientPath)

// 2. Bundle format and id.
if (existsSync(clientPath)) {
  const bundle = readFileSync(clientPath, 'utf8')
  const match = /__ModuleLoader__\.load\(\{\s*id:\s*"([^"]+)"/.exec(bundle)
  check('бандл в формате __ModuleLoader__', match !== null)
  check('id бандла = имя пакета', match?.[1] === pkg.name, `${match?.[1]} vs ${pkg.name}`)
  const externals = [...bundle.matchAll(/require\("([^"]+)"\)/g)].map((entry) => entry[1])
  const unexpected = [...new Set(externals)].filter(
    (spec) => spec !== 'react' && spec !== 'react/jsx-runtime' && !spec.startsWith('@deepseek-ai/'),
  )
  check('в бандле нет внешних зависимостей вне таблицы платформы', unexpected.length === 0, unexpected.join(', ') || 'только платформа')
}

// 3. Composition patch.
const patchRel = pkg.dsh?.bundle?.patch
check('dsh.bundle.patch объявлен', typeof patchRel === 'string', String(patchRel))
const patchPath = patchRel === undefined ? '' : join(ROOT, patchRel)
check('файл патча существует', existsSync(patchPath), patchPath)
if (existsSync(patchPath)) {
  const patch = readFileSync(patchPath, 'utf8')
  const rows = [...patch.matchAll(/^\s*-\s*id:\s*(\S+)\s*$/gm)].map((entry) => entry[1])
  check('патч вставляет строку с именем пакета', rows.length === 1 && rows[0].replace(/['"]/g, '') === pkg.name, rows.join(', '))
}

// 4. Host entry.
const mainRel = typeof pkg.main === 'string' ? pkg.main : '.'
const mainPath = resolve(ROOT, mainRel)
check('main существует', existsSync(mainPath), mainPath)
if (existsSync(mainPath)) {
  // A bare absolute path is not a valid ESM specifier on Windows (`c:` scheme).
  const host = await import(pathToFileURL(mainPath).href)
  check('host экспортирует name', host.name === pkg.name, String(host.name))
  check('host объявляет inject', Array.isArray(host.inject) && host.inject.length > 0, (host.inject ?? []).join(', '))
  check('host экспортирует apply', typeof host.apply === 'function')
}

console.log('')
if (failures.length === 0) {
  console.log('плагин готов к установке: все проверки пройдены')
  process.exitCode = 0
} else {
  console.log(`не готов к установке, провалено: ${failures.length}`)
  process.exitCode = 1
}
