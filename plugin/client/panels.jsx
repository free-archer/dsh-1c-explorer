/**
 * Small panels used by the explorer surfaces: the method outline, the "what
 * changed" diff, the git review (changed files + the side-by-side comparison) and
 * the settings popover. Kept separate from `ExplorerTab` so the tab body stays
 * about the file flow.
 *
 * @module dsh-1c-explorer/client/panels
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { diffLines, diffRows } from '../shared/bsl-diff.js'
import { CODE_FONT_SIZE, normalizeCodeFontSize } from '../shared/ui-prefs.js'

/**
 * Method/region outline of the open module.
 *
 * One component for both surfaces: the tab shows it as a right-hand column, the
 * narrow right panel shows it full height (there is no room for a second column
 * there). `onClose` renders the × in the header, so the panel is hidden by the
 * same kind of control that opened it.
 *
 * @param {object} props - panel props.
 * @param {{ methods: Array<object>, regions: Array<object> } | null} props.outline - parsed outline, or null when no module is open.
 * @param {{ startLine: number } | null} props.activeMethod - method to mark as current.
 * @param {(method: object) => void} props.onPick - click on a method row.
 * @param {(() => void) | null} [props.onClose] - hide-the-panel action; no × when omitted.
 */
export function OutlinePane({ outline, activeMethod, onPick, onClose = null }) {
  const methods = outline === null ? [] : outline.methods
  const regions = new Map((outline === null ? [] : outline.regions).map((region) => [region.name, region]))
  return (
    <div className={'bslx-outline'}>
      <div className={'bslx-outline-head'}>
        <span className={'bslx-outline-title'}>
          Методы{outline === null ? '' : ` · ${methods.length}`}
        </span>
        {onClose === null ? null : (
          <button
            type={'button'}
            className={'bslx-icon'}
            title={'Скрыть панель методов'}
            aria-label={'Скрыть панель методов'}
            onClick={onClose}
          >
            ×
          </button>
        )}
      </div>
      {outline === null ? <div className={'bslx-hint'}>Нет открытого модуля</div> : null}
      {methods.map((method) => {
        const region = method.region.length > 0 ? regions.get(method.region[method.region.length - 1]) : undefined
        return (
          <button
            type={'button'}
            key={`${method.name}-${method.startLine}`}
            className={'bslx-method'}
            data-active={activeMethod !== null && activeMethod.startLine === method.startLine ? 'true' : 'false'}
            onClick={() => onPick(method)}
            title={`${method.kind === 'function' ? 'Функция' : 'Процедура'} ${method.name}, строки ${method.startLine}–${method.endLine}`}
          >
            <span className={'bslx-method-kind'}>{method.kind === 'function' ? 'Ф' : 'П'}</span>
            <span className={'bslx-method-name'}>{method.name}</span>
            {method.exported ? <span className={'bslx-badge'}>Экспорт</span> : null}
            <span className={'bslx-method-lines'}>{method.startLine}</span>
            {region === undefined ? null : <span className={'bslx-region'}>{region.name}</span>}
          </button>
        )
      })}
      {outline !== null && methods.length === 0 ? <div className={'bslx-hint'}>В модуле нет методов</div> : null}
    </div>
  )
}

/** Line-level diff of the last refresh, collapsed by default. */
export function DiffPanel({ diff, onClose }) {
  if (diff === null || !diff.changed) return null
  return (
    <div className={'bslx-diff'}>
      <div className={'bslx-diff-head'}>
        <strong>Изменения в файле</strong>
        <span className={'bslx-diff-stat'}>
          <span className={'bslx-diff-minus'}>−{diff.removedCount}</span>
          <span className={'bslx-diff-plus'}>+{diff.addedCount}</span>
        </span>
        <button type={'button'} className={'bslx-icon'} onClick={onClose} aria-label={'Закрыть дифф'}>×</button>
      </div>
      <div className={'bslx-diff-body'}>
        {diff.hunks.map((hunk) => (
          <div key={hunk.startLine} className={'bslx-hunk'}>
            <div className={'bslx-hunk-head'}>@@ строка {hunk.startLine} @@</div>
            {hunk.removed.map((line, index) => (
              <div key={`r${index}`} className={'bslx-diff-line'} data-kind={'removed'}>{`- ${line}`}</div>
            ))}
            {hunk.added.map((line, index) => (
              <div key={`a${index}`} className={'bslx-diff-line'} data-kind={'added'}>{`+ ${line}`}</div>
            ))}
            {hunk.truncated ? <div className={'bslx-hint'}>… изменения обрезаны</div> : null}
          </div>
        ))}
      </div>
    </div>
  )
}

