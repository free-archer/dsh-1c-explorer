import assert from 'node:assert/strict'
import test from 'node:test'

import { lexDocument, lexLine, significantText } from '../plugin/shared/bsl-lexer.js'
import { findMethod, foldRangeFor, lineOfOffset, parseOutline, sliceLines } from '../plugin/shared/bsl-outline.js'
import {
  ENFORCEMENT,
  buildTarget,
  describeTarget,
  fingerprint,
  renderFocusSection,
  renderPromptMessage,
} from '../plugin/shared/bsl-context.js'

/** A module exercising regions, annotations, comments, strings and both kinds. */
const MODULE = [
  '#Область ПрограммныйИнтерфейс',
  '',
  '// Процедура-обманка в комментарии не должна попасть в оглавление',
  '&НаКлиенте',
  '&Вместо("СтараяПроцедура")',
  'Процедура ПриОткрытии(Отказ) Экспорт',
  '\tТекст = "Процедура НеТа(""х"") // не комментарий";',
  '\tЕсли Отказ Тогда',
  '\t\tВозврат;',
  '\tКонецЕсли;',
  'КонецПроцедуры',
  '',
  '#КонецОбласти',
  '',
  '#Область Служебные',
  '',
  'Функция Данные(Первый,',
  '\tВторой = Неопределено) Экспорт',
  '\tВозврат Новый Структура("Ключ", 1.5);',
  'КонецФункции',
  '',
  'Асинх Процедура Отправить(Знач Значение)',
  '\tЖдать Сервер.Отправить(Значение);',
  'КонецПроцедуры',
  '',
  '#КонецОбласти',
].join('\r\n')

test('lexer classifies the 1C constructs that matter', () => {
  const rows = lexDocument(MODULE)
  const lineOf = (needle) => rows.find((row) => row.text.includes(needle))
  const typesOf = (needle) => lineOf(needle).tokens.map((token) => token.type)

  assert.deepEqual(typesOf('#Область')[0], 'preprocessor')
  assert.deepEqual(typesOf('&НаКлиенте'), ['annotation'])
  assert.deepEqual(typesOf('&Вместо'), ['annotation', 'bracket', 'string', 'bracket'])

  const comment = lineOf('Процедура-обманка')
  assert.deepEqual(comment.tokens.map((token) => token.type), ['comment'])
  assert.equal(significantText(comment), '')

  // The `//` here lives INSIDE the string literal, so it must not start a comment.
  const strings = lineOf('Текст = ')
  assert.deepEqual(strings.tokens.map((token) => token.type), ['identifier', 'operator', 'string', 'punct'])

  const call = lineOf('Возврат Новый Структура')
  const kernel = lineOf('Если Отказ Тогда')
  assert.ok(call.tokens.some((token) => token.type === 'number'))
  assert.deepEqual(
    kernel.tokens.filter((token) => token.type === 'keyword').map((token) => kernel.text.slice(token.start, token.end)),
    ['Если', 'Тогда'],
  )
})

test('lexer keeps a multi-line string open across lines', () => {
  const state = { inString: false }
  const first = lexLine('Текст = "начало', state)
  assert.equal(state.inString, true)
  assert.equal(first.tokens.at(-1).type, 'string')

  const second = lexLine('продолжение" + "хвост";', state)
  assert.equal(state.inString, false)
  assert.equal(second.tokens[0].type, 'string')
  assert.ok(second.tokens.some((token) => token.type === 'operator'))
  assert.equal(second.tokens.at(-1).type, 'punct')
})

test('lexer separates brackets from operators', () => {
  const source = 'Если (А <= Б) И (В <> Г = Д + Е * Ж / З - И)[1] Тогда'
  const tokens = lexLine(source).tokens
  const text = (type) => tokens.filter((token) => token.type === type).map((token) => source.slice(token.start, token.end))

  assert.deepEqual(text('bracket'), ['(', ')', '(', ')', '[', ']'])
  // `<>`, `<=` are two-character comparisons and are operators, not angle brackets.
  assert.deepEqual(text('operator'), ['<=', '<>', '=', '+', '*', '/', '-'])
  assert.deepEqual(text('keyword'), ['Если', 'Тогда'])
  assert.deepEqual(text('operatorKeyword'), ['И', 'И'])
  assert.equal(text('punct').length, 0)
})

