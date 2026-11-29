import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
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
  writeFileSync(join(root, 'Catalogs', 'Товары', 'ManagerModule.bsl'), '// менеджер\r\nПроцедура НайтиТовар(Код)\r\nКонецПроцедуры\r\n', 'utf8')
  // A common module in the EDT layout, so the definition route has both shapes.
  mkdirSync(join(root, 'CommonModules', 'Общий'), { recursive: true })
  writeFileSync(
    join(root, 'CommonModules', 'Общий', 'Module.bsl'),
    'Процедура Помочь() Экспорт\r\nКонецПроцедуры\r\n',
    'utf8',
  )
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

test('the definition route finds the module that declares a call', async () => {
  const { base, close } = await serve([fixture()])
  try {
    // A manager-module method of a catalog, as a Ctrl+click sends it.
    const manager = await (await fetch(`${base}/definition?chain=${encodeURIComponent('Справочники.Товары.НайтиТовар')}`)).json()
    assert.equal(manager.ok, true)
    assert.equal(manager.found, true)
    assert.equal(manager.kind, 'object')
    assert.equal(manager.path, 'Catalogs/Товары/ManagerModule.bsl')
    assert.equal(manager.line, 2)
    assert.equal(manager.method, 'НайтиТовар')

    const common = await (await fetch(`${base}/definition?chain=${encodeURIComponent('Общий.Помочь')}`)).json()
    assert.equal(common.found, true)
    assert.equal(common.kind, 'common')
    assert.equal(common.path, 'CommonModules/Общий/Module.bsl')
    assert.equal(common.line, 1)

    // A miss is an answer with a reason, not an HTTP error: platform calls have
    // no definition in a configuration dump and must not look like a failure.
    const miss = await (await fetch(`${base}/definition?chain=${encodeURIComponent('Справочники.Нет.Нет')}`)).json()
    assert.equal(miss.ok, true)
    assert.equal(miss.found, false)
    assert.equal(miss.reason, 'module-not-found')
    assert.equal(miss.module, 'Справочники.Нет')

    const empty = await fetch(`${base}/definition`)
    assert.equal(empty.status, 400)
    assert.equal((await empty.json()).code, 'CHAIN_REQUIRED')
  } finally {
    close()
  }
})

test('POST /file keeps BOM and CRLF and refuses a stale version', async () => {
  const root = fixture()
  const handler = createHandler({ getRoots: () => [root], getConfig: () => ({ roots: [root], enforcement: 'strict' }) })
  const server = createServer((req, res) => void handler(req, res))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}/dsh-1c-explorer/api`
  const rel = 'CommonModules/Модуль.bsl'
  const absolute = join(root, 'CommonModules', 'Модуль.bsl')
  const post = (body) => fetch(`${base}/file`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  try {
    const file = await (await fetch(`${base}/file?path=${encodeURIComponent(rel)}`)).json()
    assert.equal(file.bom, true)

    // The browser sends CodeMirror's LF text; the file must keep its own CRLF + BOM.
    const saved = await (await post({
      path: rel,
      text: 'Процедура Тест()\n\tСообщить("новое");\nКонецПроцедуры\n',
      expectHash: file.hash,
    })).json()
    assert.equal(saved.ok, true)
    assert.equal(saved.bom, true)
    assert.equal(saved.eol, '\r\n')
    assert.equal(saved.lines, 4)
    assert.equal(saved.outline.methods[0].name, 'Тест')
    assert.notEqual(saved.hash, file.hash)

    const onDisk = readFileSync(absolute, 'utf8')
    assert.equal(onDisk.startsWith('\ufeff'), true)
    assert.match(onDisk, /Сообщить\("новое"\)/)
    assert.equal(onDisk.replace(/\r\n/g, '').includes('\n'), false, 'ни одной одиночной LF после сохранения')

    // The file changed under the editor: the old hash is refused, force wins.
    writeFileSync(absolute, 'изменено извне\r\n', 'utf8')
    const stale = await post({ path: rel, text: 'моё\n', expectHash: file.hash })
    assert.equal(stale.status, 409)
    assert.equal((await stale.json()).code, 'FILE_CHANGED')
    const forced = await (await post({ path: rel, text: 'поверх\n', expectHash: file.hash, force: true })).json()
    assert.equal(forced.ok, true)
    assert.equal(readFileSync(absolute, 'utf8'), 'поверх\r\n')

    // Path policy and body validation still apply to the user's own writes.
    const escape = await post({ path: '../escape.bsl', text: 'x' })
    assert.equal(escape.status, 400)
    assert.equal(existsSync(join(root, '..', 'escape.bsl')), false)
    assert.equal((await post({ path: rel })).status, 400)
    assert.equal((await post({ text: 'x' })).status, 400)
  } finally {
    server.close()
  }
})

test('git routes answer when the root is not a repository', async () => {
  const root = fixture()
  const handler = createHandler({ getRoots: () => [root] })
  const server = createServer((req, res) => void handler(req, res))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}/dsh-1c-explorer/api`
  try {
    const status = await (await fetch(`${base}/git/status`)).json()
    assert.equal(status.ok, true)
    assert.equal(status.available, false)
    assert.match(status.reason, /git/)

    const diff = await (await fetch(`${base}/git/diff?path=${encodeURIComponent('CommonModules/Модуль.bsl')}`)).json()
    assert.equal(diff.ok, true)
    assert.equal(diff.available, false)

    // The path is still checked even though git cannot answer for this root.
    const escape = await fetch(`${base}/git/diff?path=${encodeURIComponent('../passwd')}`)
    assert.equal(escape.status, 400)

    // A root the tab remembered but the host no longer allows: the answer names
    // the current list, so the client can resync instead of keeping the error.
    const stale = await fetch(`${base}/git/status?root=${encodeURIComponent('/home/someone/elsewhere')}`)
    assert.equal(stale.status, 400)
    const staleBody = await stale.json()
    assert.equal(staleBody.code, 'ROOT_UNKNOWN')
    assert.deepEqual(staleBody.roots, [root])
  } finally {
    server.close()
  }
})
