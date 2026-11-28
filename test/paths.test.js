import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { PathPolicyError, isInside, resolveUnderRoot, selectRoot } from '../plugin/host/paths.js'

/** Build a throwaway codebase: one module plus one nested directory. */
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-1c-'))
  mkdirSync(join(root, 'CommonModules'), { recursive: true })
  writeFileSync(join(root, 'CommonModules', 'Module.bsl'), 'Процедура Тест()\r\nКонецПроцедуры\r\n', 'utf8')
  return root
}

test('isInside treats the root itself as inside and rejects prefix collisions', () => {
  assert.equal(isInside('/a/b', '/a/b'), true)
  assert.equal(isInside('/a/b', '/a/b/c/Module.bsl'), true)
  assert.equal(isInside('/a/b', '/a/bc/Module.bsl'), false)
})

test('resolveUnderRoot joins a clean relative path', () => {
  const root = fixture()
  assert.equal(resolveUnderRoot(root, 'CommonModules/Module.bsl'), join(root, 'CommonModules/Module.bsl'))
  assert.equal(resolveUnderRoot(root, ''), root)
  assert.equal(resolveUnderRoot(root, '/CommonModules/'), join(root, 'CommonModules'))
})

test('resolveUnderRoot rejects traversal with a typed error', () => {
  const root = fixture()
  assert.throws(() => resolveUnderRoot(root, '../etc/passwd'), (error) => {
    assert.ok(error instanceof PathPolicyError)
    assert.equal(error.code, 'PATH_ESCAPE')
    return true
  })
  assert.throws(() => resolveUnderRoot(root, 'CommonModules/../../x'), PathPolicyError)
})

test('resolveUnderRoot rejects a symlink that escapes the root', () => {
  const root = fixture()
  const outside = mkdtempSync(join(tmpdir(), 'dsh-1c-outside-'))
  writeFileSync(join(outside, 'secret.bsl'), '// secret', 'utf8')
  symlinkSync(join(outside, 'secret.bsl'), join(root, 'link.bsl'))
  assert.throws(() => resolveUnderRoot(root, 'link.bsl'), (error) => {
    assert.equal(error.code, 'PATH_ESCAPE')
    return true
  })
})

test('selectRoot addresses roots by index, by path, and by default', () => {
  const roots = ['/base/one', '/base/two']
  assert.equal(selectRoot(roots, undefined), '/base/one')
  assert.equal(selectRoot(roots, 1), '/base/two')
  assert.equal(selectRoot(roots, '1'), '/base/two')
  assert.equal(selectRoot(roots, '/base/two/'), '/base/two')
  assert.throws(() => selectRoot(roots, '/etc'), (error) => {
    assert.equal(error.code, 'ROOT_UNKNOWN')
    return true
  })
  assert.throws(() => selectRoot(roots, 7), PathPolicyError)
  assert.throws(() => selectRoot([], 0), PathPolicyError)
})