test('lexer treats doubled quotes as escapes and dates as dates', () => {
  const source = 'А = "он сказал ""да"""; Д = \'20240101\';'
  const row = lexLine(source)
  const strings = row.tokens.filter((token) => token.type === 'string')
  assert.equal(strings.length, 1, 'удвоенная кавычка не закрывает строку')
  assert.equal(source.slice(strings[0].start, strings[0].end), '"он сказал ""да"""')
  const date = row.tokens.find((token) => token.type === 'date')
  assert.equal(source.slice(date.start, date.end), "'20240101'")
})

test('outline finds methods with directives, ranges and regions', () => {
  const outline = parseOutline(MODULE)
  assert.equal(outline.totalLines, 26)
  assert.deepEqual(outline.methods.map((method) => method.name), ['ПриОткрытии', 'Данные', 'Отправить'])
  assert.deepEqual(outline.regions.map((region) => [region.name, region.startLine, region.endLine]), [
    ['ПрограммныйИнтерфейс', 1, 13],
    ["Служебные", 15, 26],
  ])

  const first = outline.methods[0]
  assert.equal(first.kind, 'procedure')
  assert.equal(first.exported, true)
  assert.deepEqual(first.directives, ['&НаКлиенте', '&Вместо'])
  assert.equal(first.startLine, 4)
  assert.equal(first.signatureLine, 6)
  assert.equal(first.endLine, 11)
  assert.deepEqual(first.region, ['ПрограммныйИнтерфейс'])

  const second = outline.methods[1]
  assert.equal(second.kind, 'function')
  assert.equal(second.params.replace(/\s+/g, ' '), 'Первый, Второй = Неопределено')
  assert.equal(second.startLine, 17)
  assert.equal(second.endLine, 20)

  const third = outline.methods[2]
  assert.equal(third.kind, 'procedure')
  assert.equal(third.params, 'Знач Значение')
  assert.deepEqual(third.region, ['Служебные'])
})

test('outline ignores methods mentioned in comments and strings', () => {
  const outline = parseOutline(MODULE)
  assert.equal(findMethod(outline, 'НеТа('), undefined)
  assert.equal(findMethod(outline, 'приоткрытии')?.name, 'ПриОткрытии')
})

test('outline treats an unterminated method as running to the end', () => {
  const outline = parseOutline('Процедура Хвост()\n\tВозврат;\n')
  assert.equal(outline.methods.length, 1)
  assert.equal(outline.methods[0].endLine, 3)
})

test('sliceLines and lineOfOffset agree on boundaries', () => {
  const text = 'a\r\nb\r\nc'
  assert.equal(sliceLines(text, 2, 3), 'b\r\nc')
  assert.equal(sliceLines(text, 3, 1), '')
  assert.equal(lineOfOffset(text, 0), 1)
  assert.equal(lineOfOffset(text, 3), 2)
  assert.equal(lineOfOffset(text, 6), 3)
})

test('fingerprint is stable, order-sensitive and 16 hex chars', () => {
  assert.match(fingerprint('Процедура А()'), /^[0-9a-f]{16}$/)
  assert.equal(fingerprint('Процедура А()'), fingerprint('Процедура А()'))
  assert.notEqual(fingerprint('ab'), fingerprint('ba'))
})

test('buildTarget slices the method out of the module text', () => {
  const outline = parseOutline(MODULE)
  const method = outline.methods[0]
  const target = buildTarget({
    path: 'CommonModules/Тест/Module.bsl',
    root: '/base/src',
    text: MODULE,
    startLine: method.startLine,
    endLine: method.endLine,
    method,
    kind: 'method',
  })
  assert.equal(target.startLine, 4)
  assert.equal(target.endLine, 11)
  assert.equal(target.method, 'ПриОткрытии')
  assert.deepEqual(target.directives, ['&НаКлиенте', '&Вместо'])
  assert.equal(target.exported, true)
  assert.ok(target.code.startsWith('&НаКлиенте'))
  assert.ok(target.code.endsWith('КонецПроцедуры'))
  assert.equal(target.totalLines, 26)
  assert.match(target.fingerprint, /^[0-9a-f]{16}$/)
  assert.equal(describeTarget(target), 'ПриОткрытии (&НаКлиенте, &Вместо), Экспорт, строки 4–11 (8 стр.)')
})

