import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import test from 'node:test'

/**
 * These assertions need devDependencies (esbuild + react + react-dom). A fresh
 * checkout of the handover archive has no `node_modules`, so a missing dependency
 * SKIPS the suite with a reason instead of failing it — `npm test` must stay green
 * for someone who only wants to install the prebuilt bundle.
 */
let build
let createElement
let renderToStaticMarkup
let skipReason = null
try {
  ;({ build } = await import('esbuild'))
  ;({ createElement } = await import('react'))
  ;({ renderToStaticMarkup } = await import('react-dom/server'))
} catch (error) {
  skipReason = `нужны devDependencies (npm install): ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`
}
/** Options fragment that either runs the test or reports it as skipped. */
const renderOpts = skipReason === null ? {} : { skip: skipReason }

/**
 * Render-level smoke test for the tab body.
 *
 * The client bundle is only ever executed in a browser, so this test compiles the
 * same JSX with esbuild for Node and renders it to a static string. It catches the
 * failures a build cannot: a hook order mistake, a missing prop path, a component
 * that throws on its first render (when every fetch is still pending).
 */
// `URL.pathname` keeps the leading slash on Windows (`/C:/repo/`), so joining it
// produced `C:\C:\repo\.tmp-render` and the suite died before its first test.
const ROOT = fileURLToPath(new URL('..', import.meta.url))
/**
 * Compiled artefacts land INSIDE the project on purpose: React stays external, so
 * the temp module must resolve the same `node_modules` copy the test renders with
 * (two React instances would break hooks).
 */
const OUT_DIR = join(ROOT, '.tmp-render')
/** Created on demand: a fresh archive has no build artefacts directory. */
function prepareOutDir() {
  mkdirSync(OUT_DIR, { recursive: true })
}
/** Modules Node resolves at runtime instead of inlining (single React instance). */
const EXTERNAL = ['react', 'react-dom', 'react-dom/server', 'react/jsx-runtime']

/** Compile the tab (and everything it imports) to a temporary ESM module. */
async function compileTab() {
  prepareOutDir()
  const outfile = join(mkdtempSync(join(OUT_DIR, 'tab-')), 'tab.mjs')
  await build({
    entryPoints: [join(ROOT, 'plugin/client/ExplorerTab.jsx')],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: ['node20'],
    jsx: 'automatic',
    external: EXTERNAL,
    logLevel: 'silent',
  })
  return import(pathToFileURL(outfile).href)
}

/** Compiled tab module; null when the devDependencies are missing (tests skip). */
const tab = skipReason === null ? await compileTab() : null

test('the tab renders its empty state without a session', renderOpts, () => {
  const html = renderToStaticMarkup(createElement(tab.ExplorerTab, {}))
  assert.match(html, /class="bslx-root"/)
  // Default palette follows the app theme.
  assert.match(html, /data-bslx-palette="dsh"/)
  // The code font size is handed down as a CSS variable, so changing it does not
  // rebuild the editor (the default is the historical 12.5px).
  assert.match(html, /--bslx-code-font-size:12\.5px/)
  assert.match(html, /1C/)
  assert.match(html, /корень не найден/)
  assert.match(html, /файл не открыт/)
  assert.match(html, /Выбери модуль в дереве слева/)
  assert.match(html, /Загрузка/)
  // The outline toggle lives in the toolbar even when there is no module yet.
  assert.match(html, /Панель методов/)
  // Saving and the git review are part of the toolbar from the start (the save
  // button stays disabled until there is a module with edits).
  assert.match(html, />Сохранить</)
  assert.match(html, />Diff</)
  assert.doesNotMatch(html, /class="bslx-outline-pane"/, 'без модуля пустая колонка методов не нужна')
})

test('the tab renders with a session and no composer actions', renderOpts, () => {
  const html = renderToStaticMarkup(createElement(tab.ExplorerTab, { sessionId: 'session-1' }))
  assert.match(html, /Поиск по кодовой базе/)
  assert.match(html, /Настройки плагина|⚙/)
  assert.doesNotMatch(html, />Чат</, 'без открытого файла цели ещё нет')
})

