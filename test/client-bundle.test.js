import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

/**
 * Bundle-level integration test: the built client artifact must be loadable in
 * the DSH wire format, must register exactly one conversation-view tab, and must
 * contribute one tab type to DSH's native right Sidebar together with its body.
 *
 * The bundle is plain browser JS, so the test evaluates it against a stub
 * `window.__ModuleLoader__` and a stub `require` (the shell's module table). This
 * catches the failure modes that a browser-only check would find much later: a
 * wrong bundle id, a missing `apply` export, a registration with the wrong slot
 * name, or a right-panel type whose id and body key drifted apart.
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

test('client bundle registers the 1C tab and the native right-panel type + body', () => {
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

  /** Slot registrations captured from the plugin's own effects. */
  const slots = []
  /** Right-panel tab types captured from the native sidebar registry. */
  const tabTypes = []
  /** Optional-service injections requested by the plugin. */
  const injected = []

  const ctx = {
    effect: (callback) => callback(),
    slots: {
      inject: (name, callback) => {
        assert.ok(
          name === 'conversation.view' || name === 'sidebar.right.pane.tab',
          `неожиданный слот: ${name}`,
        )
        return callback()
      },
      register: (meta, render) => {
        slots.push({ meta, render })
        return () => {}
      },
    },
    inject: (deps, callback) => {
      injected.push(deps)
      return callback(ctx)
    },
    sidebarRightTabs: {
      register: (definition) => {
        tabTypes.push(definition)
        return () => {}
      },
    },
    get: () => undefined,
    on: () => () => {},
  }

  exports.apply(ctx)

  assert.deepEqual(injected, [['sidebarRightTabs']], 'тип вкладки правой панели — опциональный сервис')

  const views = slots.filter((entry) => entry.meta.name === 'conversation.view')
  assert.equal(views.length, 1, 'ожидалась ровно одна вкладка conversation.view')
  assert.equal(views[0].meta.id, 'bsl-explorer')
  assert.equal(views[0].meta.label(), '1C')
  assert.equal(typeof views[0].render, 'function')

  const bodies = slots.filter((entry) => entry.meta.name === 'sidebar.right.pane.tab')
  assert.equal(bodies.length, 1, 'ожидалось одно тело вкладки правой панели')
  assert.equal(bodies[0].meta.key, 'dsh-1c-explorer', 'тело регистрируется под id типа')
  assert.equal(typeof bodies[0].render, 'function')

  assert.equal(tabTypes.length, 1, 'ожидался ровно один тип вкладки правой панели')
  const definition = tabTypes[0]
  assert.equal(definition.id, bodies[0].meta.key, 'id типа и ключ тела обязаны совпадать')
  assert.equal(definition.kind, '1c-explorer')
  assert.equal(definition.title(), '1C Explorer')
  assert.equal(Array.isArray(definition.guide) && definition.guide.length, 1, 'нужна карточка в гиде')
  const [entry] = definition.guide
  assert.equal(entry.id, 'explorer')
  assert.equal(entry.order, 30)
  assert.equal(entry.title(), '1C Explorer')
  assert.equal(typeof entry.description, 'function')
  assert.equal(typeof entry.icon, 'function')
})