/**
 * Status letter of one changed file, as git prints it in `git status --short`.
 * @param {object} file - status entry.
 * @returns {string} one letter.
 */
function statusLetter(file) {
  if (file.kind === 'untracked') return 'U'
  if (file.kind === 'conflicted') return '!'
  if (file.index !== ' ' && file.index !== '?') return file.index
  return file.worktree
}

/**
 * Git review: the files that differ from `HEAD`, grouped the way VS Code groups
 * them (staged first, then the working-tree changes).
 *
 * The panel is a column of the explorer, not a modal: clicking a file opens the
 * comparison in the editor area, and the list stays visible so the next file is
 * one click away.
 *
 * @param {object} props - panel props.
 * @param {{ loading: boolean, error: string | null, data: object | null }} props.state - last `/git/status` answer.
 * @param {string | null} props.activePath - file currently shown in the comparison.
 * @param {(file: object) => void} props.onOpen - open one file's comparison.
 * @param {() => void} props.onRefresh - re-read the list.
 * @param {() => void} props.onClose - return to the file tree.
 */
export function ChangesPane({ state, activePath, onOpen, onRefresh, onClose }) {
  const data = state.data
  const files = data !== null && data.files !== undefined ? data.files : []
  const staged = files.filter((file) => file.staged)
  const unstaged = files.filter((file) => file.unstaged)

  /** One group of rows, with its own caption. */
  const group = (title, entries) => (entries.length === 0 ? null : (
    <div className={'bslx-change-group'} key={title}>
      <div className={'bslx-change-group-head'}>
        <span>{title}</span>
        <span className={'bslx-change-group-count'}>{entries.length}</span>
      </div>
      {entries.map((file) => (
        <button
          type={'button'}
          key={`${title}:${file.path}`}
          className={'bslx-change-row'}
          data-active={activePath === file.path ? 'true' : 'false'}
          data-kind={file.kind}
          title={file.origPath === null || file.origPath === undefined ? file.path : `${file.origPath} → ${file.path}`}
          onClick={() => onOpen(file)}
        >
          <span className={'bslx-change-flag'} data-kind={file.kind}>{statusLetter(file)}</span>
          <span className={'bslx-change-path'}>{file.path}</span>
        </button>
      ))}
    </div>
  ))

  return (
    <div className={'bslx-changes'} data-bslx-changes={'true'}>
      <div className={'bslx-changes-head'}>
        <strong>Diff</strong>
        {data !== null && data.available ? <span className={'bslx-changes-count'}>{files.length}</span> : null}
        <button type={'button'} className={'bslx-icon'} title={'Перечитать изменения'} onClick={onRefresh}>⟳</button>
        <button type={'button'} className={'bslx-icon'} title={'К файлам кодовой базы'} aria-label={'К файлам'} onClick={onClose}>×</button>
      </div>
      {state.error === null ? null : <div className={'bslx-error'}>{state.error}</div>}
      {state.loading && data === null ? <div className={'bslx-hint'}>Читаю git…</div> : null}
      {data !== null && !data.available ? (
        <div className={'bslx-hint'}>{data.reason ?? 'git недоступен для этого корня'}</div>
      ) : null}
      {data !== null && data.available && files.length === 0
        ? <div className={'bslx-hint'}>Изменений нет — рабочее дерево совпадает с HEAD</div>
        : null}
      <div className={'bslx-changes-list'}>
        {group('Проиндексировано', staged)}
        {group('Изменения', unstaged)}
      </div>
      {data !== null && data.truncated === true ? <div className={'bslx-hint'}>Список обрезан — остальное смотрите в git</div> : null}
    </div>
  )
}

