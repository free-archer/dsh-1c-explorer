import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { rootsFor } from '../plugin/host/codebase.js'
import { normalizeConfig, loadConfig, saveConfig } from '../plugin/host/config.js'
import { createFocusStore, normalizeTarget, renderFocus } from '../plugin/host/focus.js'
import { createTools } from '../plugin/host/tools.js'
import { ENFORCEMENT } from '../plugin/shared/bsl-context.js'

/** A workspace with a conventional `src` dump holding two modules. */
function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-1c-ws-'))
  const src = join(root, 'src', 'CommonModules', 'Тест')
  mkdirSync(src, { recursive: true })
  writeFileSync(
    join(src, 'Module.bsl'),
    [
      'Процедура Первая(Значение)',
      '\tСообщить(Значение);',
      'КонецПроцедуры',
      '',
      'Функция Вторая(Значение) Экспорт',
      '\tВозврат Значение;',
      'КонецФункции',
      '',
    ].join('\r\n'),
    'utf8',
  )
  const other = join(root, 'src', 'DataProcessors', 'Синхронизация', 'Forms', 'Форма')
  mkdirSync(other, { recursive: true })
  writeFileSync(join(other, 'Module.bsl'), 'Процедура Общая()\r\nКонецПроцедуры\r\n', 'utf8')
  return root
}

/** Tool execution context stub: the tools only read the session cwd. */
function execFor(cwd) {
  return { agent: { session: { header: { cwd } } }, signal: new AbortController().signal }
}

/** Build tools over one workspace with a fixed config. */
function toolsFor(cwd, config = { roots: [], enforcement: ENFORCEMENT.strict }) {
  const definitions = createTools({ getConfig: () => config })
  const byName = new Map(definitions.map((tool) => [tool.name, tool]))
  return { definitions, byName, exec: execFor(cwd) }
}

const MODULE = 'CommonModules/Тест/Module.bsl'

test('rootsFor puts the session src first and keeps explicit roots', () => {
  const cwd = workspace()
  assert.deepEqual(rootsFor(cwd, { roots: [], enforcement: 'strict' }), [join(cwd, 'src'), cwd])
  const extra = mkdtempSync(join(tmpdir(), 'dsh-1c-extra-'))
  assert.deepEqual(rootsFor(cwd, { roots: [extra], enforcement: 'strict' }), [extra, join(cwd, 'src'), cwd])
})

test('bsl_outline returns methods, directives and ranges', async () => {
  const cwd = workspace()
  const { byName, exec } = toolsFor(cwd)
  const value = await byName.get('bsl_outline').execute({ path: MODULE }, exec)
  assert.equal(value.path, MODULE)
  assert.equal(value.lines, 8)
  assert.deepEqual(value.methods.map((method) => [method.name, method.kind, method.startLine, method.endLine]), [
    ['Первая', 'procedure', 1, 3],
    ['Вторая', 'function', 5, 7],
  ])
  assert.equal(value.methods[1].exported, true)
  const rendered = byName.get('bsl_outline').output.render({}, value)[0].text
  assert.match(rendered, /методов: 2/)
})

test('bsl_read numbers lines and reports the fragment version', async () => {
  const cwd = workspace()
  const { byName, exec } = toolsFor(cwd)
  const value = await byName.get('bsl_read').execute({ path: MODULE, method: 'Первая' }, exec)
  assert.equal(value.startLine, 1)
  assert.equal(value.endLine, 3)
  assert.equal(value.truncated, false)
  assert.match(value.text, /^ {4}1 \| Процедура Первая\(Значение\)/)
  assert.match(value.version, /^[0-9a-f]{16}$/)

  const missing = await byName
    .get('bsl_read')
    .execute({ path: MODULE, method: 'НетТакой' }, exec)
    .then(() => null)
    .catch((error) => error)
  assert.match(missing.message, /METHOD_NOT_FOUND/)
})

test('bsl_find locates methods across modules and text hits', async () => {
  const cwd = workspace()
  const { byName, exec } = toolsFor(cwd)
  const byNameHit = await byName.get('bsl_find').execute({ name: 'общая' }, exec)
  assert.deepEqual(byNameHit.methods.map((method) => [method.path, method.name]), [
    ['DataProcessors/Синхронизация/Forms/Форма/Module.bsl', 'Общая'],
  ])
  const byText = await byName.get('bsl_find').execute({ text: 'Сообщить' }, exec)
  assert.equal(byText.lines.length, 1)
  assert.equal(byText.lines[0].line, 2)
})

