import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

/**
 * Bundle-level integration test: the built client artifact must be loadable in
 * the DSH wire format and must register exactly one conversation-view tab.
 *
 * The bundle is plain browser JS, so the test evaluates it against a stub
 * `window.__ModuleLoader__` and a stub `require` (the shell's module table). This
 * catches the failure modes that a browser-only check would find much later: a
 * wrong bundle id, a missing `apply` export, or a registration with the wrong
 * slot name.
 */
const BUNDLE = new URL('../lib/client.js', import.meta.url)
const PKG = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

/** Minimal React stand-in: only what apply-time code may touch. */
function reactStub() {
  return {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (initial) => [initial, () => {}],
    useEffect: () => {},
    useMemo: (factory) => factory(),
    useCallback: (fn) => fn,
    Fragment: 'fragment',
  }
}

test('client bundle registers the 1C tab under the package name', () => {
  const code = readFileSync(BUNDLE, 'utf8')
  assert.match(code, /^window\.__ModuleLoader__\.load\(/, 'бандл должен начинаться с регистрации в загрузчике')

  /** Registrations captured from the loader handshake. */
  const registrations = []
  let bundleId = null
  const windowStub = {
    __ModuleLoader__: {
      load: ({ id, factory }) => {
        bundleId = id
        const exports = factory((specifier) => {
          if (specifier === 'react' || specifier === 'react/jsx-runtime') return reactStub()
          throw new Error(`неожиданный внешний модуль: ${specifier}`)
        })
        registrations.push({ exports })
      },
    },
  }

  // eslint-disable-next-line no-new-func -- the bundle is browser code, not a module
  new Function('window', 'document', 'fetch', code)(windowStub, undefined, async () => new Response('{}'))

  assert.equal(bundleId, PKG.name, 'id бандла должен совпадать с именем пакета (имя строки в composition)')
  assert.equal(registrations.length, 1)

  const { exports } = registrations[0]
  assert.equal(typeof exports.apply, 'function')
  assert.deepEqual(exports.inject, ['slots'])

  /** Slot registrations captured from the plugin's own effect. */
  const tabs = []
  const ctx = {
    effect: (callback) => callback(),
    slots: {
      inject: (name, callback) => {
        assert.equal(name, 'conversation.view')
        return callback()
      },
      register: (meta, render) => {
        tabs.push({ meta, render })
        return () => {}
      },
    },
    get: () => undefined,
    on: () => () => {},
  }

  exports.apply(ctx)

  assert.equal(tabs.length, 1, 'ожидалась ровно одна вкладка')
  assert.equal(tabs[0].meta.name, 'conversation.view')
  assert.equal(tabs[0].meta.id, 'bsl-explorer')
  assert.equal(typeof tabs[0].meta.label, 'function')
  assert.equal(tabs[0].meta.label(), '1C')
  assert.equal(typeof tabs[0].render, 'function')
})
