import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { contentHash, createHandler, decodeSource, listTree, readSource } from '../plugin/host/api.js'

/** Throwaway codebase with a BOM+CRLF module and a nested module. */
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-1c-api-'))
  mkdirSync(join(root, 'CommonModules'), { recursive: true })
  mkdirSync(join(root, 'Catalogs', 'Товары'), { recursive: true })
  writeFileSync(
    join(root, 'CommonModules', 'Модуль.bsl'),
    '\ufeffПроцедура Тест()\r\n\tСообщить("привет");\r\nКонецПроцедуры\r\n',
    'utf8',
  )
  writeFileSync(join(root, 'Catalogs', 'Товары', 'ManagerModule.bsl'), '// менеджер\r\n', 'utf8')
  writeFileSync(
    join(root, 'Catalogs', 'Товары', 'Товары.mdo'),
    '<Catalog><name>Товары</name><synonym><key>ru</key><value>Товары</value></synonym></Catalog>',
    'utf8',
  )
  writeFileSync(join(root, 'readme.txt'), 'не код\r\n', 'utf8')
  return root
}

/** Serve one handler on an ephemeral port and return its base URL. */
async function serve(roots) {
  const handler = createHandler({ roots })
  const server = createServer((req, res) => {
    void handler(req, res)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return { base: `http://127.0.0.1:${port}/dsh-1c-explorer/api`, close: () => server.close() }
}

test('decodeSource preserves BOM and CRLF facts', () => {
  const decoded = decodeSource(Buffer.from('\ufeffПроцедура А()\r\nКонецПроцедуры\r\n', 'utf8'))
  assert.equal(decoded.bom, true)
  assert.equal(decoded.eol, '\r\n')
  assert.equal(decoded.text.startsWith('Процедура'), true)
  // Две строки кода + завершающий перевод строки дают третью пустую строку,
  // ровно как в редакторе: так нумерация совпадает с тем, что видит пользователь.
  assert.equal(decoded.lines, 3)
})

test('contentHash is stable and order-sensitive', () => {
  assert.equal(contentHash('ab'), contentHash('ab'))
  assert.notEqual(contentHash('ab'), contentHash('ba'))
})

test('listTree sorts directories first and flags source files', async () => {
  const root = fixture()
  const listing = await listTree(root, '')
  assert.deepEqual(
    listing.entries.map((entry) => [entry.name, entry.kind, entry.source]),
    [
      ['Catalogs', 'dir', undefined],
      ['CommonModules', 'dir', undefined],
      ['readme.txt', 'file', false],
    ],
  )
  const nested = await listTree(root, 'Catalogs')
  assert.equal(nested.entries[0].path, 'Catalogs/Товары')
})

test('readSource returns text plus rewrite metadata', async () => {
  const root = fixture()
  const doc = await readSource(root, 'CommonModules/Модуль.bsl')
  assert.equal(doc.bom, true)
  assert.equal(doc.eol, '\r\n')
  assert.equal(doc.source, true)
  assert.equal(doc.lines, 4)
  assert.match(doc.hash, /^[0-9a-f]{12}$/)
})

test('HTTP API answers health, roots, tree and file; rejects escapes', async () => {
  const root = fixture()
  const server = await serve([root])
  try {
    const health = await (await fetch(`${server.base}/health`)).json()
    assert.equal(health.ok, true)
    assert.deepEqual(health.roots, [root])

    const roots = await (await fetch(`${server.base}/roots`)).json()
    assert.deepEqual(roots.roots, [{ index: 0, path: root, available: true }])

    const tree = await (await fetch(`${server.base}/tree`)).json()
    assert.equal(tree.ok, true)
    assert.equal(tree.entries.length, 3)

    const file = await (await fetch(`${server.base}/file?path=${encodeURIComponent('CommonModules/Модуль.bsl')}`)).json()
    assert.equal(file.ok, true)
    assert.equal(file.lines, 4)

    const escape = await fetch(`${server.base}/file?path=${encodeURIComponent('../etc/passwd')}`)
    assert.equal(escape.status, 400)
    const escapeBody = await escape.json()
    assert.equal(escapeBody.code, 'PATH_ESCAPE')

    const unknownRoot = await fetch(`${server.base}/tree?root=${encodeURIComponent('/etc')}`)
    assert.equal(unknownRoot.status, 400)
    assert.equal((await unknownRoot.json()).code, 'ROOT_UNKNOWN')

    const method = await fetch(`${server.base}/health`, { method: 'POST' })
    assert.equal(method.status, 405)
  } finally {
    server.close()
  }
})

test('plugin-shaped API serves outline, search, config and focus', async () => {
  const root = fixture()
  const state = { config: { roots: [join(root, 'CommonModules')], enforcement: 'strict' } }
  const { createFocusStore } = await import('../plugin/host/focus.js')
  const focus = createFocusStore()
  const handler = createHandler({
    getConfig: () => state.config,
    getRoots: () => [root],
    updateConfig: (patch) => {
      state.config = { ...state.config, ...patch }
      return state.config
    },
    focus,
  })
  const server = createServer((req, res) => void handler(req, res))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}/dsh-1c-explorer/api`
  try {
    const health = await (await fetch(`${base}/health?sessionId=s1`)).json()
    assert.deepEqual(health.roots, [root])
    assert.equal(health.config.enforcement, 'strict')

    const file = await (await fetch(`${base}/file?sessionId=s1&path=${encodeURIComponent('CommonModules/Модуль.bsl')}`)).json()
    assert.equal(file.ok, true)
    assert.equal(file.outline.methods[0].name, 'Тест')
    assert.equal(file.outline.methods[0].startLine, 1)

    const outline = await (await fetch(`${base}/outline?sessionId=s1&path=${encodeURIComponent('CommonModules/Модуль.bsl')}`)).json()
    assert.equal(outline.lines, 4)

    const search = await (await fetch(`${base}/search?sessionId=s1&q=${encodeURIComponent('Сообщить')}`)).json()
    assert.equal(search.hits.length, 1)
    assert.equal(search.hits[0].line, 2)

    const patched = await fetch(`${base}/config`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enforcement: 'soft' }),
    })
    assert.equal((await patched.json()).config.enforcement, 'soft')
    assert.equal(state.config.enforcement, 'soft')

    const focused = await fetch(`${base}/focus`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sessionId: 's1',
        target: { path: 'CommonModules/Модуль.bsl', startLine: 1, endLine: 3, method: 'Тест', kind: 'method' },
      }),
    })
    assert.equal((await focused.json()).ok, true)
    assert.equal(focus.get('s1').target.method, 'Тест')

    const cleared = await fetch(`${base}/focus?sessionId=s1`, { method: 'DELETE' })
    assert.equal((await cleared.json()).ok, true)
    assert.equal(focus.get('s1'), null)

    const badMethod = await fetch(`${base}/focus`, { method: 'PUT' })
    assert.equal(badMethod.status, 405)
  } finally {
    server.close()
  }
})

test('a root parameter pins file lookups to one of several roots', async () => {
  const first = fixture()
  const second = mkdtempSync(join(tmpdir(), 'dsh-1c-api2-'))
  mkdirSync(join(second, 'CommonModules'), { recursive: true })
  writeFileSync(join(second, 'CommonModules', 'Модуль.bsl'), 'Процедура ИзВторогоКорня()\r\nКонецПроцедуры\r\n', 'utf8')

  const handler = createHandler({ getConfig: () => ({ roots: [first, second], enforcement: 'strict' }), getRoots: () => [first, second] })
  const server = createServer((req, res) => void handler(req, res))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}/dsh-1c-explorer/api`
  try {
    const fromFirst = await (await fetch(`${base}/file?path=${encodeURIComponent('CommonModules/Модуль.bsl')}`)).json()
    assert.equal(fromFirst.outline.methods[0].name, 'Тест')

    const fromSecond = await (await fetch(`${base}/file?root=${encodeURIComponent(second)}&path=${encodeURIComponent('CommonModules/Модуль.bsl')}`)).json()
    assert.equal(fromSecond.outline.methods[0].name, 'ИзВторогоКорня')

    const pinnedFirst = await (await fetch(`${base}/file?root=${encodeURIComponent(first)}&path=${encodeURIComponent('CommonModules/Модуль.bsl')}`)).json()
    assert.equal(pinnedFirst.outline.methods[0].name, 'Тест')

    const unknownRoot = await fetch(`${base}/file?root=${encodeURIComponent('/etc')}&path=${encodeURIComponent('CommonModules/Модуль.bsl')}`)
    assert.equal(unknownRoot.status, 400)
    assert.equal((await unknownRoot.json()).code, 'ROOT_UNKNOWN')

    const stat = await (await fetch(`${base}/stat?root=${encodeURIComponent(second)}&path=${encodeURIComponent('CommonModules/Модуль.bsl')}`)).json()
    assert.equal(stat.ok, true)
    assert.ok(stat.mtime > 0)
  } finally {
    server.close()
  }
})

test('objects route answers with 1C objects and their modules', async () => {
  const { base, close } = await serve([fixture()])
  try {
    const response = await fetch(`${base}/objects?q=${encodeURIComponent('товары')}`)
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.equal(body.ok, true)
    assert.equal(body.objects.length, 1)
    assert.equal(body.objects[0].type, 'Справочник')
    assert.equal(body.objects[0].name, 'Товары')
    assert.deepEqual(body.objects[0].modules, ['Catalogs/Товары/ManagerModule.bsl'])
  } finally {
    close()
  }
})
