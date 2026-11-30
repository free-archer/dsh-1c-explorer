import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { CSS } from '../plugin/client/styles.js'
import { DEFAULT_CONFIG, LEGACY_PALETTES, PALETTES, normalizeConfig } from '../plugin/host/config.js'

/**
 * Token colours every named palette must define. A missing variable would not
 * throw — the editor would silently fall back to the theme's shiki colour, and a
 * palette with one wrong-looking token is exactly the bug this guards.
 */
const TOKENS = [
  'comment', 'string', 'date', 'number', 'bracket', 'operator', 'keyword',
  'variable', 'annotation', 'preprocessor',
]

/** The declarations of one `[data-bslx-palette="…"]` block. */
function paletteBlock(palette) {
  const marker = `.bslx-root[data-bslx-palette="${palette}"] {`
  const start = CSS.indexOf(marker)
  assert.notEqual(start, -1, `палитра ${palette} объявлена в styles.js`)
  return CSS.slice(start + marker.length, CSS.indexOf('}', start))
}

test('every named palette defines every code token colour', () => {
  const named = PALETTES.filter((palette) => palette !== 'dsh')
  assert.deepEqual(named, ['zcode', 'vscode-light', 'vscode-dark'])
  for (const palette of named) {
    const block = paletteBlock(palette)
    for (const token of TOKENS) {
      assert.match(block, new RegExp(`--bslx-${token}:\\s*[^;]+;`), `${palette}: --bslx-${token}`)
    }
  }
  // `dsh` is the contract: it overrides nothing and follows the app theme.
  assert.equal(CSS.includes('[data-bslx-palette="dsh"]'), false)
})

test('the ZCode and VS Code palettes follow the agreed colour table', () => {
  const zcode = paletteBlock('zcode')
  assert.match(zcode, /--bslx-string:\s*#000000;/)
  assert.match(zcode, /--bslx-number:\s*#000000;/)
  assert.match(zcode, /--bslx-date:\s*#000000;/)
  assert.match(zcode, /--bslx-bracket:\s*#c62828;/)
  assert.match(zcode, /--bslx-operator:\s*#c05621;/)
  assert.match(zcode, /--bslx-keyword:\s*#14459c;/)
  // Variables keep the text colour.
  assert.match(zcode, /--bslx-variable:\s*var\(--dsw-alias-label-primary\);/)

  const light = paletteBlock('vscode-light')
  assert.match(light, /--bslx-keyword:\s*#0000ff;/)
  assert.match(light, /--bslx-variable:\s*#001080;/)
  assert.match(light, /--bslx-bracket:\s*#c62828;/)
  assert.match(light, /--bslx-operator:\s*#c05621;/)

  const dark = paletteBlock('vscode-dark')
  assert.match(dark, /--bslx-string:\s*#a5d6ff;/)
  assert.match(dark, /--bslx-number:\s*#79c0ff;/)
  assert.match(dark, /--bslx-date:\s*#79c0ff;/)
  assert.match(dark, /--bslx-bracket:\s*#ffa657;/)
  assert.match(dark, /--bslx-operator:\s*#ffa657;/)
  assert.match(dark, /--bslx-keyword:\s*#c586c0;/)
  assert.match(dark, /--bslx-variable:\s*#c9d1d9;/)
})

test('removed palette ids still load and map to their replacement', () => {
  assert.deepEqual(LEGACY_PALETTES, { contrast: 'vscode-dark', light: 'vscode-light' })
  for (const [legacy, replacement] of Object.entries(LEGACY_PALETTES)) {
    assert.equal(normalizeConfig({ palette: legacy }).palette, replacement)
  }
  // An unknown palette is still an error, not a silent fallback.
  assert.throws(() => normalizeConfig({ palette: 'solarized' }), /palette/)
  assert.equal(DEFAULT_CONFIG.codeFontSize, 12.5)
})

test('the editor only asks for token colours the palettes define', () => {
  const editor = readFileSync(new URL('../plugin/client/editor.js', import.meta.url), 'utf8')
  const referenced = new Set([...editor.matchAll(/--bslx-([a-z-]+)/g)].map((match) => match[1]))
  // `code-font-size` is a size, not a colour: it is defined by the tab root, and
  // every other variable must be one of the palette tokens.
  assert.ok(referenced.has('code-font-size'), 'editor читает размер шрифта из переменной')
  const colours = [...referenced].filter((name) => name !== 'code-font-size')
  assert.ok(colours.length >= TOKENS.length)
  for (const name of colours) {
    assert.ok(TOKENS.includes(name), `editor.js использует неизвестный токен --bslx-${name}`)
    for (const palette of PALETTES.filter((entry) => entry !== 'dsh')) {
      assert.match(paletteBlock(palette), new RegExp(`--bslx-${name}:`), `${palette}: --bslx-${name}`)
    }
  }
})
