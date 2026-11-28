import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { searchObjects } from '../plugin/host/codebase.js'

/**
 * Fixture with both 1C layouts: an EDT object (directory + `.mdo` + modules) and
 * a Designer XML descriptor next to a collection directory.
 */
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-1c-obj-'))
  mkdirSync(join(root, 'Catalogs', 'ЗаказПокупателя'), { recursive: true })
  writeFileSync(
    join(root, 'Catalogs', 'ЗаказПокупателя', 'ЗаказПокупателя.mdo'),
    '<?xml version="1.0" encoding="UTF-8"?>\n<mdclass:Catalog xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass">\n'
      + '  <name>CustomerOrder</name>\n  <synonym>\n    <key>ru</key>\n    <value>Заказ покупателя</value>\n  </synonym>\n'
      + '</mdclass:Catalog>\n',
    'utf8',
  )
  writeFileSync(join(root, 'Catalogs', 'ЗаказПокупателя', 'ManagerModule.bsl'), '// менеджер\n', 'utf8')
  writeFileSync(join(root, 'Catalogs', 'ЗаказПокупателя', 'ObjectModule.bsl'), '// объект\n', 'utf8')

  mkdirSync(join(root, 'CommonModules'), { recursive: true })
  writeFileSync(
    join(root, 'CommonModules', 'ОбменДанными.xml'),
    '<CommonModule><Name>Exchange</Name><Synonym><v8:content>Обмен данными</v8:content></Synonym></CommonModule>',
    'utf8',
  )
  return root
}

test('searchObjects finds an EDT object by the Russian synonym and lists its modules', () => {
  const result = searchObjects([fixture()], { query: 'заказ покупателя' })
  assert.equal(result.objects.length, 1)
  const object = result.objects[0]
  assert.equal(object.type, 'Справочник')
  assert.equal(object.synonym, 'Заказ покупателя')
  assert.equal(object.name, 'CustomerOrder')
  assert.deepEqual(object.modules, [
    'Catalogs/ЗаказПокупателя/ObjectModule.bsl',
    'Catalogs/ЗаказПокупателя/ManagerModule.bsl',
  ])
})

test('searchObjects matches the internal name, the type prefix and a Designer XML descriptor', () => {
  const root = fixture()
  assert.equal(searchObjects([root], { query: 'CustomerOrder' }).objects.length, 1)
  assert.equal(searchObjects([root], { query: 'Справочник.CustomerOrder' }).objects.length, 1)
  const common = searchObjects([root], { query: 'обмен' })
  assert.equal(common.objects.length, 1)
  assert.equal(common.objects[0].type, 'Общий модуль')
  assert.equal(common.objects[0].name, 'Exchange')
  assert.equal(common.objects[0].synonym, 'Обмен данными')
  assert.deepEqual(common.objects[0].modules, [])
})

test('searchObjects matches every object of a type when only the type is queried', () => {
  const root = fixture()
  const catalogs = searchObjects([root], { query: 'справочник' })
  assert.deepEqual(catalogs.objects.map((object) => object.name), ['CustomerOrder'])
})

test('searchObjects returns an empty answer for an empty query', () => {
  assert.deepEqual(searchObjects([fixture()], { query: '   ' }), { objects: [], truncated: false, scanned: 0 })
})
