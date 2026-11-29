import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

import { findDefinition } from '../plugin/host/codebase.js'
import { createHistory, isPosition } from '../plugin/client/navigation-history.js'
import { chainAt, parseCallee, wordAt } from '../plugin/shared/bsl-navigation.js'

/**
 * "Go to definition" is one gesture with three answers: the word under the
 * pointer, the meaning of the dotted chain, and the file that declares it. These
 * tests pin all three, because a wrong answer here is not a cosmetic bug — the
 * click would open an unrelated module or a line in the middle of nowhere.
 */

/**
 * Throwaway code base with both dump layouts: one common module in the EDT shape
 * (`CommonModules/<Name>/Module.bsl`), one in the Designer shape
 * (`CommonModules/<Name>/Ext/Module.bsl`), and a catalog with a manager module and
 * an object module.
 */
function codebase() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-1c-nav-'))
  const write = (relative, lines) => {
    const absolute = join(root, relative)
    mkdirSync(dirname(absolute), { recursive: true })
    writeFileSync(absolute, `${lines.join('\n')}\n`, 'utf8')
  }
  write('CommonModules/ОбщегоНазначения/Module.bsl', [
    'Функция ЗначениеЗаполнено(Значение) Экспорт',
    '\tВозврат Значение <> Неопределено;',
    'КонецФункции',
    '',
    'Процедура ИспользоватьНовыйФункционал(Имя) Экспорт',
    'КонецПроцедуры',
  ])
  write('CommonModules/АвторизацияАБС/Ext/Module.bsl', [
    'Процедура Проверить() Экспорт',
    'КонецПроцедуры',
  ])
  write('Catalogs/ТДС/ManagerModule.bsl', [
    '// Модуль менеджера',
    'Процедура НайтиИзмененияТДССУчетомПриложения(Приложение) Экспорт',
    'КонецПроцедуры',
  ])
  write('Catalogs/ТДС/ObjectModule.bsl', [
    'Процедура ПередЗаписью(Отказ)',
    'КонецПроцедуры',
  ])
  return root
}

test('wordAt finds the identifier under the click, including its edges', () => {
  const line = '\tСправочники.ТДС.НайтиТовар(Код);'
  assert.equal(wordAt(line, line.indexOf('ТДС')).word, 'ТДС')
  // A click one character past the word still means that word — the click point
  // of a real gesture lands on the edge all the time.
  assert.equal(wordAt(line, line.indexOf('ТДС') + 3).word, 'ТДС')
  assert.equal(wordAt(line, line.indexOf('НайтиТовар') + 2).word, 'НайтиТовар')
  // A click on the call parenthesis still means the name before it; punctuation
  // with no identifier next to it means nothing.
  assert.equal(wordAt(line, line.indexOf('(')).word, 'НайтиТовар')
  assert.equal(wordAt('()', 0), null)
  assert.equal(wordAt('Значение * 0.5', 11), null)
  assert.equal(wordAt('', 0), null)
  assert.equal(wordAt('   ', 1), null)
})

test('chainAt reads the whole dotted call from any of its segments', () => {
  const line = 'Если Справочники.ТДС.НайтиТовар(Код) Тогда'
  for (const segment of ['Справочники', 'ТДС', 'НайтиТовар']) {
    const chain = chainAt(line, line.indexOf(segment) + 1)
    assert.equal(chain.text, 'Справочники.ТДС.НайтиТовар')
    // Offsets are absolute within the line, so the editor can underline it.
    assert.equal(line.slice(chain.start, chain.end), 'Справочники.ТДС.НайтиТовар')
  }
  // The call parentheses and the arguments are not part of the chain.
  assert.equal(chainAt(line, line.indexOf('Код')).text, 'Код')
  // A space before the dot is not a call.
  assert.equal(chainAt('Объект . Метод', 1).text, 'Объект')
  // Six segments at most: a longer dotted property path is not a module call.
  const long = 'А.Б.В.Г.Д.Е.Ж.З'
  assert.equal(chainAt(long, 0).segments.length, 6)
  assert.equal(chainAt(long, long.length - 1).segments.length, 6)
})

test('parseCallee tells a local method from a module and a collection call', () => {
  assert.deepEqual(parseCallee('НайтиТовар'), { kind: 'local', name: 'НайтиТовар' })
  // `ЭтотОбъект.Метод` is a call of the open module, not another file.
  assert.deepEqual(parseCallee('этотобъект.Метод'), { kind: 'local', name: 'Метод' })
  assert.deepEqual(parseCallee('ОбщегоНазначения.ЗначениеЗаполнено'), {
    kind: 'module',
    module: 'ОбщегоНазначения',
    name: 'ЗначениеЗаполнено',
  })
  assert.deepEqual(parseCallee('Справочники.ТДС.НайтиТовар'), {
    kind: 'object',
    collection: 'Catalogs',
    collectionName: 'Справочники',
    object: 'ТДС',
    name: 'НайтиТовар',
  })
  // Identifiers have no case in 1C, and the dump may be addressed in Russian or English.
  assert.equal(parseCallee('Catalogs.ТДС.НайтиТовар').collection, 'Catalogs')
  assert.equal(parseCallee('документы.Заказ.Провести').collection, 'Documents')
  // Nothing a configuration dump can resolve.
  assert.equal(parseCallee('Метаданные.Справочники.Товары'), null)
  assert.equal(parseCallee('А.Б.В.Г'), null)
  assert.equal(parseCallee('Запрос.*'), null)
  assert.equal(parseCallee(''), null)
  assert.equal(parseCallee(null), null)
})

