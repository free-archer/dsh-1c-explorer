/**
 * The 1C explorer tab: codebase tree, highlighted module, method outline, and the
 * targeted "ask the agent" flow.
 *
 * The tab is a `conversation.view` entry, which is why it receives `sessionId`
 * and the composer's `inputActions`: the picked fragment becomes a message either
 * pre-filled into the composer («Вставить в чат») or submitted straight away
 * («Отправить»), and the host is told what the user is looking at through
 * `/api/focus` so short replies stay addressed.
 *
 * Change review: the tab keeps the text it loaded (`baseline`) and polls
 * `/api/stat`; when the file changes on disk (the agent just edited it) the
 * toolbar offers «Файл изменился — показать», which re-reads the module, shows a
 * line diff and selects the changed range.
 *
 * Two newer surfaces live next to that flow:
 *   - the module is editable — «Сохранить» / Ctrl+S writes it back through
 *     `POST /api/file`, guarded by the hash of the version that was opened;
 *   - «Diff» opens the git review: a column of changed files (`/api/git/status`)
 *     and, for the clicked file, a side-by-side comparison with `HEAD`
 *     (`/api/git/diff`). The same `HEAD` text marks added/removed/changed lines in
 *     the editor while the user types.
 *
 * Reading position: the panel remembers the open module, the expanded folders and
 * the caret per codebase root (`./view-state.js`). Switching chats in the same
 * workspace finds that view again, so the file does not close and the caret stays
 * where it was; the snapshot lives in memory only and never on disk.
 *
 * Navigation: Ctrl/Cmd+click (or F12) on a call follows it. A method of the open
 * module is answered from the live buffer, a dotted call (`ОбщийМодуль.Метод`,
 * `Справочники.Объект.Метод`) through `GET /api/definition`, which finds the
 * declaring module in the code base. `Alt+←`/`Alt+→` walk that jump history
 * (`./navigation-history.js`).
 *
 * @module dsh-1c-explorer/client/ExplorerTab
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { ENFORCEMENT, buildTarget, renderPromptMessage } from '../shared/bsl-context.js'
import { diffLines, lineDiff, lineMarks } from '../shared/bsl-diff.js'
import { parseCallee } from '../shared/bsl-navigation.js'
import { findMethod } from '../shared/bsl-outline.js'
import { CODE_FONT_SIZE } from '../shared/ui-prefs.js'
import { apiDelete, apiGet, apiPost } from './api.js'
import {
  applyDiffMarks,
  createEditor,
  editorOutline,
  placeCaret,
  resetEditorText,
  restoreEditorPosition,
  selectLines,
} from './editor.js'
import { createHistory } from './navigation-history.js'
import {
  ChangesPane,
  DiffPanel,
  DiffView,
  OutlinePane,
  SelectionActionButton,
  SelectionMenu,
  SettingsPane,
} from './panels.jsx'
import { expandedPaths, pickView, rememberView } from './view-state.js'

/** Rows one directory listing returns; deeper clicks re-fetch. */
const TREE_PAGE = 500

/** Listings and expansion state are keyed per root: several roots can share paths. */
const treeKey = (rootIndex, path) => `${rootIndex}::${path}`
/** How often the open module is checked for external changes. */
const STALE_POLL_MS = 8000
/** How long after the last keystroke the git line marks are recomputed. */
const MARKS_DEBOUNCE_MS = 320

/**
 * Counts of the quick-diff marks, for the toolbar's "this file changed" chip.
 * `removed` counts lines that no longer exist, not the gaps.
 * @param {{ added?: number[], modified?: number[], removedAt?: Array<{ line: number, count: number }> }} marks - quick-diff marks.
 * @returns {{ changed: boolean, added: number, modified: number, removed: number }} summary.
 */
export function quickDiffSummary(marks) {
  const added = Array.isArray(marks?.added) ? marks.added.length : 0
  const modified = Array.isArray(marks?.modified) ? marks.modified.length : 0
  const removed = Array.isArray(marks?.removedAt)
    ? marks.removedAt.reduce((sum, gap) => sum + (Number.isFinite(gap?.count) ? gap.count : 0), 0)
    : 0
  return { changed: added + modified + removed > 0, added, modified, removed }
}

/**
 * Turn a failed git request into a sentence for the panel.
 *
 * `ROOT_UNKNOWN` means the cached root is no longer one the host allows for this
 * session — the tab is usually recovering from it already (see `withFreshRoot`),
 * so the message names the fix instead of showing the raw host code.
 * @param {unknown} cause - thrown host error.
 * @returns {string} human-facing text.
 */
export function describeGitFailure(cause) {
  const code = cause !== null && typeof cause === 'object' ? cause.code : null
  if (code === 'ROOT_UNKNOWN') {
    return 'Корень кодовой базы этой сессии изменился. Нажмите ⟳, чтобы перечитать список, или откройте модуль заново.'
  }
  return cause instanceof Error ? cause.message : String(cause)
}

/**
 * Explain, in words, why a clicked call has no definition.
 *
 * The most useful distinction is "the module is right, the method is not in it":
 * that is the normal answer for platform code (`Справочники.Товары.НайтиПоРеквизиту`),
 * and it must not read like a broken plugin.
 *
 * @param {{ name?: string } | null} callee - parsed chain.
 * @param {object | null} answer - `/definition` body.
 * @returns {string} one sentence for the notice line.
 */
export function describeDefinitionMiss(callee, answer) {
  const module = typeof answer?.module === 'string' ? answer.module : null
  const name = callee?.name ?? answer?.chain ?? ''
  if (answer?.reason === 'method-not-found' && module !== null) {
    return `В модуле ${module} нет метода ${name}`
  }
  if (answer?.reason === 'module-not-found' && module !== null) {
    return `Модуль ${module} не входит в кодовую базу`
  }
  return `Определение не найдено: ${name}`
}

/**
 * CodeMirror keeps the document with `\n` line endings; files may use CRLF. Every
 * comparison (dirty check, diff, save) goes through this form, so a CRLF module
 * is not reported as "every line changed" after a round trip.
 * @param {string | null | undefined} text - text to normalize.
 * @returns {string} LF-only text.
 */
function lfText(text) {
  return typeof text === 'string' ? text.replace(/\r\n/g, '\n') : ''
}

/**
 * Which surface last published the "current editor target" per Session. The
 * conversation tab and the right-panel tab can be mounted at once, so only the
 * owner may clear the target — otherwise opening an empty panel would wipe the
 * selection the other surface just announced.
 */
const focusOwners = new Map()

/**
 * Best-effort clipboard copy. The right panel may have no composer to deliver
 * into, so the composed request is copied instead of being lost.
 * @param {string} text - the request text.
 * @returns {Promise<boolean>} whether the browser accepted the write.
 */
function copyText(text) {
  if (typeof navigator === 'undefined' || navigator.clipboard === undefined) return Promise.resolve(false)
  return navigator.clipboard.writeText(text).then(() => true, () => false)
}

/**
 * Bounds of the methods-column share in the right panel. Neither side may
 * collapse: the outline keeps a readable minimum, the code keeps the rest.
 */
export const OUTLINE_SHARE_MIN = 0.22
/** Upper bound of the same share. */
export const OUTLINE_SHARE_MAX = 0.7
/** Share the right panel starts with (and returns to on a double click). */
export const OUTLINE_SHARE_DEFAULT = 0.44

/**
 * Clamp a pointer-derived share to the allowed range.
 * @param {number} share - wanted fraction of the body width (0..1).
 * @returns {number} the share to apply.
 */
export function clampOutlineShare(share) {
  if (!Number.isFinite(share)) return OUTLINE_SHARE_DEFAULT
  return Math.min(OUTLINE_SHARE_MAX, Math.max(OUTLINE_SHARE_MIN, share))
}

/**
 * Severity of a git change kind when it propagates to parent folders: a folder
 * with a deleted file must not look "added", whatever else is inside it.
 */
const CHANGE_SEVERITY = { conflicted: 5, deleted: 4, renamed: 3, modified: 2, copied: 2, added: 1, untracked: 1 }

/** One-letter status for a tree row (the tree knows the kind, not the XY codes). */
const CHANGE_LETTER = { modified: 'M', added: 'A', deleted: 'D', renamed: 'R', copied: 'C', untracked: 'U', conflicted: '!' }

/**
 * Turn the changed-files list into tree marks.
 *
 * A changed file marks itself, and every directory above it gets the most severe
 * kind of its subtree — that is the "where did anything change" trail the user
 * needs before opening a single file. Deleted files are not in the tree at all,
 * so their only visible mark IS the folder trail.
 *
 * @param {Array<{ path: string, kind: string }>} files - changed files (root-relative paths).
 * @returns {{ files: Map<string, string>, folders: Map<string, string> }} kind per path.
 */
export function gitTreeMarks(files) {
  const fileMarks = new Map()
  const folderMarks = new Map()
  for (const file of Array.isArray(files) ? files : []) {
    if (file === null || typeof file !== 'object' || typeof file.path !== 'string') continue
    const kind = typeof file.kind === 'string' ? file.kind : 'modified'
    fileMarks.set(file.path, kind)
    const severity = CHANGE_SEVERITY[kind] ?? 1
    const parts = file.path.split('/')
    for (let index = 1; index < parts.length; index += 1) {
      const folder = parts.slice(0, index).join('/')
      const previous = folderMarks.get(folder)
      if (previous === undefined || severity > (CHANGE_SEVERITY[previous] ?? 0)) folderMarks.set(folder, kind)
    }
  }
  return { files: fileMarks, folders: folderMarks }
}

/**
 * Toolbar chip that answers "does THIS file differ from HEAD, and if not, why is
 * nothing highlighted". A changed file needs a visible way into the comparison;
 * an unchanged one needs to say so instead of leaving the user guessing.
 *
 * @param {object} props - chip props.
 * @param {{ changed: boolean, added: number, removed: number }} props.summary - quick-diff counts.
 * @param {boolean} props.problem - the HEAD text could not be read (or the file is changed but has no base).
 * @param {string | null} props.error - readiness failure text, when known.
 * @param {() => void} props.onOpen - open the comparison of the current file.
 * @param {() => void} props.onRetry - re-read the HEAD version.
 */
