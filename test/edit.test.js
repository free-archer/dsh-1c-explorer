import assert from 'node:assert/strict'
import test from 'node:test'

import { EditGuardError, applyGuardedEdit, countOccurrences, detectEol, structuralProblem } from '../plugin/host/edit.js'
import { parseOutline } from '../plugin/shared/bsl-outline.js'
import { fingerprint } from '../plugin/shared/bsl-context.js'

/** Two methods plus a region, CRLF, so the guard sees a realistic module. */
const MODULE = [
  '#Область Служебные',
  '',
  'Процедура Первая(Значение)',
  '\tЕсли Значение = 1 Тогда',
  '\t\tВозврат;',
  '\tКонецЕсли;',
  '\tСообщить("единица");',
  'КонецПроцедуры',
  '',
  'Функция Вторая(Значение) Экспорт',
  '\tВозврат Значение;',
  'КонецФункции',
  '',
  '#КонецОбласти',
].join('\r\n')

/** Range of the first method, as the explorer would report it. */
function firstMethodRange(text = MODULE) {
  const method = parseOutline(text).methods[0]
  return { startLine: method.startLine, endLine: method.endLine, method: method.name }
}

test('detectEol and countOccurrences behave on both endings', () => {
  assert.equal(detectEol('a\r\nb\r\n'), '\r\n')
  assert.equal(detectEol('a\nb\n'), '\n')
  assert.equal(countOccurrences('ааа', 'аа'), 1)
  assert.equal(countOccurrences('аааа', 'аа'), 2)
  assert.equal(countOccurrences('абв', 'х'), 0)
})

test('a legal edit inside the target rewrites only that fragment', () => {
  const range = firstMethodRange()
  const result = applyGuardedEdit({
    ...range,
    text: MODULE,
    oldString: '\tСообщить("единица");',
    newString: '\tСообщить("единица");\r\n\tСообщить("проверено");',
  })

  assert.match(result.text, /Сообщить\("единица"\);\r\n\tСообщить\("проверено"\);/)
  assert.equal(result.lineDelta, 1)
  assert.equal(result.startLine, range.startLine)
  assert.equal(result.endLine, range.endLine + 1)
  assert.deepEqual(result.diff.added, ['\tСообщить("проверено");'])

  const outline = parseOutline(result.text)
  assert.deepEqual(outline.methods.map((method) => method.name), ['Первая', 'Вторая'])
  assert.equal(outline.methods[0].endLine, range.endLine + 1)

  // Bytes outside the fragment are untouched: the second method is byte-identical.
  const tailBefore = MODULE.slice(MODULE.indexOf('Функция Вторая'))
  const tailAfter = result.text.slice(result.text.indexOf('Функция Вторая'))
  assert.equal(tailAfter, tailBefore)
})

test('an old_string that only exists outside the target is refused', () => {
  const range = firstMethodRange()
  assert.throws(
    () =>
      applyGuardedEdit({
        ...range,
        text: MODULE,
        oldString: '\tВозврат Значение;',
        newString: '\tВозврат -Значение;',
      }),
    (error) => {
      assert.ok(error instanceof EditGuardError)
      assert.equal(error.code, 'OLD_OUTSIDE_TARGET')
      return true
    },
  )
})

test('a miss and an ambiguous match get their own codes', () => {
  const range = firstMethodRange()
  assert.throws(
    () => applyGuardedEdit({ ...range, text: MODULE, oldString: 'нет такого текста', newString: 'х' }),
    (error) => error.code === 'OLD_NOT_FOUND',
  )
  assert.throws(
    () =>
      applyGuardedEdit({
        ...range,
        text: MODULE,
        oldString: '\tКонецЕсли;',
        newString: '\tКонецЕсли;',
      }),
    (error) => error.code === 'NO_CHANGE',
  )
  const doubled = 'Процедура А()\r\n\tх = 1;\r\n\tх = 1;\r\nКонецПроцедуры\r\n'
  const doubledRange = firstMethodRange(doubled)
  assert.throws(
    () => applyGuardedEdit({ ...doubledRange, text: doubled, oldString: 'х = 1;', newString: 'х = 2;' }),
    (error) => error.code === 'OLD_AMBIGUOUS',
  )
})

test('a stale fragment version is refused before any write', () => {
  const range = firstMethodRange()
  assert.throws(
    () =>
      applyGuardedEdit({
        ...range,
        text: MODULE,
        oldString: '\tСообщить("единица");',
        newString: '\tСообщить("другое");',
        expectVersion: 'deadbeefdeadbeef',
      }),
    (error) => error.code === 'TARGET_CHANGED',
  )

  const fragment = MODULE.split('\r\n').slice(range.startLine - 1, range.endLine).join('\r\n')
  const ok = applyGuardedEdit({
    ...range,
    text: MODULE,
    oldString: '\tСообщить("единица");',
    newString: '\tСообщить("другое");',
    expectVersion: fingerprint(fragment),
  })
  assert.match(ok.text, /Сообщить\("другое"\)/)
})

test('an edit that breaks the method skeleton is refused', () => {
  const range = firstMethodRange()
  assert.throws(
    () =>
      applyGuardedEdit({
        ...range,
        text: MODULE,
        oldString: 'КонецПроцедуры',
        newString: '',
      }),
    (error) => {
      assert.equal(error.code, 'STRUCTURE_BROKEN')
      return true
    },
  )
  assert.throws(
    () =>
      applyGuardedEdit({
        ...range,
        text: MODULE,
        oldString: 'Процедура Первая(Значение)',
        newString: 'Процедура Третья(Значение)',
      }),
    (error) => error.code === 'STRUCTURE_BROKEN',
  )
  assert.throws(
    () =>
      applyGuardedEdit({
        ...range,
        text: MODULE,
        oldString: '\tКонецЕсли;',
        newString: '\tКонецЕсли;\r\nПроцедура Вставка()\r\nКонецПроцедуры',
      }),
    (error) => error.code === 'STRUCTURE_BROKEN',
  )
})

test('invalid ranges are rejected with TARGET_INVALID', () => {
  assert.throws(
    () => applyGuardedEdit({ text: MODULE, startLine: 0, endLine: 3, oldString: 'а', newString: 'б' }),
    (error) => error.code === 'TARGET_INVALID',
  )
  assert.throws(
    () => applyGuardedEdit({ text: MODULE, startLine: 5, endLine: 2, oldString: 'а', newString: 'б' }),
    (error) => error.code === 'TARGET_INVALID',
  )
  assert.throws(
    () => applyGuardedEdit({ text: MODULE, startLine: 1, endLine: 2, oldString: '', newString: 'б' }),
    (error) => error.code === 'OLD_EMPTY',
  )
})

test('structuralProblem compares outlines directly', () => {
  const before = parseOutline(MODULE)
  const afterRename = parseOutline(MODULE.replace('Процедура Первая', 'Процедура Другая'))
  assert.match(structuralProblem(before, afterRename, null), /переименован/)
  assert.equal(structuralProblem(before, parseOutline(MODULE), null), null)
})

test('skeleton counts ignore method-looking lines inside multi-line strings', async () => {
  const { skeletonCounts } = await import('../plugin/host/edit.js')
  const plain = skeletonCounts('Процедура А()\nКонецПроцедуры\n')
  const withString = skeletonCounts('Процедура А()\n\tТекст = "ВЫБРАТЬ\nПроцедура Ложная()\nКонецПроцедуры";\nКонецПроцедуры\n')
  assert.deepEqual(withString, plain, 'строковый литерал не должен добавлять объявлений и терминаторов')
})