/** Rows one comparison renders before it stops. */
const DIFF_ROWS_LIMIT = 2600
/** Below this width a two-column comparison is unreadable: switch to unified. */
const DIFF_SPLIT_MIN_WIDTH = 620
/** `useLayoutEffect` only exists in a browser; SSR falls back to `useEffect`. */
const useBrowserLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

/**
 * One row of the side-by-side comparison: old side and new side share the row, so
 * a replaced line is readable without jumping between lists.
 * @param {{ row: object }} props - aligned row.
 */
function SplitRow({ row }) {
  return (
    <div className={'bslx-diffview-row'} data-kind={row.kind}>
      <span className={'bslx-diffview-no'}>{row.oldNo === null ? '' : row.oldNo}</span>
      <span className={'bslx-diffview-cell'} data-side={'old'} title={row.oldText}>{row.oldText}</span>
      <span className={'bslx-diffview-no'}>{row.newNo === null ? '' : row.newNo}</span>
      <span className={'bslx-diffview-cell'} data-side={'new'} title={row.newText}>{row.newText}</span>
    </div>
  )
}

/**
 * The same row in unified form — what a narrow column can actually show. A
 * replaced line becomes two rows (`-` then `+`), matching the familiar unified
 * diff instead of two columns squeezed into 340px.
 * @param {{ row: object }} props - aligned row.
 */
function UnifiedRow({ row }) {
  const prefix = row.kind === 'add' ? '+ ' : row.kind === 'ctx' ? '  ' : '- '
  if (row.kind === 'ctx') {
    return (
      <div className={'bslx-diffview-row'} data-kind={'ctx'}>
        <span className={'bslx-diffview-no'}>{row.oldNo}</span>
        <span className={'bslx-diffview-no'}>{row.newNo}</span>
        <span className={'bslx-diffview-cell'} data-side={'new'} title={row.newText}>{`${prefix}${row.newText}`}</span>
      </div>
    )
  }
  return (
    <>
      {row.oldNo === null ? null : (
        <div className={'bslx-diffview-row'} data-kind={'del'}>
          <span className={'bslx-diffview-no'}>{row.oldNo}</span>
          <span className={'bslx-diffview-no'} />
          <span className={'bslx-diffview-cell'} data-side={'old'} title={row.oldText}>{`- ${row.oldText}`}</span>
        </div>
      )}
      {row.newNo === null ? null : (
        <div className={'bslx-diffview-row'} data-kind={row.kind === 'add' ? 'add' : 'chg'}>
          <span className={'bslx-diffview-no'} />
          <span className={'bslx-diffview-no'}>{row.newNo}</span>
          <span className={'bslx-diffview-cell'} data-side={'new'} title={row.newText}>{`+ ${row.newText}`}</span>
        </div>
      )}
    </>
  )
}

/**
 * Side-by-side comparison of one changed file: `HEAD` on the left, the working
 * copy on the right, with the removed line and the line that replaced it sharing
 * a row — the arrangement VS Code uses, which is what makes a change readable.
 *
 * The diff is computed here from the two texts the host returned, so switching to
 * another file does not need a second request and the same `diffLines` that marks
 * the editor is used for the window.
 *
 * @param {object} props - panel props.
 * @param {{ path: string, loading: boolean, error: string | null, data: object | null }} props.view - one `/git/diff` answer.
 * @param {() => void} props.onClose - close the comparison and return to the editor.
 * @param {() => void} props.onOpenFile - open the working copy in the editor.
 * @param {() => void} props.onRefresh - re-read both sides.
 */
