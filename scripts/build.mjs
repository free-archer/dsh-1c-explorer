/**
 * Build the dsh-1c-explorer client bundle.
 *
 * Produces `lib/client.js` in the exact wire format the DSH web shell expects:
 * a CJS factory handed to `window.__ModuleLoader__.load({ id, factory })`, with
 * platform modules resolved through the injected `require` (the shell's module
 * table) and everything else inlined. The bundle id MUST equal the package name,
 * because the loader entry name is the package name (`dsh.bundle.patch` row) and
 * the client-modules registry serves `exports["./client"]` for that id.
 *
 * esbuild is not a dependency of this package: it is resolved from the local
 * checkout, then from a DSH source checkout, then from a few common locations.
 * Override with `DSH_1C_EXPLORER_ESBUILD=/path/to/esbuild`.
 *
 * Usage: node scripts/build.mjs [--watch]
 */

import { createRequire } from 'node:module'
import { existsSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const PKG = JSON.parse(await import('node:fs/promises').then((fs) => fs.readFile(join(ROOT, 'package.json'), 'utf8')))
/** Bundle id — must equal the package name (loader entry name). */
const PLUGIN_ID = PKG.name

/**
 * Platform module table handed to the bundle's `require`. Keep aligned with the
 * DSH web shell's module table: anything listed here MUST exist there.
 */
const EXTERNALS = [
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
  'cordis',
  '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-web-react',
  '@deepseek-ai/dsh-client-ui-primitives',
  '@deepseek-ai/dsh-client-schema-form',
  '@deepseek-ai/dsh-client-runtime/client',
]

/** Candidate esbuild package.json locations, most specific first. */
function esbuildCandidates() {
  const list = []
  if (process.env.DSH_1C_EXPLORER_ESBUILD) {
    list.push(join(process.env.DSH_1C_EXPLORER_ESBUILD, 'package.json'))
  }
  list.push(join(ROOT, 'node_modules', 'esbuild', 'package.json'))
  const dshSource = process.env.DSH_SOURCE ?? join(homedir(), '.dsh/source/current')
  list.push(join(dshSource, 'node_modules', 'esbuild', 'package.json'))
  return list
}

/** Load esbuild from the first candidate that resolves. */
function loadEsbuild() {
  for (const candidate of esbuildCandidates()) {
    if (!existsSync(candidate)) continue
    const require = createRequire(candidate)
    return require('esbuild')
  }
  try {
    const require = createRequire(join(ROOT, 'package.json'))
    return require('esbuild')
  } catch {
    throw new Error(
      [
        'esbuild не найден.',
        'Поставьте его локально: npm install --no-save esbuild',
        'либо укажите путь: DSH_1C_EXPLORER_ESBUILD=/path/to/node_modules/esbuild node scripts/build.mjs',
      ].join('\n'),
    )
  }
}

const esbuild = loadEsbuild()

const banner = [
  `window.__ModuleLoader__.load({ id: ${JSON.stringify(PLUGIN_ID)}, factory: (require) => {`,
  'var module = { exports: {} }; var exports = module.exports;',
].join('\n')
const footer = 'return module.exports; } });'

const watch = process.argv.includes('--watch')

/** @type {import('esbuild').BuildOptions} */
const options = {
  entryPoints: [join(ROOT, 'plugin/client/index.jsx')],
  outfile: join(ROOT, 'lib/client.js'),
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: ['chrome110'],
  jsx: 'automatic',
  sourcemap: true,
  legalComments: 'none',
  external: EXTERNALS,
  loader: { '.css': 'text' },
  define: { 'process.env.NODE_ENV': '"production"' },
  banner: { js: banner },
  footer: { js: footer },
  logLevel: 'info',
}

mkdirSync(join(ROOT, 'lib'), { recursive: true })

if (watch) {
  const context = await esbuild.context(options)
  await context.watch()
  console.log(`[dsh-1c-explorer] watching ${join(ROOT, 'plugin/client')} → lib/client.js`)
} else {
  const result = await esbuild.build(options)
  if (result.errors.length > 0) process.exitCode = 1
  else console.log(`[dsh-1c-explorer] built lib/client.js (id: ${PLUGIN_ID})`)
}