test('the sidebar layout renders the compact tree pane', renderOpts, () => {
  const html = renderToStaticMarkup(createElement(tab.ExplorerTab, { sessionId: 'session-1', layout: 'sidebar' }))
  assert.match(html, /class="bslx-root bslx-root-sb"/)
  assert.match(html, /data-bslx-pane="tree"/)
  // The toolbar owns the root label and the pane controls of the narrow column.
  assert.match(html, /1C/)
  assert.match(html, /Обновить дерево/)
  assert.match(html, /Настройки плагина/)
  // The tree pane keeps both searches and the tree itself.
  assert.match(html, /Поиск по кодовой базе/)
  assert.match(html, /Объекты 1С/)
  // The editor pane is mounted but hidden by the pane switch, not unmounted.
  assert.match(html, /bslx-sb-code/)
  assert.match(html, /Открой модуль в дереве/)
  // The three-column tab chrome stays out of the sidebar layout.
  assert.doesNotMatch(html, /bslx-outline-pane/)
  assert.doesNotMatch(html, /Выбери модуль в дереве слева/)
  // The narrow panel keeps the methods toggle, and the methods pane starts closed.
  assert.match(html, /aria-label="Панель методов"/)
  // The narrow column also offers the git review; it starts on the tree.
  assert.match(html, /aria-label="Diff"/)
  assert.match(html, /data-bslx-methods="false"/)
  assert.doesNotMatch(html, /class="bslx-sb-outline"/)
})

test('the right-panel body renders the explorer in its sidebar layout', renderOpts, async () => {
  const panel = await compileRightPanelTab()
  const useTabInfo = () => ({ tab: { visible: true }, panel: { id: 'pane-1' } })
  const html = renderToStaticMarkup(
    createElement(panel.ExplorerRightPanelTab, { sessionId: 'session-1', useTabInfo }),
  )
  assert.match(html, /class="bslx-root bslx-root-sb"/)
  assert.match(html, /data-bslx-pane="tree"/)
  // An icon is a real SVG, not a text placeholder.
  const icon = renderToStaticMarkup(createElement(panel.ExplorerIcon, { size: 18 }))
  assert.match(icon, /<svg[^>]*width="18"/)
  // The tab type's guide entry points at the same implementation.
  const definition = panel.rightPanelTabDefinition()
  assert.equal(definition.id, panel.RIGHT_PANEL_TAB_ID)
  assert.equal(definition.kind, '1c-explorer')
  assert.equal(definition.guide[0].icon, panel.ExplorerIcon)
})

test('the diff and settings panels render their content', renderOpts, async () => {
  const panels = await compilePanels()
  const diff = { changed: true, removedCount: 1, addedCount: 2, hunks: [{ startLine: 12, removed: ['старая строка'], added: ['новая строка', 'ещё строка'], truncated: false }] }
  const diffHtml = renderToStaticMarkup(createElement(panels.DiffPanel, { diff, onClose: () => {} }))
  assert.match(diffHtml, /Изменения в файле/)
  assert.match(diffHtml, /−1/)
  assert.match(diffHtml, /\+2/)
  assert.match(diffHtml, /@@ строка 12 @@/)
  assert.match(diffHtml, /- старая строка/)
  assert.match(diffHtml, /\+ новая строка/)
  assert.equal(renderToStaticMarkup(createElement(panels.DiffPanel, { diff: null, onClose: () => {} })), '')

  const settingsHtml = renderToStaticMarkup(
    createElement(panels.SettingsPane, {
      config: { roots: ['/base/src'], enforcement: 'soft', palette: 'vscode-dark' },
      onSave: () => {},
      onClose: () => {},
      busy: false,
      error: null,
    }),
  )
  assert.match(settingsHtml, /Настройки плагина/)
  assert.match(settingsHtml, /значение="soft"|<option value="soft" selected/)
  assert.match(settingsHtml, /\/base\/src/)
  // Palette picker: every preset is offered and the active one is selected.
  assert.match(settingsHtml, /<option value="dsh">/)
  assert.match(settingsHtml, /<option value="zcode">ZCode \(светлая\)/)
  assert.match(settingsHtml, /<option value="vscode-light">VS Code Light\+/)
  assert.match(settingsHtml, /<option value="vscode-dark" selected="">/)
  // Code font size: a slider plus a number field, both bound to the same value.
  assert.match(settingsHtml, /type="range"/)
  assert.match(settingsHtml, /type="number"/)
  assert.match(settingsHtml, /Размер шрифта кода/)
})

