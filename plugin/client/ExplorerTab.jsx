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
 * @module dsh-1c-explorer/client/ExplorerTab
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { ENFORCEMENT, buildTarget, renderPromptMessage } from '../shared/bsl-context.js'
import { lineDiff } from '../shared/bsl-diff.js'
import { apiDelete, apiGet, apiPost } from './api.js'
import { createEditor, selectLines } from './editor.js'
import { DiffPanel, OutlinePane, SelectionActionButton, SelectionMenu, SettingsPane } from './panels.jsx'

/** Rows one directory listing returns; deeper clicks re-fetch. */
const TREE_PAGE = 500

/** Listings and expansion state are keyed per root: several roots can share paths. */
const treeKey = (rootIndex, path) => `${rootIndex}::${path}`
/** How often the open module is checked for external changes. */
const STALE_POLL_MS = 8000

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

/** One tree row. */
function TreeNode({ entry, depth, activePath, expanded, rootIndex = 0, onToggle, onOpen }) {
  const isDir = entry.kind === 'dir'
  const isOpen = expanded.has(`${rootIndex}::${entry.path}`)
  return (
    <button
      type={'button'}
      className={'bslx-node'}
      data-kind={entry.kind}
      data-active={!isDir && activePath === entry.path ? 'true' : 'false'}
      style={{ paddingLeft: `${8 + depth * 12}px` }}
      onClick={() => (isDir ? onToggle(entry.path) : onOpen(entry.path))}
      title={entry.path}
    >
      <span className={'bslx-caret'}>{isDir ? (isOpen ? '▾' : '▸') : ''}</span>
      <span className={'bslx-name'}>{entry.name}</span>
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
export function ObjectTree({ result, busy, error, query, openKeys, onToggle, onOpen }) {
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
            return (
              <div key={key}>
                <button
                  type={'button'}
                  className={'bslx-node bslx-obj-row'}
                  data-kind={object.modules.length === 0 ? 'quiet' : 'dir'}
                  title={`${type}.${object.name}`}
                  style={{ paddingLeft: '20px' }}
                  onClick={() => onToggle(key)}
                >
                  <span className={'bslx-caret'}>{object.modules.length === 0 ? '' : (isOpen ? '▾' : '▸')}</span>
                  <span className={'bslx-name'}>{object.synonym ?? object.name}</span>
                  {object.synonym !== null && object.synonym !== object.name
                    ? <span className={'bslx-obj-tech'}>{object.name}</span>
                    : null}
                </button>
                {isOpen
                  ? object.modules.map((modulePath) => (
                    <button
                      type={'button'}
                      key={modulePath}
                      className={'bslx-node bslx-obj-mod-row'}
                      style={{ paddingLeft: '46px' }}
                      title={modulePath}
                      onClick={() => onOpen(modulePath, 1)}
                    >
                      <span className={'bslx-caret'} />
                      <span className={'bslx-name'}>{moduleLabel(modulePath)}</span>
                    </button>
                  ))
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

  /** Load the roots, the config and the top-level listing once per session. */
  const bootstrap = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [rootsBody, configBody] = await Promise.all([
        apiGet('/roots', { sessionId }),
        apiGet('/config'),
      ])
      const available = rootsBody.roots.filter((entry) => entry.available)
      setRoots(available)
      setConfig(configBody.config ?? null)
      if (configBody.config?.enforcement !== undefined) setEnforcement(configBody.config.enforcement)
      if (typeof configBody.config?.palette === 'string') setPalette(configBody.config.palette)
      const tree = await apiGet('/tree', { sessionId, root: available[0]?.path, path: '' })
      setListings(new Map([[treeKey(0, ''), tree.entries.slice(0, TREE_PAGE)]]))
      setExpanded(new Set())
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }, [sessionId])

  useEffect(() => {
    void bootstrap()
  }, [bootstrap])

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
      void apiGet('/tree', { sessionId, root: roots[index]?.path, path: '' })
        .then((body) => setListings(new Map([[treeKey(index, ''), body.entries.slice(0, TREE_PAGE)]])))
        .catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)))
    },
    [roots, sessionId],
  )

  /** Apply one freshly read module (open and refresh share this). */
  const applyDocument = useCallback((body, focusLine) => {
    setActivePath(body.path)
    setDoc(body)
    setBaseline({ text: body.text, mtime: body.mtime, hash: body.hash })
    setStale(false)
    setSelection({ startLine: focusLine ?? 1, endLine: focusLine ?? 1, empty: true })
    setActiveMethod(null)
  }, [])

  /** Open a module: read it, keep the outline the host parsed. */
  const openFile = useCallback(
    async (path, focusLine = null) => {
      setError(null)
      setNotice(null)
      setDiff(null)
      if (isSidebar) setPane('code')
      try {
        applyDocument(await apiGet('/file', { sessionId, root: roots[activeRoot]?.path, path }), focusLine)
      } catch (cause) {
        setDoc(null)
        setBaseline(null)
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    },
    [applyDocument, activeRoot, isSidebar, roots, sessionId],
  )

  /**
   * Re-read the open module. When the text changed, show the diff and select the
   * changed range — this is how the user sees what the agent did.
   */
  const refreshFile = useCallback(
    async ({ silent = false } = {}) => {
      if (activePath === null) return
      setError(null)
      try {
        const body = await apiGet('/file', { sessionId, root: roots[activeRoot]?.path, path: activePath })
        const changes = baseline === null ? { changed: false } : lineDiff(baseline.text, body.text)
        setDoc(body)
        setBaseline({ text: body.text, mtime: body.mtime, hash: body.hash })
        setStale(false)
        setDiff(changes.changed ? changes : null)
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
    [activePath, activeRoot, baseline, roots, sessionId],
  )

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

  /** Recreate the editor whenever the document changes. */
  useEffect(() => {
    if (editorHost.current === null) return undefined
    editorView.current?.destroy()
    editorView.current = null
    if (doc === null) return undefined
    const view = createEditor({
      parent: editorHost.current,
      text: doc.text,
      onSelection: (next) => setSelection(next),
      onSelectionAnchor: handleSelectionAnchor,
      onContextMenu: handleContextMenu,
    })
    editorView.current = view
    const initial = selection?.startLine ?? 1
    selectLines(view, initial, initial)
    return () => {
      view.destroy()
      editorView.current = null
    }
    // `selection` is intentionally not a dependency: it is applied once on open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc])

  /** Poll the open module's mtime so an agent edit does not go unnoticed. */
  useEffect(() => {
    if (!visible || activePath === null || baseline === null) return undefined
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      void apiGet('/stat', { sessionId, root: roots[activeRoot]?.path, path: activePath })
        .then((body) => {
          if (body.mtime !== baseline.mtime) setStale(true)
        })
        .catch(() => {})
    }, STALE_POLL_MS)
    return () => clearInterval(timer)
  }, [activePath, activeRoot, baseline, roots, sessionId, visible])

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
        text: doc.text,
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
      text: doc.text,
      startLine: selection.startLine,
      endLine: selection.endLine,
      method: containingMethod,
      kind: 'selection',
    })
  }, [doc, selection, containingMethod])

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

  /** Tab keyboard: Alt+↑/↓ walks methods, Escape closes the popovers. */
  useEffect(() => {
    const onKeyDown = (event) => {
      const root = rootRef.current
      if (root === null || event.target === null || !root.contains(event.target)) return
      if (event.key === 'Escape') {
        setDialogOpen(false)
        setMenu(null)
        setSettings((current) => (current.open ? { open: false, busy: false, error: null } : current))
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
  }, [doc, activeMethod, pickMethod])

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

  /** Editor column: change review, the editor itself and its floating controls. */
  const editorBody = (
    <>
      <DiffPanel diff={diff} onClose={() => setDiff(null)} />
      <div className={'bslx-editor-wrap'} ref={wrapRef}>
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
        {anchor !== null && !dialogOpen && target !== null ? (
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
        {menu !== null && target !== null ? (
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

  /** Notices, the settings popover and the ask dialog are shared by both layouts. */
  const statusLines = (
    <>
      {notice === null ? null : <div className={'bslx-notice'}>{notice}</div>}
      {error !== null && doc !== null ? <div className={'bslx-error'}>{error}</div> : null}
      {settings.open ? (
        <SettingsPane
          config={config}
          busy={settings.busy}
          error={settings.error}
          onSave={(patch) => void saveSettings(patch)}
          onClose={() => setSettings({ open: false, busy: false, error: null })}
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
      >
        <div className={'bslx-sb-bar'}>
          {codePane ? (
            <button type={'button'} className={'bslx-icon'} title={'К дереву кодовой базы'} onClick={() => setPane('tree')}>
              ←
            </button>
          ) : null}
          <span className={'bslx-sb-title'} title={codePane ? (doc?.path ?? '') : rootPath}>
            {codePane ? (
              doc === null ? 'Модуль' : moduleLabel(doc.path)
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
              {stale ? (
                <button
                  type={'button'}
                  className={'bslx-btn bslx-btn-warn'}
                  title={'Файл изменился на диске — показать'}
                  onClick={() => void refreshFile()}
                >
                  ↻
                </button>
              ) : null}
              <button
                type={'button'}
                className={'bslx-icon'}
                title={'Перечитать файл и показать изменения'}
                onClick={() => void refreshFile()}
                disabled={activePath === null}
              >
                ⟳
              </button>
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
            onClick={() => setSettings({ open: !settings.open, busy: false, error: null })}
          >
            ⚙
          </button>
        </div>
        {statusLines}
        <div className={'bslx-sb-body'}>
          <div className={'bslx-side bslx-sb-tree'}>{treeBody}</div>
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
    <div className={'bslx-root'} ref={rootRef} data-bslx-palette={palette}>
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
        {treeBody}
      </div>

      <div className={'bslx-main'}>
        <div className={'bslx-bar'}>
          <span className={'bslx-path'} title={doc?.path ?? ''}>{doc?.path ?? 'файл не открыт'}</span>
          {stale ? (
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
            onClick={() => setSettings({ open: !settings.open, busy: false, error: null })}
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