test('bsl_edit writes inside the target and preserves CRLF', async () => {
  const cwd = workspace()
  const { byName, exec } = toolsFor(cwd)
  const read = await byName.get('bsl_read').execute({ path: MODULE, method: 'Первая' }, exec)
  const value = await byName.get('bsl_edit').execute(
    {
      path: MODULE,
      method: 'Первая',
      old_string: '\tСообщить(Значение);',
      new_string: '\tЕсли Значение <> "" Тогда\r\n\t\tСообщить(Значение);\r\n\tКонецЕсли;',
      expect_version: read.version,
    },
    exec,
  )
  assert.equal(value.lineDelta, 2)
  assert.equal(value.startLine, 1)
  assert.equal(value.endLine, 5)

  const text = readFileSync(join(cwd, 'src', MODULE), 'utf8')
  assert.match(text, /КонецЕсли;\r\nКонецПроцедуры/)
  assert.ok(!/[^\r]\n/.test(text), 'переводы строк должны остаться CRLF')
})

test('bsl_edit refuses to touch code outside the target', async () => {
  const cwd = workspace()
  const { byName, exec } = toolsFor(cwd)
  const error = await byName
    .get('bsl_edit')
    .execute({ path: MODULE, method: 'Первая', old_string: '\tВозврат Значение;', new_string: '\tВозврат 0;' }, exec)
    .then(() => null)
    .catch((caught) => caught)
  assert.match(error.message, /OLD_OUTSIDE_TARGET/)
  assert.match(readFileSync(join(cwd, 'src', MODULE), 'utf8'), /Возврат Значение;/)
})

test('bsl_edit refuses a request without a target', async () => {
  const cwd = workspace()
  const { byName, exec } = toolsFor(cwd)
  const error = await byName
    .get('bsl_edit')
    .execute({ path: MODULE, old_string: 'Сообщить', new_string: 'Сообщить2' }, exec)
    .then(() => null)
    .catch((caught) => caught)
  assert.match(error.message, /TARGET_REQUIRED/)
})

test('config normalizes, persists and reloads', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-1c-cfg-'))
  const file = join(dir, 'config.json')
  const defaults = { roots: [], enforcement: 'strict', palette: 'dsh', codeFontSize: 12.5 }
  assert.deepEqual(loadConfig(file), defaults)
  const saved = saveConfig(
    { roots: ['/base/one/', '/base/one', '/base/two'], enforcement: 'soft', palette: 'vscode-dark', codeFontSize: 15 },
    file,
  )
  assert.deepEqual(saved, { roots: ['/base/one', '/base/two'], enforcement: 'soft', palette: 'vscode-dark', codeFontSize: 15 })
  assert.deepEqual(loadConfig(file), saved)
  assert.throws(() => normalizeConfig({ enforcement: 'hard' }), /enforcement/)
  assert.throws(() => normalizeConfig({ roots: [''] }), /roots/)
  assert.throws(() => normalizeConfig({ palette: 'solarized' }), /palette/)
  assert.throws(() => normalizeConfig({ codeFontSize: 'крупный' }), /codeFontSize/)
  assert.deepEqual(normalizeConfig({}), defaults)
  assert.deepEqual(normalizeConfig({ palette: 'vscode-dark' }), { ...defaults, palette: 'vscode-dark' })
  // Old palette ids keep an existing config usable instead of dropping its roots.
  assert.deepEqual(normalizeConfig({ palette: 'contrast' }), { ...defaults, palette: 'vscode-dark' })
  assert.deepEqual(normalizeConfig({ palette: 'light', roots: ['/base/src'] }), {
    ...defaults,
    palette: 'vscode-light',
    roots: ['/base/src'],
  })
  // A size outside the slider range snaps to the nearest allowed value, so a
  // hand-edited config cannot hide the code behind a 4px or 96px font.
  assert.equal(normalizeConfig({ codeFontSize: 4 }).codeFontSize, 10)
  assert.equal(normalizeConfig({ codeFontSize: 96 }).codeFontSize, 24)
  assert.equal(normalizeConfig({ codeFontSize: 15.7 }).codeFontSize, 15.5)
})

test('focus store validates, expires and renders', () => {
  const store = createFocusStore({ ttlMs: 10 })
  assert.equal(normalizeTarget({ path: '', startLine: 1, endLine: 2 }), null)
  assert.equal(normalizeTarget({ path: 'a.bsl', startLine: 3, endLine: 1 }), null)
  const target = {
    path: 'CommonModules/Тест/Module.bsl',
    startLine: 1,
    endLine: 3,
    method: 'Первая',
    directives: ['&НаКлиенте'],
    kind: 'method',
    fingerprint: 'abcdef0123456789',
  }
  const record = store.set('session-1', target)
  assert.equal(record.path, target.path)
  assert.equal(renderFocus(store.get('session-1'), 'strict').startsWith('### Текущая цель 1C-редактора'), true)
  assert.equal(renderFocus(store.get('other'), 'strict'), '')
  store.clear('session-1')
  assert.equal(store.get('session-1'), null)

  store.set('session-2', target)
  return new Promise((resolve) => {
    setTimeout(() => {
      assert.equal(store.get('session-2'), null, 'цель должна истекать по TTL')
      resolve()
    }, 20)
  })
})