test('the git review renders changed files and the side-by-side comparison', renderOpts, async () => {
  const panels = await compilePanels()
  const files = [
    { path: 'CommonModules/А/Module.bsl', origPath: null, index: ' ', worktree: 'M', kind: 'modified', staged: false, unstaged: true },
    { path: 'CommonModules/Б/Module.bsl', origPath: null, index: 'A', worktree: ' ', kind: 'added', staged: true, unstaged: false },
  ]
  const state = { loading: false, error: null, data: { available: true, repoRoot: '/repo', files, truncated: false, reason: null } }
  const html = renderToStaticMarkup(
    createElement(panels.ChangesPane, {
      state,
      activePath: 'CommonModules/А/Module.bsl',
      onOpen: () => {},
      onRefresh: () => {},
      onClose: () => {},
    }),
  )
  assert.match(html, /data-bslx-changes="true"/)
  // Staged and working-tree files are two captioned groups, as in VS Code.
  assert.match(html, /Проиндексировано/)
  assert.match(html, /Изменения/)
  assert.match(html, /CommonModules\/А\/Module\.bsl/)
  assert.match(html, /CommonModules\/Б\/Module\.bsl/)
  assert.match(html, /data-active="true"/)
  // Status letters keep their git meaning.
  assert.match(html, /bslx-change-flag" data-kind="modified">M</)
  assert.match(html, /bslx-change-flag" data-kind="added">A</)

  const empty = renderToStaticMarkup(
    createElement(panels.ChangesPane, {
      state: { loading: false, error: null, data: { available: true, files: [], truncated: false } },
      activePath: null,
      onOpen: () => {},
      onRefresh: () => {},
      onClose: () => {},
    }),
  )
  assert.match(empty, /Изменений нет/)

  const unavailable = renderToStaticMarkup(
    createElement(panels.ChangesPane, {
      state: { loading: false, error: null, data: { available: false, files: [], reason: 'этот корень не входит в git-репозиторий' } },
      activePath: null,
      onOpen: () => {},
      onRefresh: () => {},
      onClose: () => {},
    }),
  )
  assert.match(unavailable, /git-репозиторий/)

  // The comparison aligns the removed line with the line that replaced it.
  const view = {
    path: 'CommonModules/А/Module.bsl',
    loading: false,
    error: null,
    data: {
      available: true,
      head: 'abc1234',
      base: { exists: true, text: 'Процедура А()\r\n\tСообщить("1");\r\nКонецПроцедуры\r\n' },
      current: { exists: true, text: 'Процедура А()\r\n\tСообщить("2");\r\nКонецПроцедуры\r\n' },
    },
  }
  const diffHtml = renderToStaticMarkup(
    createElement(panels.DiffView, { view, onClose: () => {}, onOpenFile: () => {}, onRefresh: () => {} }),
  )
  assert.match(diffHtml, /data-bslx-diffview="true"/)
  assert.match(diffHtml, /abc1234/)
  assert.match(diffHtml, /\+1/)
  assert.match(diffHtml, /data-kind="chg"/)
  // React escapes the quotes of the 1C string literal in the markup.
  assert.match(diffHtml, /Сообщить\(&quot;1&quot;\)/)
  assert.match(diffHtml, /Сообщить\(&quot;2&quot;\)/)
  assert.match(diffHtml, /bslx-diffview-row/)
})

test('the method outline renders rows, badges and the hide button', renderOpts, async () => {
  const panels = await compilePanels()
  const outline = {
    methods: [
      { name: 'Первая', kind: 'procedure', startLine: 6, endLine: 10, exported: false, region: ['ПрограммныйИнтерфейс'] },
      { name: 'Вторая', kind: 'function', startLine: 20, endLine: 30, exported: true, region: [] },
    ],
    regions: [{ name: 'ПрограммныйИнтерфейс', startLine: 1, endLine: 15 }],
  }

  const html = renderToStaticMarkup(
    createElement(panels.OutlinePane, { outline, activeMethod: outline.methods[1], onPick: () => {}, onClose: () => {} }),
  )
  // Header keeps the method count, rows keep kind letter, name, export badge, line, region.
  assert.match(html, /Методы · 2/)
  assert.match(html, /Первая/)
  assert.match(html, /Вторая/)
  assert.match(html, /Экспорт/)
  assert.match(html, /ПрограммныйИнтерфейс/)
  assert.match(html, /Функция Вторая, строки 20–30/)
  assert.equal(html.split('data-active="true"').length - 1, 1, 'подсвечен ровно один — активный метод')
  // The same × hides the panel from its header.
  assert.match(html, /Скрыть панель методов/)

  // Without onClose the header has no × (the panel is not hideable from inside).
  const plain = renderToStaticMarkup(createElement(panels.OutlinePane, { outline, activeMethod: null, onPick: () => {} }))
  assert.doesNotMatch(plain, /Скрыть панель методов/)

  // No module open: the header stays, the body explains the empty state.
  const empty = renderToStaticMarkup(
    createElement(panels.OutlinePane, { outline: null, activeMethod: null, onPick: () => {}, onClose: () => {} }),
  )
  assert.match(empty, /Методы/)
  assert.match(empty, /Нет открытого модуля/)
})

test('the quick-diff chip counts added, modified and removed lines', renderOpts, () => {
  assert.deepEqual(
    tab.quickDiffSummary({ added: [1, 2], modified: [3], removedAt: [{ line: 4, count: 2 }] }),
    { changed: true, added: 2, modified: 1, removed: 2 },
  )
  assert.deepEqual(tab.quickDiffSummary(undefined), { changed: false, added: 0, modified: 0, removed: 0 })
  // A zero-line gap is not a change on its own.
  assert.equal(tab.quickDiffSummary({ added: [], modified: [], removedAt: [{ line: 1, count: 0 }] }).changed, false)
})

test('changed files and the folders above them get git marks', renderOpts, () => {
  // A changed file marks itself; every ancestor folder takes the most severe kind
  // of its subtree. A deleted file has no row in the tree, so its folder is the
  // only place where that change can be seen.
  const marks = tab.gitTreeMarks([
    { path: 'CommonModules/А/Module.bsl', kind: 'untracked' },
    { path: 'CommonModules/Б/Module.bsl', kind: 'modified' },
    { path: 'CommonModules/Удалённый.bsl', kind: 'deleted' },
    { path: 'Root.bsl', kind: 'added' },
    { path: '' },
    null,
  ])
  assert.equal(marks.files.get('CommonModules/А/Module.bsl'), 'untracked')
  assert.equal(marks.files.get('Root.bsl'), 'added')
  assert.equal(marks.folders.get('CommonModules'), 'deleted', 'удаление важнее изменения и нового файла')
  assert.equal(marks.folders.get('CommonModules/А'), 'untracked')
  assert.equal(marks.folders.get('CommonModules/Б'), 'modified')
  assert.equal(marks.folders.has('Root.bsl'), false, 'файл не создаёт папку')
  assert.equal(tab.gitTreeMarks(undefined).files.size, 0)
})

test('the object tree shows the same change marks on objects and modules', renderOpts, () => {
  const result = {
    objects: [{
      root: '/base/src',
      collection: 'CommonModules',
      type: 'Общий модуль',
      name: 'А',
      synonym: 'А',
      path: 'CommonModules/А',
      kind: 'dir',
      modules: ['CommonModules/А/Module.bsl'],
    }],
    truncated: false,
    scanned: 1,
  }
  const changes = tab.gitTreeMarks([{ path: 'CommonModules/А/Module.bsl', kind: 'untracked' }])
  const html = renderToStaticMarkup(createElement(tab.ObjectTree, {
    result,
    busy: false,
    error: null,
    query: 'модуль',
    openKeys: new Set(['/base/src:CommonModules/А']),
    changes,
    onToggle: () => {},
    onOpen: () => {},
  }))
  assert.match(html, /data-change="untracked"/)
  assert.match(html, /bslx-change-badge" data-kind="untracked">U</)
})

test('a refused root is explained in words, not by the host code', renderOpts, () => {
  // The stale-root case is repaired by the tab itself; if repair fails, the panel
  // must say what to do instead of printing ROOT_UNKNOWN.
  assert.match(tab.describeGitFailure({ code: 'ROOT_UNKNOWN' }), /Корень кодовой базы/)
  assert.equal(tab.describeGitFailure(new Error('boom')), 'boom')
  assert.equal(tab.describeGitFailure('plain'), 'plain')
})

test('a call with no definition is explained in words', renderOpts, () => {
  // Platform code has no method in the dump: the module is right, the name is not
  // there, and the notice must say exactly that instead of showing a reason code.
  const callee = { kind: 'module', module: 'ОбщегоНазначения', name: 'НетТакого' }
  assert.match(
    tab.describeDefinitionMiss(callee, { reason: 'method-not-found', module: 'ОбщегоНазначения' }),
    /В модуле ОбщегоНазначения нет метода НетТакого/,
  )
  assert.match(
    tab.describeDefinitionMiss(callee, { reason: 'module-not-found', module: 'Запрос' }),
    /Модуль Запрос не входит в кодовую базу/,
  )
  assert.equal(
    tab.describeDefinitionMiss(callee, { reason: 'not-a-call', chain: 'А.Б.В.Г' }),
    'Определение не найдено: НетТакого',
  )
  // A chain the client could not parse is reported as clicked, not as a code.
  assert.equal(
    tab.describeDefinitionMiss(null, { reason: 'not-a-call', chain: 'А.Б.В.Г' }),
    'Определение не найдено: А.Б.В.Г',
  )
})

test('the methods-column share stays inside its bounds', renderOpts, () => {
  // The divider of the narrow panel may not collapse either side: the code keeps
  // room to be read, the methods list keeps room for a name.
  assert.equal(tab.clampOutlineShare(0.5), 0.5)
  assert.equal(tab.clampOutlineShare(0.95), tab.OUTLINE_SHARE_MAX)
  assert.equal(tab.clampOutlineShare(0.01), tab.OUTLINE_SHARE_MIN)
  assert.equal(tab.clampOutlineShare(Number.NaN), tab.OUTLINE_SHARE_DEFAULT)
  assert.ok(tab.OUTLINE_SHARE_MIN < tab.OUTLINE_SHARE_DEFAULT)
  assert.ok(tab.OUTLINE_SHARE_DEFAULT < tab.OUTLINE_SHARE_MAX)
})

/** Compile the right-panel tab type (it renders the same explorer) the same way. */
async function compileRightPanelTab() {
  prepareOutDir()
  const outfile = join(mkdtempSync(join(OUT_DIR, 'right-panel-')), 'right-panel.mjs')
  await build({
    entryPoints: [join(ROOT, 'plugin/client/RightPanelTab.jsx')],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: ['node20'],
    jsx: 'automatic',
    external: EXTERNAL,
    logLevel: 'silent',
  })
  return import(pathToFileURL(outfile).href)
}

/** Compile the panels module the same way. */
async function compilePanels() {
  prepareOutDir()
  const outfile = join(mkdtempSync(join(OUT_DIR, 'panels-')), 'panels.mjs')
  await build({
    entryPoints: [join(ROOT, 'plugin/client/panels.jsx')],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: ['node20'],
    jsx: 'automatic',
    external: EXTERNAL,
    logLevel: 'silent',
  })
  return import(pathToFileURL(outfile).href)
}

test('the selection action button and right-click menu render', renderOpts, async () => {
  const panels = await compilePanels()
  const target = {
    path: 'CommonModules/Тест/Module.bsl',
    startLine: 2,
    endLine: 4,
    method: 'ОбработкаКоманды',
    directives: ['&НаКлиенте'],
    kind: 'selection',
    fingerprint: 'abcdef0123456789',
  }

  const fab = renderToStaticMarkup(
    createElement(panels.SelectionActionButton, { x: 12, y: 34, title: 'Чат: ОбработкаКоманды', onClick: () => {} }),
  )
  assert.match(fab, /class="bslx-fab"/)
  assert.match(fab, /top:34px/)
  assert.match(fab, /left:12px/)
  assert.match(fab, />Чат</)
  assert.match(fab, /title="Чат: ОбработкаКоманды"/)

  const menu = renderToStaticMarkup(
    createElement(panels.SelectionMenu, {
      x: 100,
      y: 200,
      target,
      containingMethod: { startLine: 2, endLine: 10 },
      onAsk: () => {},
      onSelectMethod: () => {},
      containerRef: { current: null },
    }),
  )
  assert.match(menu, /class="bslx-menu"/)
  assert.match(menu, /ОбработкаКоманды · L2–L4/)
  assert.match(menu, />Чат</)
  assert.match(menu, /Выделить весь метод/)

  // Outside a method the "select the whole method" item disappears.
  const outside = renderToStaticMarkup(
    createElement(panels.SelectionMenu, { x: 0, y: 0, target, containingMethod: null, onAsk: () => {}, onSelectMethod: () => {}, containerRef: { current: null } }),
  )
  assert.doesNotMatch(outside, /Выделить весь метод/)
})
