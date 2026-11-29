import assert from 'node:assert/strict'
import test from 'node:test'

import { expandedPaths, pickView, rememberView } from '../plugin/client/view-state.js'

/**
 * The panel keeps its view in memory only (D10 reasoning): switching chats must
 * show the module the user was reading, but nothing about a reading position is
 * written to disk. These tests pin the store's contract — normalization, the
 * "last view wins while its root is allowed" rule, and the root-keyed scope that
 * keeps two surfaces and two workspaces apart.
 */

test('a remembered view is normalized and found by its root', () => {
  rememberView('sidebar', {
    rootPath: '/base/src',
    expanded: ['CommonModules', '', 42, 'CommonModules/А'],
    activePath: 'CommonModules/А/Module.bsl',
    cursor: { line: 12.9, ch: -3 },
    scrollTop: 240,
    pane: 'code',
    outlineOpen: true,
    outlineShare: 0.5,
    draft: 'Процедура А()\n',
    baseHash: 'abc123',
  })
  const view = pickView('sidebar', ['/base/src'])
  assert.equal(view.rootPath, '/base/src')
  assert.deepEqual(view.expanded, ['CommonModules', 'CommonModules/А'])
  assert.equal(view.activePath, 'CommonModules/А/Module.bsl')
  assert.deepEqual(view.cursor, { line: 12, ch: 0 }, 'строка и колонка приводятся к целым в допустимых границах')
  assert.equal(view.scrollTop, 240)
  assert.equal(view.pane, 'code')
  assert.equal(view.outlineOpen, true)
  assert.equal(view.outlineShare, 0.5)
  assert.equal(view.draft, 'Процедура А()\n')
  assert.equal(view.baseHash, 'abc123')
})

test('the last view wins while its root is still allowed', () => {
  rememberView('sidebar', { rootPath: '/a/src', activePath: 'A.bsl', expanded: [] })
  rememberView('sidebar', { rootPath: '/b/src', activePath: 'B.bsl', expanded: [] })
  assert.equal(pickView('sidebar', ['/a/src', '/b/src']).activePath, 'B.bsl', 'последний корень главнее порядка')
  assert.equal(pickView('sidebar', ['/a/src']).activePath, 'A.bsl', 'корень прошлой сессии всё ещё разрешён')
  assert.equal(pickView('sidebar', ['/c/src']), null, 'чужой корень не восстанавливается')
  assert.deepEqual(pickView('sidebar', []), null)
})

test('a surface and a workspace never share a remembered view', () => {
  rememberView('tab', { rootPath: '/a/src', activePath: 'Tab.bsl', expanded: [] })
  rememberView('sidebar', { rootPath: '/a/src', activePath: 'Panel.bsl', expanded: [] })
  assert.equal(pickView('tab', ['/a/src']).activePath, 'Tab.bsl')
  assert.equal(pickView('sidebar', ['/a/src']).activePath, 'Panel.bsl')
  rememberView('tab', { rootPath: '/other/src', activePath: 'Other.bsl', expanded: [] })
  assert.equal(pickView('sidebar', ['/other/src']), null, 'вкладка не подсовывает панели свой файл')
})

test('a malformed view is ignored instead of corrupting the next restore', () => {
  rememberView('malformed', null)
  rememberView('malformed', { rootPath: '', activePath: 'x' })
  rememberView('malformed', { rootPath: 42 })
  assert.equal(pickView('malformed', ['/base/src']), null)
  rememberView('malformed', { rootPath: '/base/src' })
  const view = pickView('malformed', ['/base/src'])
  assert.equal(view.activePath, null)
  assert.deepEqual(view.expanded, [])
  assert.equal(view.draft, null)
  assert.equal(view.pane, 'tree', 'неизвестная панель — это дерево, а не пустой экран')
})

test('the store keeps a bounded number of roots', () => {
  for (let index = 0; index < 20; index += 1) {
    rememberView('probe', { rootPath: `/root-${index}/src`, activePath: `M${index}.bsl`, expanded: [] })
  }
  assert.equal(pickView('probe', ['/root-0/src']), null, 'самый старый корень вытеснен')
  assert.equal(pickView('probe', ['/root-19/src']).activePath, 'M19.bsl')
})

test('expanded folders lose the unstable root index', () => {
  const expanded = new Set([
    '0::CommonModules',
    '0::CommonModules/А',
    '1::Другое',
    '0::',
    'неверный ключ',
  ])
  assert.deepEqual(expandedPaths(expanded, 0), ['CommonModules', 'CommonModules/А'])
  assert.deepEqual(expandedPaths(expanded, 1), ['Другое'])
  assert.deepEqual(expandedPaths(expanded, 2), [])
  assert.deepEqual(expandedPaths(null, 0), [])
})