export function DiffView({ view, onClose, onOpenFile, onRefresh }) {
  const data = view.data
  const hostRef = useRef(null)
  /** Narrow columns get the unified form: two text columns would show ~20 chars each. */
  const [narrow, setNarrow] = useState(false)
  // Measure before the first paint, so a narrow column never flashes the
  // two-column form; the observer keeps it right when the panel is resized.
  useBrowserLayoutEffect(() => {
    const host = hostRef.current
    if (host === null) return
    const width = host.getBoundingClientRect().width
    if (width > 0) setNarrow(width < DIFF_SPLIT_MIN_WIDTH)
  }, [data])
  useEffect(() => {
    const host = hostRef.current
    if (host === null || typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? 0
      setNarrow(width > 0 && width < DIFF_SPLIT_MIN_WIDTH)
    })
    observer.observe(host)
    return () => observer.disconnect()
  }, [data])
  const unsupported = data !== null && data.available === true && (
    data.base?.binary === true
    || data.base?.tooLarge === true
    || data.current?.binary === true
    || data.current?.tooLarge === true
  )
  const diff = useMemo(() => {
    if (data === null || data.available !== true || unsupported) return null
    const before = data.base?.text === null || data.base?.text === undefined ? '' : data.base.text
    const after = data.current?.text === null || data.current?.text === undefined ? '' : data.current.text
    return diffLines(before, after)
  }, [data, unsupported])
  const rows = useMemo(() => (diff === null ? [] : diffRows(diff.hunks)), [diff])
  const shown = rows.slice(0, DIFF_ROWS_LIMIT)

  return (
    <div className={'bslx-diffview'} data-bslx-diffview={'true'} ref={hostRef}>
      <div className={'bslx-diffview-head'}>
        <span className={'bslx-diffview-path'} title={view.path}>{view.path}</span>
        {diff === null ? null : (
          <span className={'bslx-diff-stat'}>
            <span className={'bslx-diff-minus'}>−{diff.removedCount}</span>
            <span className={'bslx-diff-plus'}>+{diff.addedCount}</span>
          </span>
        )}
        {data?.head ? <span className={'bslx-diffview-head-commit'} title={'Версия для сравнения — HEAD'}>{data.head}</span> : null}
        <button
          type={'button'}
          className={'bslx-btn'}
          title={'Открыть рабочую копию в редакторе'}
          onClick={onOpenFile}
          disabled={data === null || data.current?.exists !== true}
        >
          Открыть
        </button>
        <button type={'button'} className={'bslx-icon'} title={'Перечитать файл и HEAD'} onClick={onRefresh}>⟳</button>
        <button type={'button'} className={'bslx-icon'} title={'Закрыть сравнение'} aria-label={'Закрыть сравнение'} onClick={onClose}>×</button>
      </div>
      {view.error === null ? null : <div className={'bslx-error'}>{view.error}</div>}
      {view.loading ? <div className={'bslx-hint'}>Сравниваю с HEAD…</div> : null}
      {data !== null && data.available === false ? (
        <div className={'bslx-hint'}>{data.reason ?? 'git недоступен для этого корня'}</div>
      ) : null}
      {unsupported ? (
        <div className={'bslx-hint'}>
          Файл не сравнить построчно: он двоичный или больше лимита редактора. Откройте его во внешнем git-клиенте.
        </div>
      ) : null}
      {diff !== null && diff.changed === false ? <div className={'bslx-hint'}>Файл совпадает с HEAD</div> : null}
      {diff !== null && diff.changed ? (
        <div className={'bslx-diffview-body'} data-layout={narrow ? 'unified' : 'split'}>
          {shown.map((row, index) => (
            row.kind === 'hunk' ? (
              <div key={index} className={'bslx-diffview-hunk'}>{row.text}</div>
            ) : narrow ? (
              <UnifiedRow key={index} row={row} />
            ) : (
              <SplitRow key={index} row={row} />
            )
          ))}
          {rows.length > shown.length ? (
            <div className={'bslx-hint'}>… сравнение обрезано: {rows.length - shown.length} строк не показаны</div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/**
 * Settings popover: codebase roots, the enforcement mode, the syntax palette and
 * the code font size.
 *
 * Saved through the host's `/api/config`, which also re-registers or removes the
 * `bsl_edit` tool — the mode is not decoration, it changes what the agent can do.
 * The font size is previewed live while the slider moves (`onFontSizeChange`), so
 * the user sees the result on the code behind the panel before committing it.
 *
 * @param {object} props - panel props.
 * @param {{ roots?: string[], enforcement?: string, palette?: string, codeFontSize?: number } | null} props.config - the saved configuration.
 * @param {(patch: object) => void} props.onSave - persist the whole form.
 * @param {() => void} props.onClose - close without saving (the caller reverts the preview).
 * @param {(size: number) => void} [props.onFontSizeChange] - live font-size preview.
 * @param {boolean} [props.busy] - a save is in flight.
 * @param {string | null} [props.error] - why the last save failed.
 */
export function SettingsPane({ config, onSave, onClose, onFontSizeChange = null, busy, error }) {
  const [enforcement, setEnforcement] = useState(config?.enforcement ?? 'strict')
  const [roots, setRoots] = useState((config?.roots ?? []).join('\n'))
  const [palette, setPalette] = useState(config?.palette ?? 'dsh')
  const [codeFontSize, setCodeFontSize] = useState(config?.codeFontSize ?? CODE_FONT_SIZE.defaultValue)
  /** Raw text of the number field: typing "1" on the way to "14" must not jump to 10. */
  const [sizeText, setSizeText] = useState(String(config?.codeFontSize ?? CODE_FONT_SIZE.defaultValue))

  /** A size within the allowed range, or null when the value is unusable. */
  const parseSize = (raw) => {
    const size = Number(raw)
    if (!Number.isFinite(size) || size < CODE_FONT_SIZE.min || size > CODE_FONT_SIZE.max) return null
    return size
  }

  /** Put one size into both fields and preview it on the code. */
  const applySize = (next) => {
    setCodeFontSize(next)
    setSizeText(String(next))
    onFontSizeChange?.(next)
  }

  /** Slider: always inside the range because of `min`/`max`/`step`. */
  const onSlider = (raw) => {
    const size = parseSize(raw)
    if (size !== null) applySize(normalizeCodeFontSize(size))
  }

  /** Number field: preview while the value is valid, snap on blur. */
  const onNumber = (raw) => {
    setSizeText(raw)
    const size = parseSize(raw)
    if (size === null) return
    setCodeFontSize(size)
    onFontSizeChange?.(size)
  }

  const onNumberBlur = () => {
    applySize(normalizeCodeFontSize(sizeText === '' ? CODE_FONT_SIZE.defaultValue : sizeText))
  }

  const save = () => {
    const list = roots
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '')
    // The field may still hold a half-typed or out-of-range number: persist what
    // it means, not what was last accepted while typing.
    const size = sizeText === '' ? CODE_FONT_SIZE.defaultValue : normalizeCodeFontSize(sizeText)
    onSave({ enforcement, roots: list, palette, codeFontSize: size })
  }

  return (
    <div className={'bslx-settings'}>
      <div className={'bslx-diff-head'}>
        <strong>Настройки плагина</strong>
        <button type={'button'} className={'bslx-icon'} onClick={onClose} aria-label={'Закрыть настройки'}>×</button>
      </div>
      <label className={'bslx-field'}>
        <span>Режим правок</span>
        <select className={'bslx-input'} value={enforcement} onChange={(event) => setEnforcement(event.target.value)}>
          <option value={'strict'}>строгий — правки только через bsl_edit с границами</option>
          <option value={'soft'}>мягкий — штатный edit, границы в промпте</option>
        </select>
      </label>
      <label className={'bslx-field'}>
        <span>Подсветка синтаксиса</span>
        <select className={'bslx-input'} value={palette} onChange={(event) => setPalette(event.target.value)}>
          <option value={'dsh'}>как в DSH — следует теме приложения (light/dark)</option>
          <option value={'zcode'}>ZCode (светлая)</option>
          <option value={'vscode-light'}>VS Code Light+</option>
          <option value={'vscode-dark'}>VS Code Dark+</option>
        </select>
        <span className={'bslx-hint'} style={{ padding: '0' }}>
          «Как в DSH» ничего не переопределяет; остальные пресеты задают фиксированные цвета кода
          (ZCode и VS Code Light+ рассчитаны на светлый фон, Dark+ — на тёмный).
        </span>
      </label>
      <div className={'bslx-field'}>
        <span>Размер шрифта кода, px</span>
        <div className={'bslx-field-row'}>
          <input
            type={'range'}
            className={'bslx-range'}
            min={CODE_FONT_SIZE.min}
            max={CODE_FONT_SIZE.max}
            step={CODE_FONT_SIZE.step}
            value={codeFontSize}
            aria-label={'Размер шрифта кода'}
            title={'Размер шрифта кода'}
            onChange={(event) => onSlider(event.target.value)}
          />
          <input
            type={'number'}
            className={'bslx-input bslx-input-num'}
            min={CODE_FONT_SIZE.min}
            max={CODE_FONT_SIZE.max}
            step={CODE_FONT_SIZE.step}
            value={sizeText}
            aria-label={'Размер шрифта кода, точное значение'}
            onChange={(event) => onNumber(event.target.value)}
            onBlur={onNumberBlur}
          />
        </div>
        <span className={'bslx-hint'} style={{ padding: '0' }}>
          {CODE_FONT_SIZE.min}–{CODE_FONT_SIZE.max} px; код меняется сразу, сохраняется кнопкой «Сохранить».
        </span>
      </div>
      <label className={'bslx-field'}>
        <span>Корни кодовой базы (по одному в строке; пусто — корень workspace)</span>
        <textarea
          className={'bslx-textarea'}
          rows={4}
          value={roots}
          placeholder={'/home/archer/projects/база/src'}
          onChange={(event) => setRoots(event.target.value)}
        />
      </label>
      {error === null || error === undefined ? null : <div className={'bslx-error'}>{error}</div>}
      <div className={'bslx-modal-actions'}>
        <span className={'bslx-hint'}>Применяется сразу, перезапуск не нужен</span>
        <button type={'button'} className={'bslx-btn bslx-btn-primary'} onClick={save} disabled={busy}>
          {busy ? '…' : 'Сохранить'}
        </button>
      </div>
    </div>
  )
}

/**
 * The floating "ask the agent" button that follows a live selection.
 *
 * It is positioned by the editor (viewport → wrap coordinates) and stays out of
 * the way of the mouse: `onMouseDown` is prevented so clicking it does not
 * collapse the selection it is about.
 */
export function SelectionActionButton({ x, y, title, onClick }) {
  return (
    <button
      type={'button'}
      className={'bslx-fab'}
      style={{ top: `${y}px`, left: `${x}px` }}
      title={title}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      Чат
    </button>
  )
}

/**
 * The right-click menu over a selection — the same action as the floating button,
 * plus "select the whole method" when the selection sits inside one.
 */
export function SelectionMenu({ x, y, target, containingMethod, onAsk, onSelectMethod, containerRef }) {
  return (
    <div
      className={'bslx-menu'}
      style={{ top: `${y}px`, left: `${x}px` }}
      role={'menu'}
      ref={containerRef}
    >
      <div className={'bslx-menu-head'}>
        {target.method ?? 'выделение'} · L{target.startLine}–L{target.endLine}
      </div>
      <button type={'button'} role={'menuitem'} className={'bslx-menu-item'} onClick={onAsk}>
        Чат
      </button>
      {containingMethod === null ? null : (
        <button type={'button'} role={'menuitem'} className={'bslx-menu-item'} onClick={onSelectMethod}>
          Выделить весь метод
        </button>
      )}
    </div>
  )
}
