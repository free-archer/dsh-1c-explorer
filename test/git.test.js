import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { clearGitCache, gitChanges, gitFileDiff, outputText, parsePorcelain } from '../plugin/host/git.js'

/**
 * Remove a temporary repository.
 *
 * `fs.rmSync` gives up with EPERM on Windows when a git object carries the
 * read-only attribute; clearing attributes first keeps the suite green instead of
 * failing inside a `finally` block after the assertions already passed.
 * @param {string} path - directory to remove.
 */
function forceRemove(path) {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    return
  } catch {}
  const stack = [path]
  while (stack.length > 0) {
    const current = stack.pop()
    let info
    try {
      info = statSync(current)
    } catch {
      continue
    }
    if (info.isDirectory()) {
      for (const name of readdirSync(current)) stack.push(join(current, name))
    } else {
      try {
        chmodSync(current, 0o666)
      } catch {}
    }
  }
  rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
}

/**
 * Git is an optional capability: on a machine without it the review surface is
 * simply absent, so these tests skip instead of failing the suite.
 */
let gitAvailable = true
try {
  execFileSync('git', ['--version'], { stdio: 'ignore' })
} catch {
  gitAvailable = false
}
/** Options fragment that either runs the test or reports it as skipped. */
const gitOpts = gitAvailable ? {} : { skip: 'git не установлен в окружении' }

/** Run one git command in a repository. */
function run(repo, args) {
  return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' })
}

/**
 * A repository with a 1C dump in `src/`: the codebase root is a SUBDIRECTORY of
 * the repository, which is the case that breaks naive path handling.
 */
function repository() {
  const repo = mkdtempSync(join(tmpdir(), 'bslx-git-'))
  const root = join(repo, 'src')
  mkdirSync(join(root, 'CommonModules', 'Модуль'), { recursive: true })
  writeFileSync(
    join(root, 'CommonModules', 'Модуль', 'Module.bsl'),
    'Процедура Тест()\r\n\tСообщить("1");\r\nКонецПроцедуры\r\n',
    'utf8',
  )
  writeFileSync(join(repo, 'README.md'), 'вне корня кодовой базы\r\n', 'utf8')
  run(repo, ['init', '-q'])
  run(repo, ['add', '-A'])
  run(repo, ['-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', 'init'])
  return { repo, root }
}

test('parsePorcelain reads statuses, renames and untracked files', () => {
  const parsed = parsePorcelain(' M a.bsl\0?? b.bsl\0RM new.bsl\0old.bsl\0A  c.bsl\0')
  assert.deepEqual(parsed.map((entry) => [entry.path, entry.origPath, entry.kind]), [
    ['a.bsl', null, 'modified'],
    ['b.bsl', null, 'untracked'],
    ['new.bsl', 'old.bsl', 'renamed'],
    ['c.bsl', null, 'added'],
  ])
  assert.equal(parsed[0].staged, false)
  assert.equal(parsed[0].unstaged, true)
  assert.equal(parsed[3].staged, true)
  assert.equal(parsed[3].unstaged, false)
  assert.equal(parsed[1].staged, false)
})

test('git output is read from a string, a Buffer and a { stdout } envelope', () => {
  // The DSH host resolved promisified `execFile` to the raw string; destructuring
  // `{ stdout }` from it produced undefined and every repository answered 500.
  assert.equal(outputText('C:/repo'), 'C:/repo')
  assert.equal(outputText({ stdout: 'C:/repo' }), 'C:/repo')
  assert.equal(outputText(Buffer.from('C:/repo', 'utf8')), 'C:/repo')
  assert.equal(outputText(undefined), null)
  assert.equal(outputText(null), null)
  assert.equal(outputText({}), null)
  assert.equal(outputText(42), null)
})