test('findDefinition resolves a common module and a manager module', () => {
  const root = codebase()

  const common = findDefinition([root], 'ОбщегоНазначения.ЗначениеЗаполнено')
  assert.equal(common.found, true)
  assert.equal(common.kind, 'common')
  assert.equal(common.root, root)
  assert.equal(common.path, 'CommonModules/ОбщегоНазначения/Module.bsl')
  assert.equal(common.line, 1)
  assert.equal(common.method, 'ЗначениеЗаполнено')
  assert.equal(common.endLine, 3)

  // The Designer dump keeps the same module one directory deeper.
  const designer = findDefinition([root], 'АвторизацияАБС.Проверить')
  assert.equal(designer.found, true)
  assert.equal(designer.path, 'CommonModules/АвторизацияАБС/Ext/Module.bsl')

  const manager = findDefinition([root], 'Справочники.ТДС.НайтиИзмененияТДССУчетомПриложения')
  assert.equal(manager.found, true)
  assert.equal(manager.kind, 'object')
  assert.equal(manager.module, 'Справочники.ТДС')
  assert.equal(manager.path, 'Catalogs/ТДС/ManagerModule.bsl')
  assert.equal(manager.line, 2)

  // A method of the object module is answered by that module when the manager
  // module has no such name.
  const objectMethod = findDefinition([root], 'Справочники.ТДС.ПередЗаписью')
  assert.equal(objectMethod.found, true)
  assert.equal(objectMethod.path, 'Catalogs/ТДС/ObjectModule.bsl')

  // 1C names are case-insensitive; the directory on disk keeps its own casing.
  const lower = findDefinition([root], 'ОбщегоНазначения.ЗначениеЗаполнено'.toLowerCase())
  assert.equal(lower.found, true)
  assert.equal(lower.path, 'CommonModules/ОбщегоНазначения/Module.bsl')
})

test('findDefinition explains a miss instead of guessing', () => {
  const root = codebase()
  assert.deepEqual(findDefinition([root], 'МойМетод'), { found: false, reason: 'local' })
  assert.deepEqual(findDefinition([root], 'Запрос.Выполнить'), {
    found: false,
    reason: 'module-not-found',
    module: 'Запрос',
  })
  const missing = findDefinition([root], 'Справочники.ТДС.НетТакого')
  assert.equal(missing.found, false)
  assert.equal(missing.reason, 'method-not-found')
  assert.equal(missing.module, 'Справочники.ТДС')
  assert.equal(missing.path, 'Catalogs/ТДС/ManagerModule.bsl')
  assert.deepEqual(findDefinition([root], 'Метаданные.Справочники.Товары'), { found: false, reason: 'not-a-call' })
  // An empty root list cannot resolve anything, but it must not throw either.
  assert.deepEqual(findDefinition([], 'ОбщегоНазначения.Метод'), {
    found: false,
    reason: 'module-not-found',
    module: 'ОбщегоНазначения',
  })
})

test('the jump history walks back and forth and forgets the forward path', () => {
  const history = createHistory(3)
  const home = { root: '/base', path: 'Main.bsl', line: 1, ch: 0 }
  const first = { root: '/base', path: 'A.bsl', line: 10, ch: 4 }
  const second = { root: '/base', path: 'B.bsl', line: 20, ch: 0 }
  history.push(home)
  history.push(first)

  // Back to the previous jump, remembering where we were for "forward".
  assert.deepEqual(history.back(second), first)
  assert.deepEqual(history.forward(second), second)
  // An empty direction answers null rather than throwing a stale position.
  history.clear()
  assert.equal(history.back(home), null)
  assert.equal(history.forward(home), null)

  // A new jump forgets the forward path, like every editor.
  history.push(home)
  history.push(first)
  const undo = history.back(second)
  assert.deepEqual(undo, first)
  history.push(second)
  assert.equal(history.forward(second), null)

  // Garbage cannot poison the stack.
  history.clear()
  history.push(null)
  history.push({ path: '', line: 1 })
  history.push({ path: 'X.bsl', line: Number.NaN })
  assert.equal(history.back(null), null)
  assert.equal(isPosition({ path: 'X.bsl', line: 3 }), true)
  assert.equal(isPosition({ path: 'X.bsl', line: 0 }), false)
})

test('the jump history keeps a bounded depth', () => {
  const history = createHistory(2)
  const position = (line) => ({ root: '/base', path: 'Main.bsl', line, ch: 0 })
  history.push(position(1))
  history.push(position(2))
  history.push(position(3))
  assert.deepEqual(history.back(null), position(3))
  assert.deepEqual(history.back(null), position(2))
  assert.equal(history.back(null), null, 'самая старая позиция вытеснена')
})
