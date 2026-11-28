/**
 * Small panels used by the explorer surfaces: the method outline, the "what
 * changed" diff and the settings popover. Kept separate from `ExplorerTab` so the
 * tab body stays about the file flow.
 *
 * @module dsh-1c-explorer/client/panels
 */

import { useState } from 'react'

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
 * Settings popover: codebase roots and the enforcement mode.
 *
 * Saved through the host's `/api/config`, which also re-registers or removes the
 * `bsl_edit` tool — the mode is not decoration, it changes what the agent can do.
 */
export function SettingsPane({ config, onSave, onClose, busy, error }) {
  const [enforcement, setEnforcement] = useState(config?.enforcement ?? 'strict')
  const [roots, setRoots] = useState((config?.roots ?? []).join('\n'))
  const [palette, setPalette] = useState(config?.palette ?? 'dsh')

  const save = () => {
    const list = roots
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '')
    onSave({ enforcement, roots: list, palette })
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
          <option value={'contrast'}>контрастная (тёмная)</option>
          <option value={'vscode-dark'}>VS Code Dark+</option>
          <option value={'light'}>светлая</option>
        </select>
        <span className={'bslx-hint'} style={{ padding: '0' }}>
          «Как в DSH» ничего не переопределяет; остальные пресеты задают фиксированные цвета кода
          (контрастная и VS Code рассчитаны на тёмный фон).
        </span>
      </label>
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