function QuickDiffChip({ summary, problem, error, onOpen, onRetry }) {
  if (problem) {
    return (
      <button
        type={'button'}
        className={'bslx-qdiff'}
        data-kind={'warn'}
        title={error === null
          ? 'Не удалось прочитать версию HEAD — подсветка изменений недоступна. Нажмите, чтобы повторить.'
          : `${error} Нажмите, чтобы повторить.`}
        onClick={onRetry}
      >
        ⚠ нет подсветки
      </button>
    )
  }
  return (
    <button
      type={'button'}
      className={'bslx-qdiff'}
      data-kind={summary.changed ? 'changed' : 'clean'}
      title={summary.changed
        ? `Файл изменён против HEAD: +${summary.added} / −${summary.removed}. Нажмите, чтобы открыть сравнение.`
        : 'Файл совпадает с HEAD — изменений нет. Подсветка появится, как только файл изменится.'}
      onClick={onOpen}
      disabled={!summary.changed}
    >
      {summary.changed ? `изменён +${summary.added} −${summary.removed}` : 'нет изменений'}
    </button>
  )
}

/** One tree row; `change` is the git kind of this exact path (file or folder trail). */
function TreeNode({ entry, depth, activePath, expanded, rootIndex = 0, change = null, onToggle, onOpen }) {
  const isDir = entry.kind === 'dir'
  const isOpen = expanded.has(`${rootIndex}::${entry.path}`)
  return (
    <button
      type={'button'}
      className={'bslx-node'}
      data-kind={entry.kind}
      data-change={change ?? 'none'}
      data-active={!isDir && activePath === entry.path ? 'true' : 'false'}
      style={{ paddingLeft: `${8 + depth * 12}px` }}
      onClick={() => (isDir ? onToggle(entry.path) : onOpen(entry.path))}
      title={change === null ? entry.path : `${entry.path} — изменён (${change})`}
    >
      <span className={'bslx-caret'}>{isDir ? (isOpen ? '▾' : '▸') : ''}</span>
      <span className={'bslx-name'}>{entry.name}</span>
      {change === null ? null : (
        <span className={'bslx-change-badge'} data-kind={change}>{isDir ? '●' : CHANGE_LETTER[change] ?? '•'}</span>
      )}
    </button>
  )
}

/** The prompt dialog for one target. */
function AskDialog({ target, enforcement, onClose, onDraft, onSend, busy }) {
  const [task, setTask] = useState('')
  const [error, setError] = useState(null)
  const areaRef = useRef(null)

  useEffect(() => {
    areaRef.current?.focus()
  }, [])

  const run = (action) => {
    if (task.trim() === '') {
      setError('Опиши задачу — иначе агенту нечего делать с фрагментом')
      return
    }
    setError(null)
    action(renderPromptMessage(target, { task, enforcement }))
  }

  return (
    <div className={'bslx-modal'} role={'dialog'} aria-modal={'true'} aria-label={'Запрос к агенту'}>
      <div className={'bslx-modal-box'}>
        <div className={'bslx-modal-head'}>
          <strong>Запрос по фрагменту</strong>
          <button type={'button'} className={'bslx-icon'} onClick={onClose} aria-label={'Закрыть'}>×</button>
        </div>
        <div className={'bslx-chips'}>
          <span className={'bslx-chip'}>{target.path}</span>
          <span className={'bslx-chip'}>
            {target.method === null
              ? target.kind === 'file' ? 'весь файл' : 'выделение'
              : `${target.method}${target.directives.length > 0 ? ` ${target.directives.join(' ')}` : ''}`}
          </span>
          <span className={'bslx-chip'}>L{target.startLine}–L{target.endLine}</span>
          <span className={'bslx-chip'} data-kind={'mode'}>
            {enforcement === ENFORCEMENT.strict ? 'строгий режим' : 'мягкий режим'}
          </span>
        </div>
        <textarea
          ref={areaRef}
          className={'bslx-textarea'}
          placeholder={'Что сделать с этим кодом? Например: добавь проверку на пустой Отказ и логирование'}
          value={task}
          rows={4}
          onChange={(event) => setTask(event.target.value)}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
              event.preventDefault()
              run(onSend)
            }
          }}
        />
        {error === null ? null : <div className={'bslx-error'}>{error}</div>}
        <div className={'bslx-modal-actions'}>
          <span className={'bslx-hint'}>Ctrl+Enter — отправить</span>
          <button type={'button'} className={'bslx-btn'} onClick={() => run(onDraft)} disabled={busy}>
            Вставить в чат
          </button>
          <button type={'button'} className={'bslx-btn bslx-btn-primary'} onClick={() => run(onSend)} disabled={busy}>
            Отправить
          </button>
        </div>
      </div>
    </div>
  )
}

/**
 * Module file label for one object row: `ObjectModule` for a module, and
 * `Форма.Модуль` for a form module (the parent directory disambiguates).
 */
function moduleLabel(path) {
  const base = path.slice(path.lastIndexOf('/') + 1).replace(/\.(bsl|os)$/i, '')
  if (base !== 'Module') return base
  // Форменный модуль лежит в `<Объект>/Forms/<Форма>/Module.bsl` — имя формы и есть подпись.
  const parts = path.split('/')
  return parts.length > 1 ? parts[parts.length - 2] : base
}