test('renderPromptMessage states the boundaries and the enforcement rule', () => {
  const outline = parseOutline(MODULE)
  const method = outline.methods[0]
  const target = buildTarget({
    path: 'src/CommonModules/Тест/Module.bsl',
    text: MODULE,
    startLine: method.startLine,
    endLine: method.endLine,
    method,
    kind: 'method',
  })

  const strict = renderPromptMessage(target, { task: 'добавь проверку Отказ', enforcement: ENFORCEMENT.strict })
  assert.match(strict, /^\[1C-редактор\] цель правки/)
  assert.match(strict, /файл: src\/CommonModules\/Тест\/Module\.bsl/)
  assert.match(strict, /диапазон: L4–L11 \(8 стр\./)
  assert.match(strict, /режим: ТОЛЬКО ЭТОТ УЧАСТОК/)
  assert.match(strict, /версия цели: [0-9a-f]{16}/)
  assert.match(strict, /```bsl\n&НаКлиенте/)
  assert.match(strict, /Задача: добавь проверку Отказ/)
  assert.match(strict, /через инструмент bsl_edit/)

  const soft = renderPromptMessage(target, { task: 'поправь', enforcement: ENFORCEMENT.soft })
  assert.match(soft, /bsl_edit в этом режиме недоступен/)
  assert.doesNotMatch(soft, /через инструмент bsl_edit/)
})

test('renderFocusSection describes the active target', () => {
  const outline = parseOutline(MODULE)
  const method = outline.methods[1]
  const target = buildTarget({ path: 'Module.bsl', text: MODULE, startLine: method.startLine, endLine: method.endLine, method, kind: 'method' })
  const section = renderFocusSection(target, { enforcement: ENFORCEMENT.soft, updatedAt: '12:31:04' })
  assert.match(section, /^### Текущая цель 1C-редактора/)
  assert.match(section, /Активный метод: Данные, L17–L20/)
  assert.match(section, /Режим: точная правка \(soft\)/)
  assert.match(section, /Обновлено: 12:31:04/)
})

test('lineDiff marks the changed block and counts both sides', async () => {
  const { lineDiff } = await import('../plugin/shared/bsl-diff.js')
  assert.equal(lineDiff('a\nb', 'a\nb').changed, false)

  const changed = lineDiff('a\nb\nc\nd', 'a\nB\nc\nd')
  assert.equal(changed.changed, true)
  assert.equal(changed.hunks[0].startLine, 2)
  assert.deepEqual(changed.hunks[0].removed, ['b'])
  assert.deepEqual(changed.hunks[0].added, ['B'])
  assert.equal(changed.removedCount, 1)
  assert.equal(changed.addedCount, 1)

  // Insertion + deletion in the same region land in one hunk with both counts.
  const mixed = lineDiff('a\nb\nc', 'a\nB\nC\nc')
  assert.equal(mixed.removedCount, 1)
  assert.equal(mixed.addedCount, 2)
  assert.deepEqual(mixed.hunks[0].removed, ['b'])

  const inserted = lineDiff('a\r\nb\r\n', 'a\r\nx\r\nb\r\n')
  assert.equal(inserted.changed, true)
  assert.equal(inserted.removedCount, 0)
  assert.deepEqual(inserted.hunks[0].added, ['x'])
  assert.equal(lineDiff('', '').changed, false)
})

test('diffLines separates scattered edits into hunks and marks their lines', async () => {
  const { diffLines, diffRows, lineMarks } = await import('../plugin/shared/bsl-diff.js')
  const lines = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`)
  const after = lines.slice()
  after[1] = 'line 2 changed'
  after[14] = 'line 15 changed'
  after.push('line 21')
  const diff = diffLines(lines.join('\n'), after.join('\n'), { context: 1 })

  // Two edits 13 lines apart plus an append are three hunks, not one giant
  // "everything between the first and the last change".
  assert.equal(diff.hunks.length, 3)
  assert.equal(diff.removedCount, 2)
  assert.equal(diff.addedCount, 3)
  assert.deepEqual(lineMarks(diff.hunks), { added: [21], modified: [2, 15], removedAt: [] })

  // A replaced line is "modified"; an appended one is "added" — the distinction
  // is what the editor paints in two different colours.
  const rows = diffRows(diff.hunks)
  assert.equal(rows[0].kind, 'hunk')
  assert.match(rows[0].text, /^@@ /)
  assert.equal(rows.some((row) => row.kind === 'chg' && row.oldText === 'line 2' && row.newText === 'line 2 changed'), true)
  assert.equal(rows.some((row) => row.kind === 'add' && row.newNo === 21), true)

  // Deleted lines have no line of their own in the new text: the mark names the gap.
  const removed = diffLines('a\nb\nc\nd\ne', 'a\nd\ne', { context: 1 })
  assert.deepEqual(lineMarks(removed.hunks), { added: [], modified: [], removedAt: [{ line: 2, count: 2 }] })

  // A new file reads as "every line added", not "line 1 modified".
  assert.deepEqual(lineMarks(diffLines('', 'a\nb').hunks), { added: [1, 2], modified: [], removedAt: [] })
  // CRLF vs LF is not a change: the same module on disk and in the editor.
  assert.equal(diffLines('a\r\nb\r\n', 'a\nb\n').changed, false)
  assert.equal(diffLines('same', 'same').hunks.length, 0)
})

test('foldRangeFor folds regions and methods', () => {
  const outline = parseOutline(MODULE)
  assert.deepEqual(foldRangeFor(outline, 1), { startLine: 1, endLine: 13 })
  assert.deepEqual(foldRangeFor(outline, 15), { startLine: 15, endLine: 26 })
  assert.deepEqual(foldRangeFor(outline, 6), { startLine: 6, endLine: 11 })
  assert.deepEqual(foldRangeFor(outline, 17), { startLine: 17, endLine: 20 })
  assert.equal(foldRangeFor(outline, 3), null)
  assert.equal(foldRangeFor(outline, 11), null)
})

test('query literals are lexed as code inside the string', async () => {
  const { QUERY_KEYWORDS } = await import('../plugin/shared/bsl-lexer.js')
  assert.ok(QUERY_KEYWORDS.has('выбрать'))

  const source = '\tЗапрос.Текст = "ВЫБРАТЬ Товары.Ссылка КАК Ссылка ИЗ Справочник.Товары КАК Товары ГДЕ НЕ Товары.Пометка";'
  const row = lexLine(source)
  const keywords = row.tokens.filter((token) => token.type === 'queryKeyword').map((token) => source.slice(token.start, token.end))
  assert.deepEqual(keywords, ['ВЫБРАТЬ', 'КАК', 'ИЗ', 'КАК', 'ГДЕ', 'НЕ'])
  // Field names that merely look like SQL words are NOT highlighted.
  assert.ok(keywords.filter((word) => word === 'Ссылка').length === 0)

  // Offsets cover the literal exactly once, in order, without gaps or overlaps.
  const literal = row.tokens.filter((token) => token.start >= source.indexOf('"'))
  for (let index = 1; index < literal.length; index += 1) {
    assert.equal(literal[index].start, literal[index - 1].end, 'токены внутри строки должны идти встык')
  }

  // An ordinary string is still one token.
  const plain = lexLine('Текст = "просто строка";')
  assert.deepEqual(plain.tokens.filter((token) => token.type === 'string').length, 1)
  assert.equal(plain.tokens.some((token) => token.type === 'queryKeyword'), false)
})

test('a multi-line query keeps highlighting on continuation lines', () => {
  const state = { inString: false, inQuery: false }
  const first = lexLine('\tТекст = "ВЫБРАТЬ', state)
  assert.equal(state.inString, true)
  assert.equal(state.inQuery, true)
  assert.deepEqual(first.tokens.filter((token) => token.type === 'queryKeyword').map((token) => 'ВЫБРАТЬ'), ['ВЫБРАТЬ'])

  const second = lexLine('|ИЗ Справочник.Товары', state)
  assert.equal(second.tokens[0].type, 'string')
  assert.ok(second.tokens.some((token) => token.type === 'queryKeyword'))
  assert.equal(state.inString, true)

  const last = lexLine('|ГДЕ Пометка = ЛОЖЬ";', state)
  assert.equal(state.inString, false)
  assert.equal(state.inQuery, false)
})

test('the outline ignores method-looking lines inside a multi-line string', () => {
  const text = ['Процедура Настоящая()', '\tТекст = "ВЫБРАТЬ', 'Процедура Ложная()', 'КонецПроцедуры";', 'КонецПроцедуры'].join('\n')
  const outline = parseOutline(text)
  assert.deepEqual(outline.methods.map((method) => method.name), ['Настоящая'])
})