test('gitChanges lists root-relative paths and hides files outside the root', gitOpts, async () => {
  const { repo, root } = repository()
  try {
    writeFileSync(join(root, 'CommonModules', 'Модуль', 'Module.bsl'), 'Процедура Тест()\r\nКонецПроцедуры\r\n', 'utf8')
    mkdirSync(join(root, 'CommonModules', 'Новый'))
    writeFileSync(join(root, 'CommonModules', 'Новый', 'Module.bsl'), 'Процедура Новая()\r\nКонецПроцедуры\r\n', 'utf8')
    writeFileSync(join(repo, 'README.md'), 'вне корня кодовой базы, но изменено\r\n', 'utf8')

    const status = await gitChanges(root)
    assert.equal(status.available, true)
    // git prints the canonical spelling: an 8.3 `LOCAL_~1` root arrives expanded.
    assert.equal(status.repoRoot, realpathSync.native(repo))
    assert.deepEqual(status.files.map((file) => [file.path, file.kind, file.unstaged]), [
      ['CommonModules/Модуль/Module.bsl', 'modified', true],
      ['CommonModules/Новый/Module.bsl', 'untracked', true],
    ])
    // README.md lives above the codebase root: it is not part of this explorer.
    assert.equal(status.files.some((file) => file.path.endsWith('README.md')), false)
  } finally {
    forceRemove(repo)
  }
})

test('gitFileDiff returns the HEAD text, the working copy and the deleted case', gitOpts, async () => {
  const { repo, root } = repository()
  try {
    const rel = 'CommonModules/Модуль/Module.bsl'
    writeFileSync(join(root, ...rel.split('/')), 'Процедура Тест()\r\n\tСообщить("2");\r\nКонецПроцедуры\r\n', 'utf8')
    const diff = await gitFileDiff(root, rel)
    assert.equal(diff.available, true)
    assert.match(diff.head, /^[0-9a-f]+$/)
    assert.equal(diff.base.exists, true)
    assert.match(diff.base.text, /Сообщить\("1"\)/)
    assert.match(diff.current.text, /Сообщить\("2"\)/)

    // A file that is not in HEAD yet has no old side at all.
    const fresh = 'CommonModules/Модуль/Новый.bsl'
    writeFileSync(join(root, ...fresh.split('/')), 'Процедура Новый()\r\nКонецПроцедуры\r\n', 'utf8')
    const added = await gitFileDiff(root, fresh)
    assert.equal(added.base.exists, false)
    assert.equal(added.current.exists, true)

    // A deleted file still has a HEAD side: the comparison must not need the file.
    rmSync(join(root, ...rel.split('/')))
    const deleted = await gitFileDiff(root, rel)
    assert.equal(deleted.current.exists, false)
    assert.match(deleted.base.text, /Сообщить\("1"\)/)
  } finally {
    forceRemove(repo)
  }
})

test('gitFileDiff compares a renamed file with its previous path', gitOpts, async () => {
  const { repo, root } = repository()
  try {
    const before = 'CommonModules/Модуль/Module.bsl'
    const after = 'CommonModules/Модуль/Module2.bsl'
    run(repo, ['mv', `src/${before}`, `src/${after}`])
    const diff = await gitFileDiff(root, after, { basePath: before })
    assert.equal(diff.base.exists, true)
    assert.match(diff.base.text, /Процедура Тест/)
    assert.equal(diff.current.exists, true)
  } finally {
    forceRemove(repo)
  }
})

test('git review reports "not a repository" instead of failing', async () => {
  const outside = mkdtempSync(join(tmpdir(), 'bslx-nogit-'))
  try {
    clearGitCache()
    const status = await gitChanges(outside)
    assert.equal(status.available, false)
    assert.equal(status.repoRoot, null)
    assert.match(status.reason, /git-репозиторий/)
    const diff = await gitFileDiff(outside, 'Module.bsl')
    assert.equal(diff.available, false)
  } finally {
    forceRemove(outside)
  }
})

test('git paths cannot escape the codebase root', gitOpts, async () => {
  const { repo, root } = repository()
  try {
    await assert.rejects(() => gitFileDiff(root, '../README.md'), (error) => error.code === 'PATH_ESCAPE')
  } finally {
    forceRemove(repo)
  }
})