/** Search across the codebase text (function names included). */
function SearchPane({ sessionId, onOpen }) {
  const [query, setQuery] = useState('')
  const [result, setResult] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  const run = async () => {
    if (query.trim() === '') return
    setBusy(true)
    setError(null)
    try {
      setResult(await apiGet('/search', { sessionId, q: query, limit: 200 }))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
      setResult(null)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={'bslx-search'} data-bslx-search={'code'}>
      <div className={'bslx-search-head'}>Код</div>
      <div className={'bslx-search-row'}>
        <input
          className={'bslx-input'}
          placeholder={'Поиск по кодовой базе…'}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void run()
          }}
        />
        <button type={'button'} className={'bslx-btn'} onClick={() => void run()} disabled={busy}>
          {busy ? '…' : 'Найти'}
        </button>
      </div>
      {error === null ? null : <div className={'bslx-error'}>{error}</div>}
      {result === null ? null : (
        <div className={'bslx-search-results'}>
          <div className={'bslx-hint'}>
            {result.hits.length} совпадений в {result.files} файлах{result.truncated ? ' (обрезано)' : ''}
          </div>
          {result.hits.map((hit) => (
            <button
              type={'button'}
              key={`${hit.root}:${hit.path}:${hit.line}`}
              className={'bslx-hit'}
              onClick={() => onOpen(hit.path, hit.line)}
              title={`${hit.path}:${hit.line}`}
            >
              <span className={'bslx-hit-path'}>{hit.path}</span>
              <span className={'bslx-hit-line'}>{hit.line}</span>
              <span className={'bslx-hit-text'}>{hit.text.trim().slice(0, 160)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/**
 * Controlled object filter. Typing filters the codebase tree by 1C object
 * names — internal names and Russian synonyms; the tree below shows the
 * matches, so the pane itself has no results list.
 */
export function ObjectSearchField({ value, busy, error, onChange, onClear }) {
  return (
    <div className={'bslx-search'} data-bslx-search={'objects'}>
      <div className={'bslx-search-head'}>Объекты 1С</div>
      <div className={'bslx-search-row'}>
        <input
          className={'bslx-input'}
          placeholder={'Фильтр дерева: Справочник, документ, модуль…'}
          title={'Фильтр по именам объектов: Справочник.Номенклатура, Документ.Заявка, Справочник…'}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') onClear()
          }}
        />
        <button type={'button'} className={'bslx-btn'} onClick={onClear} disabled={value === ''}>
          {busy && value !== '' ? '…' : 'Сбросить'}
        </button>
      </div>
      {error === null ? null : <div className={'bslx-error'}>{error}</div>}
    </div>
  )
}

/**
 * The codebase tree filtered by an object query: one group per object type
 * (`Справочник`, `Документ`…), the matched objects (Russian synonym plus the
 * internal name when they differ) and, on a click, the object's modules —
 * object, manager, form — each opening in the editor.
 */
export function ObjectTree({ result, busy, error, query, openKeys, changes = null, onToggle, onOpen }) {
  if (error !== null) return <div className={'bslx-error'}>{error}</div>
  if (result === null) return <div className={'bslx-hint'}>{busy ? 'Поиск объектов…' : 'Поиск объектов…'}</div>
  if (result.objects.length === 0) {
    return <div className={'bslx-hint'}>{`Ничего не найдено по «${query}»`}</div>
  }
  const groups = new Map()
  for (const object of result.objects) {
    const bucket = groups.get(object.type) ?? []
    bucket.push(object)
    groups.set(object.type, bucket)
  }
  return (
    <div className={'bslx-objects'}>
      <div className={'bslx-hint'}>
        {result.objects.length} объектов{result.truncated ? ' (обрезано)' : ''}
      </div>
      {[...groups.entries()].map(([type, objects]) => (
        <div key={type} className={'bslx-obj-group'}>
          <div className={'bslx-obj-group-head'}>
            <span className={'bslx-obj-group-type'}>{type}</span>
            <span className={'bslx-obj-group-count'}>{objects.length}</span>
          </div>
          {objects.map((object) => {
            const key = `${object.root}:${object.path}`
            const isOpen = openKeys.has(key)
            const objectChange = changes === null ? null : changes.folders.get(object.path) ?? null
            return (
              <div key={key}>
                <button
                  type={'button'}
                  className={'bslx-node bslx-obj-row'}
                  data-kind={object.modules.length === 0 ? 'quiet' : 'dir'}
                  data-change={objectChange ?? 'none'}
                  title={`${type}.${object.name}`}
                  style={{ paddingLeft: '20px' }}
                  onClick={() => onToggle(key)}
                >
                  <span className={'bslx-caret'}>{object.modules.length === 0 ? '' : (isOpen ? '▾' : '▸')}</span>
                  <span className={'bslx-name'}>{object.synonym ?? object.name}</span>
                  {object.synonym !== null && object.synonym !== object.name
                    ? <span className={'bslx-obj-tech'}>{object.name}</span>
                    : null}
                  {objectChange === null ? null : <span className={'bslx-change-badge'} data-kind={objectChange}>●</span>}
                </button>
                {isOpen
                  ? object.modules.map((modulePath) => {
                    const moduleChange = changes === null ? null : changes.files.get(modulePath) ?? null
                    return (
                      <button
                        type={'button'}
                        key={modulePath}
                        className={'bslx-node bslx-obj-mod-row'}
                        data-change={moduleChange ?? 'none'}
                        style={{ paddingLeft: '46px' }}
                        title={modulePath}
                        onClick={() => onOpen(modulePath, 1)}
                      >
                        <span className={'bslx-caret'} />
                        <span className={'bslx-name'}>{moduleLabel(modulePath)}</span>
                        {moduleChange === null ? null : (
                          <span className={'bslx-change-badge'} data-kind={moduleChange}>{CHANGE_LETTER[moduleChange] ?? '•'}</span>
                        )}
                      </button>
                    )
                  })
                  : null}
              </div>
            )
          })}
        </div>
      ))}
    </div>
  )
}

/**
 * The explorer body. Two layouts share one state machine:
 *
 * - `tab` (default) — the three-column `conversation.view` tab: tree, editor and
 *   the method outline side by side.
 * - `sidebar` — the same explorer docked in the right panel (DSH's native right
 *   Sidebar), where a single narrow column switches between the tree and the editor.
 * @param {object} props - slot props.
 * @param {string} props.sessionId - current session.
 * @param {{ setDraft: Function, submit: Function }} [props.inputActions] - composer actions.
 * @param {'tab' | 'sidebar'} [props.layout] - rendering surface.
 * @param {boolean} [props.visible] - whether the surface is on screen (parked right-panel tabs stop polling and stop claiming the focus target).
 */
export function ExplorerTab({ sessionId, inputActions, layout = 'tab', visible = true }) {
  const isSidebar = layout === 'sidebar'
  const [roots, setRoots] = useState([])
  const [activeRoot, setActiveRoot] = useState(0)
  const [listings, setListings] = useState(() => new Map())
  const [expanded, setExpanded] = useState(() => new Set())
  const [activePath, setActivePath] = useState(null)
  const [doc, setDoc] = useState(null)
  const [baseline, setBaseline] = useState(null)
  const [diff, setDiff] = useState(null)
  const [stale, setStale] = useState(false)
  /** The module was typed in and the text differs from what is on disk. */
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  /** Save was refused because the file changed on disk; the value is the message. */
  const [saveConflict, setSaveConflict] = useState(null)
  /** Bumped on every keystroke to debounce the git line marks. */
  const [docVersion, setDocVersion] = useState(0)
  /** `HEAD` text of the open module; null when git cannot answer (no marks then). */
  const [gitBase, setGitBase] = useState(null)
  /** Why the `HEAD` text could not be read: the file may have changes we cannot show. */
  const [gitBaseError, setGitBaseError] = useState(null)
  /** Marks of the open buffer, also used by the toolbar's "changed" chip. */
  const [gitMarks, setGitMarks] = useState({ added: [], modified: [], removedAt: [] })
  /** Whether the left column shows the git file list instead of the tree. */
  const [gitOpen, setGitOpen] = useState(false)
  const [gitState, setGitState] = useState({ loading: false, error: null, data: null })
  /** One `/git/diff` answer, shown instead of the editor while it is set. */
  const [diffView, setDiffView] = useState(null)
  const [selection, setSelection] = useState(null)
  const [activeMethod, setActiveMethod] = useState(null)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [settings, setSettings] = useState({ open: false, busy: false, error: null })
  const [config, setConfig] = useState(null)
  const [notice, setNotice] = useState(null)
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(true)
  const [enforcement, setEnforcement] = useState(ENFORCEMENT.strict)
  const [palette, setPalette] = useState('dsh')
  /** Code font size, in CSS pixels; previewed live from ⚙, saved with the form. */
  const [codeFontSize, setCodeFontSize] = useState(CODE_FONT_SIZE.defaultValue)
  const [objQuery, setObjQuery] = useState('')
  const [objResult, setObjResult] = useState(null)
  const [objBusy, setObjBusy] = useState(false)
  const [objError, setObjError] = useState(null)
  const [objOpen, setObjOpen] = useState(() => new Set())
  const rootRef = useRef(null)
  const wrapRef = useRef(null)
  const menuRef = useRef(null)
  const editorHost = useRef(null)
  const editorView = useRef(null)
  /** Callbacks handed to CodeMirror; refreshed on every render, never replaced. */
  const handlersRef = useRef({})
  /** Latest baseline/HEAD text, read by the stable CodeMirror callbacks. */
  const baselineRef = useRef(null)
  const gitBaseRef = useRef(null)
  /** Guards against a second save while the first one is in flight. */
  const savingRef = useRef(false)
  /** Monotonic tokens: a slow answer for a previous file must not win a race. */
  const gitBaseToken = useRef(0)
  const gitToken = useRef(0)
  const diffToken = useRef(0)
  /** When the changed-files list was last requested, for silent-refresh dedupe. */
  const gitFetchedAt = useRef(0)
  /** Session whose document the tab is showing (a session switch clears it). */
  const sessionRef = useRef(sessionId)
  /** Identity of this surface in `focusOwners`. */
  const focusOwner = useRef(null)
  focusOwner.current ??= Symbol('bslx-focus')
  /** Where the floating "ask the agent" button sits, in editor-wrap coordinates. */
  const [anchor, setAnchor] = useState(null)
  /** Where the right-click menu sits, in editor-wrap coordinates. */
  const [menu, setMenu] = useState(null)
  /** Sidebar layout only: which column is on screen. */
  const [pane, setPane] = useState('tree')
  /**
   * Whether the method outline is on screen. Both surfaces show it as a column
   * beside the code; the wide tab starts with it open, the narrow right panel
   * starts with it closed so a freshly opened module gets the full width.
   */
  const [outlineOpen, setOutlineOpen] = useState(!isSidebar)
  /**
   * Right panel only: the share of the column width the methods pane takes. The
   * column is narrow, so the user decides where the split between code and
   * methods sits instead of a fixed ratio.
   */
  const [outlineShare, setOutlineShare] = useState(OUTLINE_SHARE_DEFAULT)
  /** Caret position from the last selection update; a rebuilt panel puts it back. */
  const cursorRef = useRef(null)
  /** Editor scroll offset from the last scroll event. */
  const scrollRef = useRef(0)
  /** Where definition jumps started, for Alt+←/Alt+→ (in memory, per panel). */
  const navHistory = useRef(createHistory())
  /** Unsaved editor text, kept only while it differs from the disk version. */
  const liveTextRef = useRef(null)
  /** Caret and offset for the module whose state is about to arrive. */
  const pendingPosition = useRef(null)
  /** Latest snapshot getter; read on unmount, when the editor view may be gone. */
  const captureRef = useRef(() => null)
  /** Set on mount and on a session switch: re-apply the saved view once roots are known. */
  const restorePending = useRef(true)
  /** Session whose root list is currently in `roots` (guards the restore effect). */
  const rootsSession = useRef(null)

  /**
   * Load the roots, the config and the top-level listing once per session.
   * @returns {Promise<Array<{ index: number, path: string, available: boolean }>>} the fresh roots (also when the caller wants to retry a request).
   */
  const bootstrap = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [rootsBody, configBody] = await Promise.all([
        apiGet('/roots', { sessionId }),
        apiGet('/config'),
      ])
      const available = rootsBody.roots.filter((entry) => entry.available)
      rootsSession.current = sessionId
      setRoots(available)
      setConfig(configBody.config ?? null)
      if (configBody.config?.enforcement !== undefined) setEnforcement(configBody.config.enforcement)
      if (typeof configBody.config?.palette === 'string') setPalette(configBody.config.palette)
      if (typeof configBody.config?.codeFontSize === 'number') setCodeFontSize(configBody.config.codeFontSize)
      const tree = await apiGet('/tree', { sessionId, root: available[0]?.path, path: '' })
      setListings(new Map([[treeKey(0, ''), tree.entries.slice(0, TREE_PAGE)]]))
      setExpanded(new Set())
      return available
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
      return []
    } finally {
      setLoading(false)
    }
  }, [sessionId])

  useEffect(() => {
    void bootstrap()
  }, [bootstrap])

  /** Drop the open module: its root is not available in the current session. */
  const clearDocument = useCallback(() => {
    setDoc(null)
    setBaseline(null)
    setActivePath(null)
    setDiff(null)
    setDiffView(null)
    setGitBase(null)
    setGitState({ loading: false, error: null, data: null })
    setDirty(false)
    setSaveConflict(null)
    setStale(false)
    setSelection(null)
    setActiveMethod(null)
    cursorRef.current = null
    liveTextRef.current = null
    pendingPosition.current = null
    navHistory.current.clear()
  }, [])

  /**
   * Snapshot of what the panel shows: the open module, the expanded folders, the
   * caret and the unsaved buffer. Keyed by codebase root, so a chat in the same
   * workspace finds it and a chat in another workspace does not.
   */
  const captureView = useCallback(() => {
    const rootPath = roots[activeRoot]?.path
    if (typeof rootPath !== 'string' || rootPath === '') return null
    const view = editorView.current
    return {
      rootPath,
      expanded: expandedPaths(expanded, activeRoot),
      activePath: doc === null ? null : doc.path,
      cursor: cursorRef.current,
      scrollTop: view === null ? scrollRef.current : view.scrollDOM.scrollTop,
      pane,
      outlineOpen,
      outlineShare,
      draft: dirty ? liveTextRef.current : null,
      baseHash: baseline === null ? null : baseline.hash,
    }
  }, [activeRoot, baseline, dirty, doc, expanded, outlineOpen, outlineShare, pane, roots])

  // The unmount saver runs with the closure of the last render, before/after the
  // editor is destroyed — either way the snapshot is already in `captureRef`.
  useEffect(() => {
    captureRef.current = captureView
  })

  /**
   * A chat switch must not close the panel.
   *
   * The view is remembered and re-applied once the new session's roots are known
   * (see the restore effect). Meanwhile the document stays on screen, so a switch
   * inside one workspace does not even re-read the file: the caret, the selection
   * and the undo history survive because the editor is never rebuilt.
   */
  useEffect(() => {
    if (sessionRef.current === sessionId) return
    sessionRef.current = sessionId
    const view = captureRef.current()
    if (view !== null) rememberView(layout, view)
    restorePending.current = true
  }, [layout, sessionId])

  // The framework may unmount the panel body on a switch (or when the tab is
  // closed): keep the last view in memory so the next mount restores it.
  useEffect(() => () => {
    const view = captureRef.current()
    if (view !== null) rememberView(layout, view)
  }, [layout])

  /**
   * Run one root-scoped request, healing a stale root once.
   *
   * The tab caches the root list from bootstrap, but the host resolves roots per
   * request: a session workspace that became known later (or a session switch)
   * changes the allowed list, and the cached root then answers `ROOT_UNKNOWN`.
   * Instead of showing that as a failure, reload the list and retry on the fresh
   * root of the same index.
   *
   * @param {(root: string) => Promise<any>} run - one request against a root path.
   * @returns {Promise<any>} the host answer.
   */
  const withFreshRoot = useCallback(async (run) => {
    const root = roots[activeRoot]?.path
    if (root === undefined) {
      throw Object.assign(new Error('корень кодовой базы не найден'), { code: 'ROOT_UNKNOWN' })
    }
    try {
      return await run(root)
    } catch (cause) {
      if (cause === null || typeof cause !== 'object' || cause.code !== 'ROOT_UNKNOWN') throw cause
      const fresh = await bootstrap()
      const index = Math.min(activeRoot, fresh.length - 1)
      const nextRoot = index >= 0 ? fresh[index]?.path : undefined
      if (nextRoot === undefined || nextRoot === root) throw cause
      if (index !== activeRoot) setActiveRoot(index)
      return run(nextRoot)
    }
  }, [activeRoot, bootstrap, roots])

  /** Expand/collapse a directory, fetching its listing on first open. */
  const toggle = useCallback(
    (path) => {
      const key = treeKey(activeRoot, path)
      setExpanded((current) => {
        const next = new Set(current)
        if (next.has(key)) {
          next.delete(key)
          return next
        }
        next.add(key)
        if (!listings.has(key)) {
          void apiGet('/tree', { sessionId, root: roots[activeRoot]?.path, path })
            .then((body) => setListings((prev) => new Map(prev).set(key, body.entries.slice(0, TREE_PAGE))))
            .catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)))
        }
        return next
      })
    },
    [activeRoot, listings, roots, sessionId],
  )

  /**
   * Reload the tree of one root: the top level plus every folder a remembered
   * view had expanded. `bootstrap` replaces the listing map and collapses the
   * set, so a restored view has to bring its own tree back.
   *
   * @param {number} index - root index in `roots`.
   * @param {string[]} paths - expanded folders relative to the root.
   */
  const loadTree = useCallback(
    async (index, paths) => {
      const root = roots[index]?.path
      if (typeof root !== 'string' || root === '') return
      const wanted = [...new Set(
        (Array.isArray(paths) ? paths : []).filter((path) => typeof path === 'string' && path !== ''),
      )]
      const requests = [
        apiGet('/tree', { sessionId, root, path: '' })
          .then((body) => [treeKey(index, ''), body.entries.slice(0, TREE_PAGE)]),
        ...wanted.map((path) => apiGet('/tree', { sessionId, root, path })
          .then((body) => [treeKey(index, path), body.entries.slice(0, TREE_PAGE)])
          // A folder that disappeared only loses its children; the rest of the
          // tree still has to come back.
          .catch(() => null)),
      ]
      const answers = (await Promise.all(requests)).filter((entry) => entry !== null)
      setListings(new Map(answers))
      setExpanded(new Set(wanted.map((path) => treeKey(index, path))))
    },
    [roots, sessionId],
  )

  /**
   * Object filter: typing filters the tree by 1C object names. The host search
   * is debounced, and every new query collapses the previous module list.
   */
  useEffect(() => {
    const query = objQuery.trim()
    if (query === '') {
      setObjResult(null)
      setObjBusy(false)
      setObjError(null)
      return
    }
    setObjBusy(true)
    setObjError(null)
    let cancelled = false
    const timer = setTimeout(() => {
      apiGet('/objects', { sessionId, q: query, limit: 200 })
        .then((body) => {
          if (cancelled) return
          setObjResult(body)
          setObjOpen(new Set())
        })
        .catch((cause) => {
          if (cancelled) return
          setObjResult(null)
          setObjError(cause instanceof Error ? cause.message : String(cause))
        })
        .finally(() => {
          if (!cancelled) setObjBusy(false)
        })
    }, 250)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [objQuery, sessionId])

  /** Expand/collapse one object's module list inside the filtered tree. */
  const toggleObject = useCallback((key) => {
    setObjOpen((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }, [])

  /** Switch the active codebase root (published roots can be several). */
  const switchRoot = useCallback(
    (index) => {
      setActiveRoot(index)
      setExpanded(new Set())
      setError(null)
      setDiffView(null)
      setGitState({ loading: false, error: null, data: null })
      // Jumps pointed at paths of the root being left: keep none of them.
      navHistory.current.clear()
      void apiGet('/tree', { sessionId, root: roots[index]?.path, path: '' })
        .then((body) => setListings(new Map([[treeKey(index, ''), body.entries.slice(0, TREE_PAGE)]])))
        .catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)))
    },
    [roots, sessionId],
  )

  /**
   * Apply one freshly read module (open and refresh share this).
   *
   * `bufferText` is an unsaved editor buffer that belongs to this module (a view
   * restored after a chat switch): the document keeps it, while the baseline
   * stays the version on disk so the dirty flag and the save guard stay honest.
   *
   * @param {object} body - `/file` answer.
   * @param {number | null} focusLine - line to select when the editor opens.
   * @param {string | null} [bufferText] - unsaved text to show instead of `body.text`.
   */
  const applyDocument = useCallback((body, focusLine, bufferText = null) => {
    setActivePath(body.path)
    setDoc(bufferText === null ? body : { ...body, text: bufferText })
    setBaseline({ text: body.text, mtime: body.mtime, hash: body.hash })
    setStale(false)
    setDirty(bufferText !== null)
    setSaveConflict(null)
    setGitMarks({ added: [], modified: [], removedAt: [] })
    setGitBaseError(null)
    setSelection({ startLine: focusLine ?? 1, endLine: focusLine ?? 1, empty: true })
    setActiveMethod(null)
    // The editor is about to be rebuilt for this module; until its first
    // selection event, the old caret belongs to the previous file.
    cursorRef.current = null
    liveTextRef.current = bufferText
  }, [])

  /** Ask before throwing away typed-but-unsaved text. */
  const confirmDiscard = useCallback(() => {
    if (typeof window === 'undefined' || typeof window.confirm !== 'function') return true
    return window.confirm('В файле есть несохранённые изменения. Продолжить без сохранения?')
  }, [])

  /**
   * `HEAD` text of one module, for the quick-diff marks. A root outside git (or a
   * binary/large file) simply gets no marks; a file absent from `HEAD` is a new
   * file, so its whole text is "added".
   */
  const loadGitBase = useCallback(
    async (path, root) => {
      const token = (gitBaseToken.current += 1)
      setGitBase(null)
      setGitBaseError(null)
      if (path === null || root === undefined) return
      try {
        const body = await withFreshRoot((scope) => apiGet('/git/diff', { sessionId, root: scope, path }))
        if (token !== gitBaseToken.current) return
        // A binary/large file or a root outside git simply has no line marks; that
        // is not a failure and must not raise a warning.
        if (body.available !== true || body.base?.binary === true || body.base?.tooLarge === true) return
        const text = body.base?.exists === true && typeof body.base.text === 'string' ? body.base.text : ''
        setGitBase({ path, text })
      } catch (cause) {
        if (token !== gitBaseToken.current) return
        // Silently dropping the base was how "the file has changes but nothing is
        // highlighted" looked from the outside: keep the reason for the toolbar.
        setGitBase(null)
        setGitBaseError(describeGitFailure(cause))
      }
    },
    [sessionId, withFreshRoot],
  )

  /**
   * Open the module of a remembered view and put the caret back.
   *
   * The remembered hash, not the freshly read one, guards the save: a draft that
   * was typed before an agent edited the file must still be refused as
   * `FILE_CHANGED` instead of silently overwriting the agent's change.
   *
   * @param {object} view - remembered view (`activePath`, `cursor`, `draft`, …).
   * @param {string} rootPath - allowed root the path belongs to.
   */
  const openFromView = useCallback(
    async (view, rootPath) => {
      try {
        const body = await apiGet('/file', { sessionId, root: rootPath, path: view.activePath })
        const draft = typeof view.draft === 'string' && lfText(view.draft) !== lfText(body.text) ? view.draft : null
        pendingPosition.current = {
          docKey: `${body.root}::${body.path}`,
          cursor: view.cursor ?? null,
          scrollTop: Number.isFinite(view.scrollTop) ? view.scrollTop : 0,
        }
        const restored = draft !== null && typeof view.baseHash === 'string' ? { ...body, hash: view.baseHash } : body
        applyDocument(restored, null, draft)
        if (isSidebar) setPane(view.pane === 'tree' ? 'tree' : 'code')
        void loadGitBase(body.path, body.root)
      } catch (cause) {
        setDoc(null)
        setBaseline(null)
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    },
    [applyDocument, isSidebar, loadGitBase, sessionId],
  )

  /**
   * Re-apply a remembered view once the new session's roots are known.
   *
   * An open module whose root is still allowed stays exactly where it is: the
   * editor is not rebuilt, so the caret, the selection and the undo history
   * survive a chat switch, and only the tree (which `bootstrap` replaced) is
   * reloaded. When the root is gone, the module is dropped and the remembered
   * view of an allowed root is opened in its place.
   *
   * @param {object | null} view - view chosen for this session's roots.
   */
  const rebuildView = useCallback(
    async (view) => {
      const docRoot = doc === null ? null : doc.root
      const docIndex = docRoot === null ? -1 : roots.findIndex((root) => root.path === docRoot)
      const keep = docIndex >= 0
      if (doc !== null && !keep) clearDocument()
      let index = keep
        ? docIndex
        : (view === null ? -1 : roots.findIndex((root) => root.path === view.rootPath))
      if (index < 0) index = 0
      const rootPath = roots[index]?.path
      // The remembered view of the root actually on screen: `view` may have been
      // chosen for another root while an open module still wins.
      const target = view !== null && view.rootPath === rootPath ? view : pickView(layout, [rootPath])
      setActiveRoot(index)
      if (target === null) {
        if (index !== activeRoot || listings.get(treeKey(index, '')) === undefined) {
          try {
            await loadTree(index, [])
          } catch (cause) {
            setError(cause instanceof Error ? cause.message : String(cause))
          }
        }
        return
      }
      if (target.pane === 'code' || target.pane === 'tree') setPane(target.pane)
      if (typeof target.outlineOpen === 'boolean') setOutlineOpen(target.outlineOpen)
      if (Number.isFinite(target.outlineShare)) setOutlineShare(clampOutlineShare(target.outlineShare))
      try {
        await loadTree(index, target.expanded)
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
      if (!keep && typeof target.activePath === 'string') await openFromView(target, rootPath)
    },
    [activeRoot, clearDocument, doc, layout, listings, loadTree, openFromView, roots],
  )

  /**
   * After a session switch (or on mount) the roots are known only when bootstrap
   * settles, so the remembered view is applied then. A first-ever mount has
   * nothing to restore; a manual ⟳ must not re-apply an old view either, hence
   * the one-shot flag.
   */
  useEffect(() => {
    if (!restorePending.current || loading) return
    if (rootsSession.current !== sessionId) return
    restorePending.current = false
    if (roots.length === 0) {
      if (doc !== null) clearDocument()
      return
    }
    void rebuildView(pickView(layout, roots.map((root) => root.path)))
  }, [clearDocument, doc, layout, loading, rebuildView, roots, sessionId])

  /** Open a module: read it, keep the outline the host parsed. */
  const openFile = useCallback(
    async (path, focusLine = null) => {
      // The same relative path in another root is another module: only a document
      // that really belongs to the active root is already open. Without this,
      // a jump after a root switch would silently stay in the old file.
      const activeRootPath = roots[activeRoot]?.path
      if (doc !== null && activePath === path && (activeRootPath === undefined || doc.root === activeRootPath)) return
      if (dirty && !confirmDiscard()) return
      setError(null)
      setNotice(null)
      setDiff(null)
      setDiffView(null)
      setSaveConflict(null)
      pendingPosition.current = null
      if (isSidebar) setPane('code')
      try {
        const body = await apiGet('/file', { sessionId, root: roots[activeRoot]?.path, path })
        applyDocument(body, focusLine)
        void loadGitBase(body.path, body.root)
      } catch (cause) {
        setDoc(null)
        setBaseline(null)
        cursorRef.current = null
        liveTextRef.current = null
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    },
    [activePath, applyDocument, activeRoot, confirmDiscard, dirty, doc, isSidebar, loadGitBase, roots, sessionId],
  )

  /** Re-read the changed-files list of the active root. */
  const refreshGit = useCallback(
    async ({ silent = false } = {}) => {
      // The tree asks for the list on every root change and after saves; a silent
      // refresh 3 s after the previous one cannot add anything new.
      if (silent && Date.now() - gitFetchedAt.current < 3000) return
      gitFetchedAt.current = Date.now()
      const token = (gitToken.current += 1)
      if (!silent) setGitState((current) => ({ ...current, loading: true, error: null }))
      try {
        const data = await withFreshRoot((root) => apiGet('/git/status', { sessionId, root }))
        if (token !== gitToken.current) return
        setGitState({ loading: false, error: null, data })
      } catch (cause) {
        if (token !== gitToken.current) return
        setGitState({ loading: false, error: describeGitFailure(cause), data: null })
      }
    },
    [sessionId, withFreshRoot],
  )

  /** Show one changed file as a comparison with `HEAD`. */
  const openDiff = useCallback(
    async (file) => {
      const token = (diffToken.current += 1)
      setDiffView({ path: file.path, basePath: file.origPath ?? null, loading: true, error: null, data: null })
      if (isSidebar) setPane('code')
      try {
        const data = await withFreshRoot((root) => apiGet('/git/diff', {
          sessionId,
          root,
          path: file.path,
          basePath: file.origPath ?? undefined,
        }))
        if (token !== diffToken.current) return
        setDiffView({ path: file.path, basePath: file.origPath ?? null, loading: false, error: null, data })
      } catch (cause) {
        if (token !== diffToken.current) return
        setDiffView({
          path: file.path,
          basePath: file.origPath ?? null,
          loading: false,
          error: describeGitFailure(cause),
          data: null,
        })
      }
    },
    [isSidebar, sessionId, withFreshRoot],
  )

  /** Re-read both sides of the comparison that is on screen. */
  const refreshDiff = useCallback(() => {
    if (diffView === null) return
    void openDiff({ path: diffView.path, origPath: diffView.basePath })
  }, [diffView, openDiff])

  /**
   * Re-read the open module. When the text changed, show the diff and select the
   * changed range — this is how the user sees what the agent did.
   */
  const refreshFile = useCallback(
    async ({ silent = false, force = false } = {}) => {
      if (activePath === null) return
      if (!force && dirty && !confirmDiscard()) return
      setError(null)
      try {
        const body = await apiGet('/file', { sessionId, root: roots[activeRoot]?.path, path: activePath })
        const changes = baseline === null ? { changed: false } : lineDiff(baseline.text, body.text)
        setDoc(body)
        setBaseline({ text: body.text, mtime: body.mtime, hash: body.hash })
        setStale(false)
        setDirty(false)
        setSaveConflict(null)
        setDiff(changes.changed ? changes : null)
        void loadGitBase(body.path, body.root)
        if (changes.changed) {
          const hunk = changes.hunks[0]
          const startLine = Math.max(1, hunk.startLine)
          const endLine = Math.max(startLine, hunk.startLine + Math.max(0, hunk.added.length - 1))
          setSelection({ startLine, endLine, empty: false })
          setNotice(`Файл изменился: −${changes.removedCount} / +${changes.addedCount}`)
        } else if (!silent) {
          setNotice('Изменений нет')
        }
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    },
    [activePath, activeRoot, baseline, dirty, loadGitBase, roots, sessionId],
  )

  /**
   * Where the caret is now, for the jump history.
   * @returns {{ root: string, path: string, line: number, ch: number } | null} the position, or null without a module.
   */
  const currentPosition = useCallback(() => {
    if (doc === null) return null
    const view = editorView.current
    if (view === null) {
      return { root: doc.root, path: doc.path, line: Math.max(1, selection?.startLine ?? 1), ch: 0 }
    }
    const head = view.state.selection.main.head
    const line = view.state.doc.lineAt(head)
    return { root: doc.root, path: doc.path, line: line.number, ch: head - line.from }
  }, [doc, selection])

  /**
   * Show one remembered position: the same module only moves the caret, another
   * module is opened the normal way (with its unsaved-changes confirmation).
   * @param {{ root: string, path: string, line: number, ch?: number }} position - where to go.
   */
  const openPosition = useCallback(
    async (position) => {
      const view = editorView.current
      if (doc !== null && view !== null && position.path === doc.path && position.root === doc.root) {
        placeCaret(view, position.line, position.ch ?? 0)
        return
      }
      await openFile(position.path, position.line)
    },
    [doc, openFile],
  )

  /**
   * Follow a clicked call to its definition.
   *
   * A method of the open module is answered from the live buffer — while the user
   * types, the editor is the only honest source of line numbers. A dotted call is
   * a code base question, so the host names the module and the line; `ЭтотОбъект`
   * stays local. The click never moves the caret on failure: it reports where the
   * definition is, or why it is not in this dump.
   *
   * @param {{ chain: string, line: number, ch: number } | null} hit - what the editor saw under the pointer.
   */
  const goToDefinition = useCallback(
    async (hit) => {
      if (hit === null || typeof hit.chain !== 'string') return
      const callee = parseCallee(hit.chain)
      if (callee === null) {
        setNotice(`Переход невозможен: «${hit.chain}»`)
        return
      }
      const view = editorView.current
      const origin = currentPosition()
      if (callee.kind === 'local') {
        const method = view === null ? undefined : findMethod(editorOutline(view), callee.name)
        if (method === undefined || view === null) {
          setNotice(`Определение не найдено: ${callee.name}`)
          return
        }
        navHistory.current.push(origin)
        const line = method.signatureLine ?? method.startLine
        placeCaret(view, line, 0)
        setNotice(`Переход: ${method.name} · L${line}`)
        return
      }
      setError(null)
      try {
        const answer = await apiGet('/definition', {
          sessionId,
          root: roots[activeRoot]?.path,
          chain: hit.chain,
        })
        if (answer.found !== true) {
          setNotice(describeDefinitionMiss(callee, answer))
          return
        }
        navHistory.current.push(origin)
        if (view !== null && doc !== null && answer.root === doc.root && answer.path === doc.path) {
          // The open module can be ahead of the copy on disk: take the line from
          // the live outline instead of the file the host just read.
          const method = findMethod(editorOutline(view), callee.name)
          const line = method === undefined ? answer.line : (method.signatureLine ?? method.startLine)
          placeCaret(view, line, 0)
          setNotice(`Переход: ${callee.name} · L${line}`)
          return
        }
        await openFile(answer.path, answer.line)
        setNotice(`Переход: ${answer.method ?? callee.name} → ${answer.path}`)
      } catch (cause) {
        setNotice(`Переход не удался: ${cause instanceof Error ? cause.message : String(cause)}`)
      }
    },
    [activeRoot, currentPosition, doc, openFile, roots, sessionId],
  )

  /** Alt+← — back to where the last jump started. */
  const goBack = useCallback(async () => {
    const target = navHistory.current.back(currentPosition())
    if (target === null) {
      setNotice('Раньше переходов не было')
      return
    }
    await openPosition(target)
  }, [currentPosition, openPosition])

  /** Alt+→ — forward again along the same jumps. */
  const goForward = useCallback(async () => {
    const target = navHistory.current.forward(currentPosition())
    if (target === null) {
      setNotice('Дальше переходов нет')
      return
    }
    await openPosition(target)
  }, [currentPosition, openPosition])

  /**
   * Convert viewport coordinates into the editor wrap's coordinate space, keeping
   * a floating control fully inside it.
   * @param {{ left: number, top: number, bottom: number }} coords - viewport coords.
   * @param {{ width: number, height: number }} size - the control's approximate size.
   */
  const toLocal = useCallback((coords, size) => {
    const rect = wrapRef.current?.getBoundingClientRect()
    if (rect === undefined) return null
    return {
      x: Math.max(4, Math.min(coords.left - rect.left, rect.width - size.width - 4)),
      y: Math.max(4, Math.min(coords.bottom - rect.top + 6, rect.height - size.height - 4)),
    }
  }, [])

  /** The editor's selection anchor moved (or vanished). */
  const handleSelectionAnchor = useCallback(
    (coords) => setAnchor(coords === null ? null : toLocal(coords, { width: 168, height: 30 })),
    [toLocal],
  )

  /** Right-click on a live selection: offer the same action as the floating button. */
  const handleContextMenu = useCallback(
    (at) => setMenu(toLocal({ left: at.x, top: at.y, bottom: at.y }, { width: 232, height: 74 })),
    [toLocal],
  )

  /** Text currently in the editor (CodeMirror form), or the loaded text when there is no view. */
  const currentText = () => (editorView.current === null
    ? (doc === null ? '' : lfText(doc.text))
    : editorView.current.state.doc.toString())

  /** The user typed: refresh the dirty flag and schedule the git marks. */
  const handleEditorChange = useCallback((text) => {
    const base = baselineRef.current
    const changed = base === null ? false : lfText(text) !== lfText(base.text)
    // The buffer itself is the only copy of an unsaved edit: keep it while it
    // differs from disk so a chat switch (which may rebuild this panel) can put
    // the text back.
    liveTextRef.current = changed ? text : null
    setDirty(changed)
    setDocVersion((version) => version + 1)
  }, [])

  /** Recompute added/changed/removed marks of the live buffer against `HEAD`. */
  const syncMarks = useCallback(() => {
    const view = editorView.current
    const base = gitBaseRef.current
    if (view === null || base === null || base.path !== activePath) return
    const marks = lineMarks(diffLines(base.text, view.state.doc.toString()).hunks)
    applyDiffMarks(view, marks)
    setGitMarks(marks)
  }, [activePath])

  /**
   * Write the editor buffer back to disk.
   *
   * `expectHash` is the hash of the text the editor was opened with: if the file
   * changed meanwhile, the host refuses with `FILE_CHANGED` and the user decides
   * between re-reading it and overwriting it deliberately (`force`).
   */
  const saveFile = useCallback(
    async ({ force = false } = {}) => {
      const view = editorView.current
      if (doc === null || view === null || savingRef.current) return
      const text = view.state.doc.toString()
      if (!force && baselineRef.current !== null && text === lfText(baselineRef.current.text)) {
        setNotice('Изменений нет — сохранять нечего')
        return
      }
      savingRef.current = true
      setSaving(true)
      setError(null)
      try {
        const body = await apiPost(
          '/file',
          { root: doc.root, path: doc.path, text, expectHash: doc.hash, force },
          { sessionId },
        )
        setDoc((current) => (current === null ? current : {
          ...current,
          text: body.text,
          bom: body.bom,
          eol: body.eol,
          lines: body.lines,
          size: body.size,
          mtime: body.mtime,
          hash: body.hash,
          outline: body.outline,
        }))
        setBaseline({ text: body.text, mtime: body.mtime, hash: body.hash })
        setDirty(false)
        setSaveConflict(null)
        setStale(false)
        setNotice('Сохранено')
        void refreshGit({ silent: true })
      } catch (cause) {
        const code = cause !== null && typeof cause === 'object' ? cause.code : null
        if (code === 'FILE_CHANGED') setSaveConflict(cause instanceof Error ? cause.message : String(cause))
        else setError(cause instanceof Error ? cause.message : String(cause))
      } finally {
        savingRef.current = false
        setSaving(false)
      }
    },
    [doc, refreshGit, sessionId],
  )

  /** Show/hide the git review column. */
  const toggleGit = useCallback(() => {
    const next = !gitOpen
    setGitOpen(next)
    if (next && isSidebar) setPane('tree')
  }, [gitOpen, isSidebar])

  /** The tree is decorated from git, so the list is read even while Diff is closed. */
  useEffect(() => {
    if (roots.length === 0) return
    void refreshGit({ silent: true })
  }, [refreshGit, roots])

  /** Opening the review always re-reads the changes (no loading flicker when fresh). */
  useEffect(() => {
    if (!gitOpen) return
    void refreshGit()
  }, [activeRoot, gitOpen, refreshGit])

  /** Keep the stable refs in sync with the last rendered values. */
  useEffect(() => {
    baselineRef.current = baseline
  }, [baseline])

  useEffect(() => {
    gitBaseRef.current = gitBase
  }, [gitBase])

  // The callbacks handed to CodeMirror must be current before the view is created,
  // so this effect is declared above the creation effect.
  useEffect(() => {
    handlersRef.current = {
      onSelection: (next) => {
        cursorRef.current = next !== null && typeof next === 'object' ? (next.cursor ?? null) : null
        setSelection(next)
      },
      onSelectionAnchor: handleSelectionAnchor,
      onContextMenu: handleContextMenu,
      onGoToDefinition: (hit) => {
        void goToDefinition(hit)
      },
      onChange: handleEditorChange,
      onScroll: (top) => {
        scrollRef.current = Number.isFinite(top) ? top : 0
      },
      onSave: () => {
        void saveFile()
      },
    }
  }, [goToDefinition, handleContextMenu, handleEditorChange, handleSelectionAnchor, saveFile])

  const docKey = doc === null ? null : `${doc.root}::${doc.path}`

  /**
   * Create the editor when another module is opened (or when a remembered view
   * brings one back). Text updates of the SAME module (save, re-read after an
   * agent edit) replace the state of this view instead of rebuilding it, so the
   * cursor is not lost on Ctrl+S.
   */
  useEffect(() => {
    if (editorHost.current === null) return undefined
    editorView.current?.destroy()
    editorView.current = null
    if (doc === null || docKey === null) return undefined
    const view = createEditor({
      parent: editorHost.current,
      text: lfText(doc.text),
      ...handlersRef.current,
    })
    editorView.current = view
    const pending = pendingPosition.current
    if (pending !== null && pending.docKey === docKey) {
      // A restored module: the caret and the scroll offset come from the view
      // the user left, and the editor is not focused — the chat keeps focus.
      pendingPosition.current = null
      scrollRef.current = Number.isFinite(pending.scrollTop) ? pending.scrollTop : 0
      restoreEditorPosition(view, pending)
    } else {
      scrollRef.current = 0
      const initial = selection?.startLine ?? 1
      selectLines(view, initial, initial)
    }
    return () => {
      view.destroy()
      if (editorView.current === view) editorView.current = null
    }
    // `selection` is intentionally not a dependency: it is applied once on open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docKey])

  /** The module was re-read (or saved elsewhere): swap the text inside the view. */
  const docText = doc === null ? null : doc.text
  useEffect(() => {
    const view = editorView.current
    if (view === null || docText === null) return
    const next = lfText(docText)
    if (view.state.doc.toString() === next) return
    resetEditorText(view, handlersRef.current, next)
    setDocVersion((version) => version + 1)
  }, [docText])

  /** Fresh `HEAD` text (or another module): mark the lines that differ from git. */
  useEffect(() => {
    if (docKey === null || gitBase === null) return undefined
    const timer = setTimeout(syncMarks, 0)
    return () => clearTimeout(timer)
  }, [docKey, gitBase, syncMarks])

  /** The user is typing: recompute the marks once the keystrokes settle. */
  useEffect(() => {
    if (docVersion === 0) return undefined
    const timer = setTimeout(syncMarks, MARKS_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [docVersion, syncMarks])

  /** Ctrl/Cmd+S outside the editor (toolbar focus, tree focus) also saves. */
  useEffect(() => {
    if (!visible) return undefined
    const onKeyDown = (event) => {
      if (event.defaultPrevented) return
      if (!(event.ctrlKey || event.metaKey) || String(event.key).toLowerCase() !== 's') return
      const root = rootRef.current
      const active = typeof document === 'undefined' ? null : document.activeElement
      if (root === null || active === null || !root.contains(active)) return
      event.preventDefault()
      void saveFile()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [saveFile, visible])

  /** Poll the open module's mtime so an agent edit does not go unnoticed. */
  useEffect(() => {
    if (!visible || activePath === null || baseline === null) return undefined
    // Roots of the previous session are still in state for a moment after a
    // switch; polling them would read the wrong file (or be refused).
    if (rootsSession.current !== sessionId) return undefined
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      void apiGet('/stat', { sessionId, root: roots[activeRoot]?.path, path: activePath })
        .then((body) => {
          if (body.mtime !== baseline.mtime) {
            setStale(true)
            // The agent (or another editor) changed a file: the tree trail must
            // follow, not wait for a bootstrap.
            void refreshGit({ silent: true })
          }
        })
        .catch(() => {})
    }, STALE_POLL_MS)
    return () => clearInterval(timer)
  }, [activePath, activeRoot, baseline, refreshGit, roots, sessionId, visible])

  /** Change marks of the tree: changed files plus the folder trail above them. */
  const treeChanges = useMemo(() => {
    const data = gitState.data
    const files = data !== null && data.available === true && Array.isArray(data.files) ? data.files : []
    return gitTreeMarks(files)
  }, [gitState.data])

  /** What the toolbar says about the open file (and whether the comparison failed). */
  const quickDiff = useMemo(() => quickDiffSummary(gitMarks), [gitMarks])
  const quickDiffProblem = gitBaseError !== null
    || (gitBase === null && doc !== null && treeChanges.files.has(doc.path))

  /** Open the comparison of the module that is already in the editor. */
  const openCurrentDiff = useCallback(() => {
    if (doc === null) return
    const entry = (gitState.data?.files ?? []).find((file) => file.path === doc.path)
    setGitOpen(true)
    void openDiff(entry ?? { path: doc.path, origPath: null })
  }, [doc, gitState.data, openDiff])

  /** The method that contains the current selection, if any. */
  const containingMethod = useMemo(() => {
    if (doc === null || selection === null) return null
    const methods = doc.outline?.methods ?? []
    return (
      methods.find((method) => method.startLine <= selection.startLine && method.endLine >= selection.endLine) ?? null
    )
  }, [doc, selection])

  /** What would be sent to the agent right now. */
  const target = useMemo(() => {
    if (doc === null) return null
    // The agent must see the text the user sees: after typing in the editor the
    // buffer, not the last loaded copy, is the source of truth for the fragment.
    const text = currentText()
    // A collapsed cursor inside a method means "this whole method"; so does a
    // selection that covers exactly the method (a click in the outline). Any other
    // selection stays a fragment of the containing method.
    const selectionResolvesToMethod =
      containingMethod !== null
      && (selection === null
        || selection.empty
        || (selection.startLine === containingMethod.startLine && selection.endLine === containingMethod.endLine))
    if (selectionResolvesToMethod) {
      return buildTarget({
        path: doc.path,
        root: doc.root,
        text,
        startLine: containingMethod.startLine,
        endLine: containingMethod.endLine,
        method: containingMethod,
        kind: 'method',
      })
    }
    if (selection === null) return null
    return buildTarget({
      path: doc.path,
      root: doc.root,
      text,
      startLine: selection.startLine,
      endLine: selection.endLine,
      method: containingMethod,
      kind: 'selection',
    })
  }, [doc, selection, containingMethod, docVersion])

  /** Tell the host which fragment the user is looking at. */
  useEffect(() => {
    // A parked right-panel tab must not keep overwriting the target of the
    // surface the user actually sees.
    if (!visible || sessionId === undefined) return undefined
    const owner = focusOwner.current
    if (target === null) {
      if (focusOwners.get(sessionId) === owner) {
        focusOwners.delete(sessionId)
        void apiDelete('/focus', { sessionId }).catch(() => {})
      }
      return undefined
    }
    focusOwners.set(sessionId, owner)
    const timer = setTimeout(() => {
      void apiPost('/focus', {
        sessionId,
        target: {
          path: target.path,
          root: target.root,
          startLine: target.startLine,
          endLine: target.endLine,
          method: target.method,
          directives: target.directives,
          exported: target.exported,
          kind: target.kind,
          fingerprint: target.fingerprint,
        },
      }).catch(() => {})
    }, 250)
    return () => clearTimeout(timer)
  }, [target, sessionId, visible])

  useEffect(
    () => () => {
      const owner = focusOwner.current
      if (sessionId === undefined || focusOwners.get(sessionId) !== owner) return
      focusOwners.delete(sessionId)
      void apiDelete('/focus', { sessionId }).catch(() => {})
    },
    [sessionId],
  )

  /** Pick a whole method from the outline. */
  const pickMethod = useCallback(
    (method) => {
      setActiveMethod(method)
      if (editorView.current !== null) selectLines(editorView.current, method.startLine, method.endLine)
    },
    [],
  )

  /**
   * Drag the divider between the code and the methods column of the right panel.
   * The share is clamped so neither side collapses: the outline keeps a readable
   * minimum and the code keeps the rest.
   */
  const beginSplit = useCallback((event) => {
    event.preventDefault()
    const body = event.currentTarget.parentElement
    if (body === null) return
    const rect = body.getBoundingClientRect()
    if (rect.width === 0) return
    const move = (moveEvent) => {
      const share = (rect.right - moveEvent.clientX) / rect.width
      setOutlineShare(clampOutlineShare(share))
    }
    const stop = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', stop)
      document.body.style.userSelect = ''
    }
    document.body.style.userSelect = 'none'
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', stop)
  }, [])

  /**
   * Tab keyboard: Alt+←/→ walks the definition jumps, Alt+↑/↓ walks methods,
   * Escape closes the popovers.
   */
  useEffect(() => {
    const onKeyDown = (event) => {
      const root = rootRef.current
      if (root === null || event.target === null || !root.contains(event.target)) return
      if (event.key === 'Escape') {
        setDialogOpen(false)
        setMenu(null)
        setDiffView(null)
        setSettings((current) => (current.open ? { open: false, busy: false, error: null } : current))
        return
      }
      // Alt+←/→ is the browser's own back/forward: claim it while the panel has
      // focus, so a jump is undone instead of leaving the whole app.
      if (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        event.preventDefault()
        if (event.key === 'ArrowLeft') void goBack()
        else void goForward()
        return
      }
      if (!event.altKey || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return
      const methods = doc?.outline?.methods ?? []
      if (methods.length === 0) return
      event.preventDefault()
      const index = activeMethod === null ? -1 : methods.findIndex((method) => method.startLine === activeMethod.startLine)
      const nextIndex = event.key === 'ArrowDown'
        ? Math.min(methods.length - 1, index + 1)
        : Math.max(0, index <= 0 ? 0 : index - 1)
      pickMethod(methods[nextIndex])
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [doc, activeMethod, goBack, goForward, pickMethod])

  /**
   * Deliver the composed message to the composer. Without one (a right-panel tab
   * whose composer bridge has not attached yet) the request goes to the
   * clipboard rather than into the void.
   */
  const deliver = useCallback(
    (text, mode) => {
      if (inputActions === undefined) {
        void copyText(text)
        setError(null)
        setNotice('Композер этой сессии недоступен — запрос скопирован в буфер обмена, вставь его в поле ввода')
        setDialogOpen(false)
        return
      }
      inputActions.setDraft(text)
      if (mode === 'send') inputActions.submit()
      setDialogOpen(false)
      setNotice(mode === 'send' ? 'Запрос отправлен — ответ ищи во вкладке Chat' : 'Запрос вставлен в поле ввода — допиши и отправь')
    },
    [inputActions],
  )

  /** A click outside the context menu (or scrolling away) dismisses it. */
  useEffect(() => {
    if (menu === null) return undefined
    const onPointerDown = (event) => {
      if (menuRef.current !== null && event.target instanceof Node && menuRef.current.contains(event.target)) return
      setMenu(null)
    }
    const onScroll = () => setMenu(null)
    window.addEventListener('mousedown', onPointerDown, true)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('mousedown', onPointerDown, true)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [menu])

  /** Persist settings through the host (this also switches the tool set). */
  const saveSettings = useCallback(
    async (patch) => {
      setSettings((current) => ({ ...current, busy: true, error: null }))
      try {
        const body = await apiPost('/config', patch)
        setConfig(body.config)
        setEnforcement(body.config.enforcement)
        if (typeof body.config.palette === 'string') setPalette(body.config.palette)
        if (typeof body.config.codeFontSize === 'number') setCodeFontSize(body.config.codeFontSize)
        setSettings({ open: false, busy: false, error: null })
        setNotice(`Настройки сохранены: режим ${body.config.enforcement === ENFORCEMENT.strict ? 'строгий' : 'мягкий'}`)
        await bootstrap()
        if (activePath !== null) await openFile(activePath)
      } catch (cause) {
        setSettings((current) => ({ ...current, busy: false, error: cause instanceof Error ? cause.message : String(cause) }))
      }
    },
    [bootstrap, openFile, activePath],
  )

  /**
   * Open or close the settings popover.
   *
   * The font size is previewed on the code while the slider moves; the effect
   * below reverts that preview when the panel closes without saving, so the code
   * never keeps a size the config does not have.
   */
  const toggleSettings = useCallback(() => {
    setSettings((current) => ({ open: !current.open, busy: false, error: null }))
  }, [])

  /** Whether the settings panel was open on the previous render. */
  const settingsWasOpen = useRef(false)
  /** Closing the panel (×, ⚙ or Escape) drops the unsaved font-size preview. */
  useEffect(() => {
    if (settings.open) {
      settingsWasOpen.current = true
      return
    }
    if (!settingsWasOpen.current) return
    settingsWasOpen.current = false
    const saved = typeof config?.codeFontSize === 'number' ? config.codeFontSize : CODE_FONT_SIZE.defaultValue
    setCodeFontSize(saved)
  }, [settings.open, config])

  /** Tree column: code search, object filter and the codebase tree. */
  const treeBody = (
    <>
      <SearchPane sessionId={sessionId} onOpen={(path, line) => void openFile(path, line)} />
      <ObjectSearchField
        value={objQuery}
        busy={objBusy}
        error={objError}
        onChange={setObjQuery}
        onClear={() => setObjQuery('')}
      />
      <div className={'bslx-tree'}>
        {objQuery.trim() !== '' ? (
          <ObjectTree
            result={objResult}
            busy={objBusy}
            error={objError}
            query={objQuery.trim()}
            openKeys={objOpen}
            changes={treeChanges}
            onToggle={toggleObject}
            onOpen={(path, line) => void openFile(path, line)}
          />
        ) : (
          <>
            {error !== null && doc === null ? <div className={'bslx-error'}>{error}</div> : null}
            {loading ? <div className={'bslx-hint'}>Загрузка…</div> : null}
            {(() => {
              const renderLevel = (parentPath, depth) => {
                const listing = listings.get(treeKey(activeRoot, parentPath))
                if (listing === undefined) return null
                return listing.map((entry) => (
                  <div key={entry.path}>
                    <TreeNode
                      entry={entry}
                      depth={depth}
                      activePath={activePath}
                      expanded={expanded}
                      rootIndex={activeRoot}
                      change={entry.kind === 'dir'
                        ? treeChanges.folders.get(entry.path) ?? null
                        : treeChanges.files.get(entry.path) ?? null}
                      onToggle={toggle}
                      onOpen={(path) => void openFile(path)}
                    />
                    {entry.kind === 'dir' && expanded.has(treeKey(activeRoot, entry.path))
                      ? renderLevel(entry.path, depth + 1)
                      : null}
                  </div>
                ))
              }
              return renderLevel('', 0)
            })()}
          </>
        )}
      </div>
    </>
  )

  /** The comparison window stands in for the editor while a changed file is open. */
  const diffBody = diffView === null ? null : (
    <DiffView
      view={diffView}
      onClose={() => setDiffView(null)}
      onOpenFile={() => {
        const path = diffView.path
        setDiffView(null)
        void openFile(path)
      }}
      onRefresh={refreshDiff}
    />
  )

  /** Git review column: changed files, one click away from the comparison. */
  const changesBody = (
    <ChangesPane
      state={gitState}
      activePath={diffView === null ? null : diffView.path}
      onOpen={(file) => void openDiff(file)}
      onRefresh={() => void refreshGit()}
      onClose={() => setGitOpen(false)}
    />
  )

  /** Editor column: change review, the editor itself and its floating controls. */
  const editorBody = (
    <>
      {diffBody}
      <DiffPanel diff={diff} onClose={() => setDiff(null)} />
      <div className={'bslx-editor-wrap'} ref={wrapRef} data-bslx-hidden={diffView === null ? 'false' : 'true'}>
        <div className={'bslx-editor'} ref={editorHost}>
          {doc === null ? (
            error !== null ? (
              <div className={'bslx-error'}>{error}</div>
            ) : (
              <div className={'bslx-hint'}>
                {isSidebar
                  ? 'Открой модуль в дереве — вернуться к дереву можно стрелкой ←'
                  : 'Выбери модуль в дереве слева или найди строку поиском'}
              </div>
            )
          ) : null}
        </div>
        {anchor !== null && !dialogOpen && target !== null && diffView === null ? (
          <SelectionActionButton
            x={anchor.x}
            y={anchor.y}
            title={`Чат: ${target.method ?? 'выделение'} · L${target.startLine}–L${target.endLine}`}
            onClick={() => {
              setMenu(null)
              setDialogOpen(true)
            }}
          />
        ) : null}
        {menu !== null && target !== null && diffView === null ? (
          <SelectionMenu
            x={menu.x}
            y={menu.y}
            target={target}
            containingMethod={containingMethod}
            containerRef={menuRef}
            onAsk={() => {
              setMenu(null)
              setDialogOpen(true)
            }}
            onSelectMethod={() => {
              setMenu(null)
              if (containingMethod !== null) pickMethod(containingMethod)
            }}
          />
        ) : null}
      </div>
    </>
  )

  /** Notices, the conflict bar, the settings popover: shared by both layouts. */
  const statusLines = (
    <>
      {notice === null ? null : <div className={'bslx-notice'}>{notice}</div>}
      {error !== null && doc !== null ? <div className={'bslx-error'}>{error}</div> : null}
      {saveConflict === null ? null : (
        <div className={'bslx-conflict'}>
          <span className={'bslx-conflict-text'}>{saveConflict}</span>
          <button
            type={'button'}
            className={'bslx-btn'}
            title={'Отбросить несохранённые правки и прочитать файл заново'}
            onClick={() => {
              setSaveConflict(null)
              void refreshFile({ force: true })
            }}
          >
            Перечитать
          </button>
          <button
            type={'button'}
            className={'bslx-btn bslx-btn-warn'}
            title={'Записать текст редактора поверх версии с диска'}
            onClick={() => void saveFile({ force: true })}
            disabled={saving}
          >
            Сохранить поверх
          </button>
        </div>
      )}
      {settings.open ? (
        <SettingsPane
          config={config}
          busy={settings.busy}
          error={settings.error}
          onSave={(patch) => void saveSettings(patch)}
          onClose={toggleSettings}
          onFontSizeChange={setCodeFontSize}
        />
      ) : null}
    </>
  )

  const dialog = dialogOpen && target !== null ? (
    <AskDialog
      target={target}
      enforcement={enforcement}
      busy={false}
      onClose={() => setDialogOpen(false)}
      onDraft={(text) => deliver(text, 'draft')}
      onSend={(text) => deliver(text, 'send')}
    />
  ) : null

  if (isSidebar) {
    const codePane = pane === 'code'
    const rootPath = roots[activeRoot]?.path ?? ''
    /** The outline is a column beside the code — the same arrangement as the tab. */
    const methodsPane = codePane && outlineOpen && doc !== null
    return (
      <div
        className={'bslx-root bslx-root-sb'}
        ref={rootRef}
        data-bslx-palette={palette}
        data-bslx-pane={codePane ? 'code' : 'tree'}
        data-bslx-methods={methodsPane ? 'true' : 'false'}
        style={{ '--bslx-code-font-size': `${codeFontSize}px` }}
      >
        <div className={'bslx-sb-bar'}>
          {codePane ? (
            <button type={'button'} className={'bslx-icon'} title={'К дереву кодовой базы'} onClick={() => setPane('tree')}>
              ←
            </button>
          ) : null}
          <span className={'bslx-sb-title'} title={codePane ? (doc?.path ?? '') : rootPath}>
            {codePane ? (
              <>
                {doc === null ? 'Модуль' : moduleLabel(doc.path)}
                {dirty ? <span className={'bslx-dirty'} title={'Несохранённые изменения'}>●</span> : null}
              </>
            ) : (
              <>
                <strong>1C</strong>
                {roots.length > 1 ? (
                  <select
                    className={'bslx-root-select'}
                    value={String(activeRoot)}
                    title={'Корень кодовой базы'}
                    onChange={(event) => switchRoot(Number(event.target.value))}
                  >
                    {roots.map((root, index) => (
                      <option key={root.path} value={String(index)}>{root.path}</option>
                    ))}
                  </select>
                ) : (
                  <span className={'bslx-sb-sub'}>{rootPath === '' ? 'корень не найден' : rootPath.split('/').filter(Boolean).pop()}</span>
                )}
              </>
            )}
          </span>
          {codePane ? (
            <>
              {doc !== null && (gitBase !== null || quickDiffProblem) ? (
                <QuickDiffChip
                  summary={quickDiff}
                  problem={quickDiffProblem}
                  error={gitBaseError}
                  onOpen={openCurrentDiff}
                  onRetry={() => void loadGitBase(doc.path, doc.root)}
                />
              ) : null}
              {stale && !dirty ? (
                <button
                  type={'button'}
                  className={'bslx-btn bslx-btn-warn'}
                  title={'Файл изменился на диске — показать'}
                  onClick={() => void refreshFile()}
                >
                  ↻
                </button>
              ) : null}
              {dirty || saveConflict !== null ? (
                <button
                  type={'button'}
                  className={'bslx-btn bslx-btn-primary'}
                  title={'Сохранить (Ctrl+S)'}
                  onClick={() => void saveFile()}
                  disabled={saving}
                >
                  {saving ? '…' : 'Сохранить'}
                </button>
              ) : (
                <button
                  type={'button'}
                  className={'bslx-icon'}
                  title={'Перечитать файл и показать изменения'}
                  onClick={() => void refreshFile()}
                  disabled={activePath === null}
                >
                  ⟳
                </button>
              )}
              {target === null ? null : (
                <button
                  type={'button'}
                  className={'bslx-btn bslx-btn-primary'}
                  title={`Чат: ${target.method ?? 'выделение'} · L${target.startLine}–L${target.endLine}`}
                  onClick={() => setDialogOpen(true)}
                >
                  Чат
                </button>
              )}
            </>
          ) : (
            <button type={'button'} className={'bslx-icon'} title={'Обновить дерево'} onClick={() => void bootstrap()}>
              ⟳
            </button>
          )}
          {/* Available from both panes: the changed-files column replaces the tree,
              and a click on a file opens the comparison beside the chat. */}
          <button
            type={'button'}
            className={'bslx-icon bslx-icon-text'}
            data-active={gitOpen ? 'true' : 'false'}
            title={'Diff: изменения в git'}
            aria-label={'Diff'}
            aria-pressed={gitOpen ? 'true' : 'false'}
            onClick={toggleGit}
          >
            Diff
          </button>
          {/* Available from both panes: from the tree it brings the module's code
              pane first, so the methods of the open module are always one click away. */}
          <button
            type={'button'}
            className={'bslx-icon'}
            data-active={methodsPane ? 'true' : 'false'}
            title={methodsPane ? 'Скрыть панель методов' : 'Показать панель методов'}
            aria-label={'Панель методов'}
            onClick={() => {
              const next = !methodsPane
              if (next) setPane('code')
              setOutlineOpen(next)
            }}
            disabled={doc === null}
          >
            ☰
          </button>
          <button
            type={'button'}
            className={'bslx-icon'}
            title={'Настройки плагина'}
            onClick={toggleSettings}
          >
            ⚙
          </button>
        </div>
        {statusLines}
        <div className={'bslx-sb-body'}>
          <div className={'bslx-side bslx-sb-tree'}>{gitOpen ? changesBody : treeBody}</div>
          <div className={'bslx-main bslx-sb-code'}>{editorBody}</div>
          {methodsPane ? (
            <>
              <div
                className={'bslx-sb-split'}
                role={'separator'}
                aria-orientation={'vertical'}
                aria-label={'Ширина панели методов'}
                title={'Потяни, чтобы изменить ширину панели методов'}
                onMouseDown={beginSplit}
                onDoubleClick={() => setOutlineShare(OUTLINE_SHARE_DEFAULT)}
              />
              <div className={'bslx-sb-outline'} style={{ width: `${Math.round(outlineShare * 100)}%` }}>
                <OutlinePane
                  outline={doc.outline ?? null}
                  activeMethod={activeMethod}
                  onPick={pickMethod}
                  onClose={() => setOutlineOpen(false)}
                />
              </div>
            </>
          ) : null}
        </div>
        {dialog}
      </div>
    )
  }

  return (
    <div
      className={'bslx-root'}
      ref={rootRef}
      data-bslx-palette={palette}
      style={{ '--bslx-code-font-size': `${codeFontSize}px` }}
    >
      <div className={'bslx-side'}>
        <div className={'bslx-side-head'}>
          <strong>1C</strong>
          {roots.length > 1 ? (
            <select
              className={'bslx-root-select'}
              value={String(activeRoot)}
              title={'Корень кодовой базы'}
              onChange={(event) => switchRoot(Number(event.target.value))}
            >
              {roots.map((root, index) => (
                <option key={root.path} value={String(index)}>{root.path}</option>
              ))}
            </select>
          ) : (
            <span className={'bslx-root-path'} title={roots[0]?.path ?? ''}>{roots[0]?.path ?? 'корень не найден'}</span>
          )}
          <button type={'button'} className={'bslx-icon'} title={'Обновить'} onClick={() => void bootstrap()}>⟳</button>
        </div>
        {gitOpen ? changesBody : treeBody}
      </div>

      <div className={'bslx-main'}>
        <div className={'bslx-bar'}>
          <span className={'bslx-path'} title={doc?.path ?? ''}>{doc?.path ?? 'файл не открыт'}</span>
          {dirty ? <span className={'bslx-dirty'} title={'Несохранённые изменения'}>●</span> : null}
          {doc !== null && (gitBase !== null || quickDiffProblem) ? (
            <QuickDiffChip
              summary={quickDiff}
              problem={quickDiffProblem}
              error={gitBaseError}
              onOpen={openCurrentDiff}
              onRetry={() => void loadGitBase(doc.path, doc.root)}
            />
          ) : null}
          {stale && !dirty ? (
            <button type={'button'} className={'bslx-btn bslx-btn-warn'} onClick={() => void refreshFile()}>
              Файл изменился — показать
            </button>
          ) : null}
          {target === null ? null : (
            <>
              <span className={'bslx-target'}>
                {target.method === null ? (target.kind === 'file' ? 'весь файл' : 'выделение') : target.method}
                {' · '}L{target.startLine}–L{target.endLine}
              </span>
              <button
                type={'button'}
                className={'bslx-btn bslx-btn-primary'}
                title={'Отправить фрагмент в чат агенту'}
                onClick={() => setDialogOpen(true)}
              >
                Чат
              </button>
            </>
          )}
          <button
            type={'button'}
            className={'bslx-btn bslx-btn-primary'}
            title={'Сохранить файл (Ctrl+S)'}
            onClick={() => void saveFile()}
            disabled={saving || (doc === null) || (!dirty && saveConflict === null)}
          >
            {saving ? '…' : 'Сохранить'}
          </button>
          <button
            type={'button'}
            className={'bslx-btn'}
            data-active={gitOpen ? 'true' : 'false'}
            title={'Diff: изменения в git'}
            aria-pressed={gitOpen ? 'true' : 'false'}
            onClick={toggleGit}
          >
            Diff{gitState.data !== null && gitState.data.available ? ` ${gitState.data.files.length}` : ''}
          </button>
          <button
            type={'button'}
            className={'bslx-btn'}
            title={'Перечитать файл и показать изменения'}
            onClick={() => void refreshFile()}
            disabled={activePath === null}
          >
            Обновить файл
          </button>
          <button
            type={'button'}
            className={'bslx-icon'}
            data-active={outlineOpen ? 'true' : 'false'}
            title={outlineOpen ? 'Скрыть панель методов' : 'Показать панель методов'}
            aria-label={'Панель методов'}
            onClick={() => setOutlineOpen((open) => !open)}
            disabled={doc === null}
          >
            ☰
          </button>
          <button
            type={'button'}
            className={'bslx-icon'}
            title={'Настройки плагина'}
            onClick={toggleSettings}
          >
            ⚙
          </button>
        </div>
        {statusLines}
        {editorBody}
      </div>

      {outlineOpen && doc !== null ? (
        <div className={'bslx-outline-pane'}>
          <OutlinePane
            outline={doc.outline ?? null}
            activeMethod={activeMethod}
            onPick={pickMethod}
            onClose={() => setOutlineOpen(false)}
          />
        </div>
      ) : null}

      {dialog}
    </div>
  )
}
