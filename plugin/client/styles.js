/**
 * Stylesheet of the 1C explorer, installed by `apply` and removed with the
 * plugin fiber. Colours come from DSH alias tokens, so light and dark themes
 * follow the shell.
 *
 * Two surfaces share this sheet: the `conversation.view` tab (three columns)
 * and the native right-panel tab (`.bslx-root-sb`, one narrow column switching
 * between the tree and the editor).
 */
export const CSS = `
.bslx-root { display: flex; flex: 1 1 auto; min-height: 0; height: 100%; overflow: hidden; position: relative;
  font-family: var(--dsw-font-family, system-ui, sans-serif); color: var(--dsw-alias-label-primary); }

/* ---- left column: tree + search ---- */
.bslx-side { width: 320px; flex: none; display: flex; flex-direction: column; min-height: 0;
  border-right: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); }
.bslx-side-head { display: flex; align-items: center; gap: 8px; padding: 8px 10px;
  border-bottom: 1px solid var(--dsw-alias-border-l1); font-size: 12px; }
.bslx-side-head strong { font-weight: 600; letter-spacing: .04em; }
.bslx-root-path { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  color: var(--dsw-alias-label-secondary); font-size: 11px; }
.bslx-root-select { flex: 1; min-width: 0; height: 24px; font: inherit; font-size: 11px; border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-secondary); outline: none; max-width: 200px; }
.bslx-icon { appearance: none; border: none; background: transparent; color: var(--dsw-alias-label-secondary);
  cursor: pointer; font-size: 15px; line-height: 1; padding: 2px 4px; border-radius: 4px; }
.bslx-icon:hover { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }

.bslx-search { border-bottom: 1px solid var(--dsw-alias-border-l1); padding: 8px 10px; display: flex;
  flex-direction: column; gap: 6px; max-height: 34%; overflow: auto; }
.bslx-search-head { font-size: 10px; font-weight: 600; letter-spacing: .08em; text-transform: uppercase;
  color: var(--dsw-alias-label-secondary); }
.bslx-search-row { display: flex; gap: 6px; }
.bslx-input { flex: 1; min-width: 0; height: 26px; padding: 0 8px; border-radius: 6px; font: inherit; font-size: 12px;
  border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary); outline: none; }
.bslx-input:focus { border-color: var(--dsw-alias-brand-primary); }
.bslx-search-results { display: flex; flex-direction: column; gap: 2px; }
.bslx-hit { appearance: none; border: none; background: transparent; color: inherit; font: inherit; font-size: 11.5px;
  text-align: left; padding: 3px 4px; border-radius: 4px; cursor: pointer; display: grid;
  grid-template-columns: 1fr auto; gap: 0 6px; align-items: baseline; }
.bslx-hit:hover { background: var(--dsw-alias-bg-layer-2); }
.bslx-hit-path { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-secondary); }
.bslx-hit-line { color: var(--dsw-alias-brand-primary); font-variant-numeric: tabular-nums; }
.bslx-hit-text { grid-column: 1 / -1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-family: var(--dsw-font-family-mono, monospace); color: var(--dsw-alias-label-secondary); opacity: .85; }

.bslx-objects { display: flex; flex-direction: column; }
.bslx-obj-group { display: flex; flex-direction: column; }
.bslx-obj-group-head { display: flex; align-items: baseline; gap: 6px; padding: 6px 10px 2px;
  font-size: 10px; font-weight: 600; letter-spacing: .08em; text-transform: uppercase;
  color: var(--dsw-alias-label-secondary); }
.bslx-obj-group-count { font-weight: 400; opacity: .7; }
.bslx-obj-row { font-weight: 600; }
.bslx-obj-tech { margin-left: 4px; font-size: 10.5px; color: var(--dsw-alias-label-secondary); }
.bslx-obj-mod-row { font-size: 11.5px; color: var(--dsw-alias-label-secondary); }
.bslx-obj-mod-row:hover { color: var(--dsw-alias-label-primary); }

.bslx-tree { flex: 1; overflow: auto; padding: 4px 0; font-size: 12.5px; }
.bslx-node { display: flex; align-items: center; gap: 4px; padding: 2px 8px; cursor: pointer;
  white-space: nowrap; border: none; background: transparent; color: inherit; font: inherit;
  width: 100%; text-align: left; }
.bslx-node:hover { background: var(--dsw-alias-bg-layer-2); }
.bslx-node[data-active="true"] { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-brand-primary); }
.bslx-node[data-kind="dir"] { color: var(--dsw-alias-label-secondary); }
.bslx-caret { width: 12px; flex: none; opacity: .7; }
.bslx-name { overflow: hidden; text-overflow: ellipsis; }
/* ---- git change marks in the tree -------------------------------------------
   A changed file is coloured by its status, and every folder above it carries the
   most severe status of its subtree plus a dot. That trail is how a change is
   found without opening Diff: deleted files have no row of their own, so their
   folder is the only place they can be seen. */
.bslx-node[data-change="modified"] .bslx-name,
.bslx-node[data-change="renamed"] .bslx-name,
.bslx-node[data-change="copied"] .bslx-name { color: var(--dsw-alias-state-warn-primary); }
.bslx-node[data-change="added"] .bslx-name,
.bslx-node[data-change="untracked"] .bslx-name { color: var(--dsw-alias-state-success-primary); }
.bslx-node[data-change="deleted"] .bslx-name,
.bslx-node[data-change="conflicted"] .bslx-name { color: var(--dsw-alias-state-error-primary); }
.bslx-change-badge { flex: none; margin-left: auto; padding-left: 6px; font-size: 10px; font-weight: 600;
  font-variant-numeric: tabular-nums; opacity: .95; }
.bslx-change-badge[data-kind="modified"], .bslx-change-badge[data-kind="renamed"],
.bslx-change-badge[data-kind="copied"] { color: var(--dsw-alias-state-warn-primary); }
.bslx-change-badge[data-kind="added"], .bslx-change-badge[data-kind="untracked"] {
  color: var(--dsw-alias-state-success-primary); }
.bslx-change-badge[data-kind="deleted"], .bslx-change-badge[data-kind="conflicted"] {
  color: var(--dsw-alias-state-error-primary); }

/* ---- center column: toolbar + editor ---- */
.bslx-main { flex: 1; display: flex; flex-direction: column; min-width: 0; min-height: 0; }
.bslx-bar { display: flex; align-items: center; gap: 8px; padding: 6px 10px; font-size: 12px;
  color: var(--dsw-alias-label-secondary); border-bottom: 1px solid var(--dsw-alias-border-l1); }
.bslx-path { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-family: var(--dsw-font-family-mono, monospace); }
.bslx-target { padding: 2px 8px; border-radius: 999px; background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary); font-size: 11.5px; white-space: nowrap; }
.bslx-editor-wrap { flex: 1; min-height: 0; display: flex; position: relative; }
.bslx-editor { flex: 1; min-height: 0; overflow: hidden; display: flex; }
.bslx-editor > .cm-editor { flex: 1; min-height: 0; }
.bslx-editor > .bslx-hint { padding: 24px; }

/* ---- syntax palettes -------------------------------------------------------
   The default palette ("dsh") sets nothing: the editor inherits the theme's shiki
   tokens and follows light/dark with the rest of the shell. A named palette only
   overrides the code colours; chrome keeps using DSH alias tokens.

   Token groups follow the table the user works by: strings, numbers/dates,
   brackets, operators, keywords and variables. Punctuation that is neither a
   bracket nor an operator (commas, semicolons, dots) intentionally stays the text
   colour — that is what VS Code does. */
.bslx-root[data-bslx-palette="zcode"] {
  --bslx-comment: #6a737d;
  --bslx-string: #000000;
  --bslx-date: #000000;
  --bslx-number: #000000;
  --bslx-bracket: #c62828;
  --bslx-operator: #c05621;
  --bslx-keyword: #14459c;
  --bslx-variable: var(--dsw-alias-label-primary);
  --bslx-annotation: #795e26;
  --bslx-preprocessor: #14459c;
}
.bslx-root[data-bslx-palette="vscode-light"] {
  --bslx-comment: #008000;
  --bslx-string: #000000;
  --bslx-date: #000000;
  --bslx-number: #000000;
  --bslx-bracket: #c62828;
  --bslx-operator: #c05621;
  --bslx-keyword: #0000ff;
  --bslx-variable: #001080;
  --bslx-annotation: #795e26;
  --bslx-preprocessor: #af00db;
}
.bslx-root[data-bslx-palette="vscode-dark"] {
  --bslx-comment: #6a9955;
  --bslx-string: #a5d6ff;
  --bslx-date: #79c0ff;
  --bslx-number: #79c0ff;
  --bslx-bracket: #ffa657;
  --bslx-operator: #ffa657;
  --bslx-keyword: #c586c0;
  --bslx-variable: #c9d1d9;
  --bslx-annotation: #dcdcaa;
  --bslx-preprocessor: #c586c0;
}

/* floating "ask the agent" button beside a live selection */
.bslx-fab { position: absolute; z-index: 5; height: 26px; padding: 0 10px; border-radius: 999px;
  border: 1px solid transparent; background: var(--dsw-alias-brand-primary); color: #fff;
  font: inherit; font-size: 11.5px; font-weight: 600; cursor: pointer; white-space: nowrap;
  box-shadow: 0 4px 14px rgba(0, 0, 0, .28); }
.bslx-fab:hover { filter: brightness(1.08); }

/* right-click menu over a selection */
.bslx-menu { position: absolute; z-index: 6; min-width: 220px; display: flex; flex-direction: column;
  padding: 4px; border-radius: 8px; background: var(--dsw-alias-bg-overlay);
  border: 1px solid var(--dsw-alias-border-l2); box-shadow: 0 10px 28px rgba(0, 0, 0, .32); }
.bslx-menu-head { padding: 3px 8px 5px; font-size: 10.5px; color: var(--dsw-alias-label-secondary);
  border-bottom: 1px solid var(--dsw-alias-border-l1); margin-bottom: 3px; white-space: nowrap;
  overflow: hidden; text-overflow: ellipsis; max-width: 320px; }
.bslx-menu-item { appearance: none; border: none; background: transparent; color: var(--dsw-alias-label-primary);
  font: inherit; font-size: 12px; text-align: left; padding: 6px 8px; border-radius: 6px; cursor: pointer;
  white-space: nowrap; }
.bslx-menu-item:hover { background: var(--dsw-alias-bg-layer-2); }

.bslx-notice { margin: 8px 10px 0; padding: 6px 10px; border-radius: 6px; font-size: 12px;
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 14%, transparent);
  color: var(--dsw-alias-state-success-primary); }
.bslx-error { margin: 8px 10px 0; padding: 6px 10px; border-radius: 6px; font-size: 12px;
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 14%, transparent);
  color: var(--dsw-alias-state-error-primary); }
.bslx-hint { padding: 8px 10px; font-size: 12px; color: var(--dsw-alias-label-secondary); }

/* ---- right column: outline ---- */
.bslx-outline-pane { width: 260px; flex: none; border-left: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1); overflow: auto; min-height: 0; }
.bslx-outline { display: flex; flex-direction: column; padding: 4px 0 12px; }
.bslx-outline-head { display: flex; align-items: center; gap: 6px; padding: 6px 10px;
  font-size: 11px; text-transform: uppercase; letter-spacing: .06em;
  color: var(--dsw-alias-label-secondary); }
.bslx-outline-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bslx-outline-head .bslx-icon { text-transform: none; letter-spacing: 0; }
.bslx-method { appearance: none; border: none; background: transparent; color: inherit; font: inherit; font-size: 12px;
  display: flex; align-items: center; gap: 6px; padding: 3px 10px; cursor: pointer; text-align: left; width: 100%; }
.bslx-method:hover { background: var(--dsw-alias-bg-layer-2); }
.bslx-method[data-active="true"] { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-brand-primary); }
.bslx-method-kind { flex: none; width: 14px; text-align: center; opacity: .65; }
.bslx-method-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bslx-method-lines { flex: none; color: var(--dsw-alias-label-secondary); font-size: 11px;
  font-variant-numeric: tabular-nums; }
.bslx-badge { flex: none; font-size: 10px; padding: 0 5px; border-radius: 999px;
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 18%, transparent);
  color: var(--dsw-alias-brand-primary); }
.bslx-region { flex: none; max-width: 90px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-size: 10px; color: var(--dsw-alias-label-secondary); opacity: .8; }

/* ---- dialog ---- */
.bslx-modal { position: absolute; inset: 0; z-index: 20; display: grid; place-items: center;
  background: color-mix(in srgb, #000 45%, transparent); backdrop-filter: blur(1.5px); }
.bslx-modal-box { width: min(620px, calc(100% - 40px)); display: flex; flex-direction: column; gap: 10px;
  padding: 14px 16px; border-radius: 12px; background: var(--dsw-alias-bg-overlay);
  border: 1px solid var(--dsw-alias-border-l2); box-shadow: 0 12px 40px rgba(0,0,0,.35); }
.bslx-modal-head { display: flex; align-items: center; justify-content: space-between; font-size: 13px; }
.bslx-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.bslx-chip { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary); font-family: var(--dsw-font-family-mono, monospace); }
.bslx-chip[data-kind="mode"] { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 16%, transparent);
  color: var(--dsw-alias-brand-primary); font-family: inherit; }
.bslx-textarea { width: 100%; box-sizing: border-box; padding: 8px 10px; border-radius: 8px; resize: vertical;
  border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; line-height: 1.45; outline: none; }
.bslx-textarea:focus { border-color: var(--dsw-alias-brand-primary); }
.bslx-modal-actions { display: flex; align-items: center; gap: 8px; justify-content: flex-end; }
.bslx-modal-actions .bslx-hint { flex: 1; padding: 0; }

.bslx-btn { appearance: none; border: 1px solid var(--dsw-alias-border-l1); border-radius: 7px;
  background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-size: 12px;
  padding: 4px 10px; cursor: pointer; white-space: nowrap; }
.bslx-btn:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2); }
.bslx-btn:disabled { opacity: .5; cursor: default; }
.bslx-btn-primary { background: var(--dsw-alias-brand-primary); border-color: transparent; color: #fff; font-weight: 600; }
.bslx-btn-primary:hover:not(:disabled) { filter: brightness(1.08); background: var(--dsw-alias-brand-primary); }
.bslx-btn-warn { border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 55%, transparent);
  color: var(--dsw-alias-state-warn-primary); }

/* ---- change review (diff) ---- */
.bslx-diff { border-bottom: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1);
  max-height: 38%; display: flex; flex-direction: column; min-height: 0; }
.bslx-diff-head { display: flex; align-items: center; gap: 8px; padding: 6px 10px; font-size: 12px;
  border-bottom: 1px solid var(--dsw-alias-border-l1); }
.bslx-diff-head strong { flex: 1; font-weight: 600; }
.bslx-diff-stat { display: flex; flex: none; gap: 8px; font-variant-numeric: tabular-nums; font-size: 11.5px; }
.bslx-diff-minus { color: var(--dsw-alias-state-error-primary); }
.bslx-diff-plus { color: var(--dsw-alias-state-success-primary); }
.bslx-diff-body { overflow: auto; padding: 4px 0 8px; }
.bslx-hunk-head { padding: 2px 10px; font-size: 11px; color: var(--dsw-alias-label-secondary);
  font-family: var(--dsw-font-family-mono, monospace); }
.bslx-diff-line { padding: 0 10px; font-family: var(--dsw-font-family-mono, monospace); font-size: 12px;
  white-space: pre; line-height: 1.5; }
.bslx-diff-line[data-kind="removed"] { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 14%, transparent);
  color: var(--dsw-alias-state-error-primary); }
.bslx-diff-line[data-kind="added"] { background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 14%, transparent);
  color: var(--dsw-alias-state-success-primary); }


/* ---- quick-diff state of the open file --------------------------------------
   Answers "is this module changed?" without leaving the code: amber chip for a
   changed file (click opens the comparison), muted one for an unchanged file,
   red warning when HEAD could not be read and the marks are therefore missing. */
.bslx-qdiff { appearance: none; flex: none; border: 1px solid transparent; border-radius: 999px;
  background: transparent; font: inherit; font-size: 10.5px; font-weight: 600; padding: 1px 8px;
  white-space: nowrap; cursor: pointer; font-variant-numeric: tabular-nums; }
.bslx-qdiff[data-kind="changed"] { color: var(--dsw-alias-state-warn-primary);
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 14%, transparent);
  border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 40%, transparent); }
.bslx-qdiff[data-kind="changed"]:hover { filter: brightness(1.08); }
.bslx-qdiff[data-kind="clean"] { color: var(--dsw-alias-label-secondary); opacity: .8; cursor: default; }
.bslx-qdiff[data-kind="warn"] { color: var(--dsw-alias-state-error-primary);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 14%, transparent);
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 40%, transparent); }
.bslx-qdiff[data-kind="warn"]:hover { filter: brightness(1.08); }

/* ---- save state ---- */
.bslx-dirty { color: var(--dsw-alias-state-warn-primary); font-size: 11px; line-height: 1; }
.bslx-conflict { display: flex; align-items: center; gap: 8px; margin: 8px 10px 0; padding: 6px 10px;
  border-radius: 6px; font-size: 12px; background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 14%, transparent);
  color: var(--dsw-alias-state-warn-primary); }
.bslx-conflict-text { flex: 1; min-width: 0; }
.bslx-conflict .bslx-btn { color: var(--dsw-alias-label-primary); border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 45%, transparent); }

/* ---- git review: changed files column ---- */
.bslx-changes { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; min-width: 0; }
.bslx-changes-head { display: flex; align-items: center; gap: 6px; padding: 6px 10px;
  border-bottom: 1px solid var(--dsw-alias-border-l1); font-size: 12px; }
.bslx-changes-head strong { font-weight: 600; letter-spacing: .04em; }
.bslx-changes-count { font-size: 10.5px; padding: 0 6px; border-radius: 999px; background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
.bslx-changes-list { flex: 1; min-height: 0; overflow: auto; padding-bottom: 10px; }
.bslx-change-group { display: flex; flex-direction: column; padding-top: 4px; }
.bslx-change-group-head { display: flex; justify-content: space-between; gap: 8px; padding: 6px 10px 2px;
  font-size: 10px; font-weight: 600; letter-spacing: .08em; text-transform: uppercase;
  color: var(--dsw-alias-label-secondary); }
.bslx-change-group-count { font-weight: 400; opacity: .7; }
.bslx-change-row { display: flex; align-items: baseline; gap: 8px; border: none; background: transparent;
  color: inherit; font: inherit; font-size: 12px; text-align: left; padding: 3px 10px; cursor: pointer; }
.bslx-change-row:hover { background: var(--dsw-alias-bg-layer-2); }
.bslx-change-row[data-active="true"] { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-brand-primary); }
.bslx-change-flag { flex: none; width: 14px; text-align: center; font-weight: 600; font-size: 11px;
  color: var(--dsw-alias-label-secondary); }
.bslx-change-flag[data-kind="added"], .bslx-change-flag[data-kind="untracked"] { color: var(--dsw-alias-state-success-primary); }
.bslx-change-flag[data-kind="deleted"], .bslx-change-flag[data-kind="conflicted"] { color: var(--dsw-alias-state-error-primary); }
.bslx-change-flag[data-kind="modified"], .bslx-change-flag[data-kind="renamed"], .bslx-change-flag[data-kind="copied"] {
  color: var(--dsw-alias-state-warn-primary); }
.bslx-change-path { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-family: var(--dsw-font-family-mono, monospace); font-size: 11.5px; }

/* ---- git review: side-by-side comparison ---- */
.bslx-diffview { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column;
  background: var(--dsw-alias-bg-base); }
.bslx-diffview-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 6px 10px;
  font-size: 12px; border-bottom: 1px solid var(--dsw-alias-border-l1); flex: none; }
.bslx-diffview-path { flex: 1 1 120px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-family: var(--dsw-font-family-mono, monospace); font-size: 11.5px; }
.bslx-diffview-head-commit { flex: none; font-family: var(--dsw-font-family-mono, monospace);
  font-size: 10.5px; color: var(--dsw-alias-label-secondary); }
.bslx-diffview-body { flex: 1; min-height: 0; overflow: auto; padding-bottom: 24px;
  font-family: var(--dsw-font-family-mono, monospace); font-size: 12px; line-height: 1.5; }
.bslx-diffview-hunk { padding: 3px 10px; font-size: 11px; color: var(--dsw-alias-label-secondary);
  background: var(--dsw-alias-bg-layer-1); position: sticky; top: 0; z-index: 1; }
/* Both sides get exactly half of the column, so a line's tint covers the whole
   cell instead of stopping at its own text width. A too-long line is clipped
   with the full text in the tooltip — the alternative (horizontal scrolling of
   the whole grid) loses the alignment between the two sides. */
.bslx-diffview-row { display: grid; grid-template-columns: 3.2em minmax(0, 1fr) 3.2em minmax(0, 1fr);
  width: 100%; box-sizing: border-box; }
/* Narrow column: one text column, old and new line numbers side by side. */
.bslx-diffview-body[data-layout="unified"] .bslx-diffview-row {
  grid-template-columns: 3.2em 3.2em minmax(0, 1fr); }
.bslx-diffview-no { padding: 0 6px; text-align: right; color: var(--dsw-alias-label-secondary); opacity: .7;
  font-variant-numeric: tabular-nums; user-select: none; background: var(--dsw-alias-bg-base);
  border-right: 1px solid var(--dsw-alias-border-l1); }
.bslx-diffview-cell { padding: 0 8px; white-space: pre; overflow: hidden; text-overflow: ellipsis;
  color: var(--dsw-alias-label-primary); }
/* Removed and changed text keeps its normal colour: the pastel background marks
   the line, the code stays as readable as in the editor. */
.bslx-diffview-row[data-kind="chg"] .bslx-diffview-cell[data-side="old"],
.bslx-diffview-row[data-kind="del"] .bslx-diffview-cell[data-side="old"] {
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 13%, transparent); }
.bslx-diffview-row[data-kind="chg"] .bslx-diffview-cell[data-side="new"] {
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 14%, transparent); }
.bslx-diffview-row[data-kind="add"] .bslx-diffview-cell[data-side="new"] {
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 13%, transparent); }
.bslx-diffview-row[data-kind="chg"] .bslx-diffview-no,
.bslx-diffview-row[data-kind="del"] .bslx-diffview-no:first-child,
.bslx-diffview-row[data-kind="add"] .bslx-diffview-no:last-of-type { opacity: .95; }

/* The comparison replaces the editor in the same column; the editor stays
   mounted, so closing the comparison returns to the same cursor and undo stack. */
.bslx-editor-wrap[data-bslx-hidden="true"] { display: none; }

/* ---- settings popover ---- */
.bslx-settings { display: flex; flex-direction: column; gap: 10px; padding: 0 10px 10px;
  border-bottom: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); }
.bslx-field { display: flex; flex-direction: column; gap: 4px; font-size: 11.5px;
  color: var(--dsw-alias-label-secondary); }
.bslx-field .bslx-input { height: 28px; }
/* Font size: a slider for the feel plus a number for the exact value, so the
   setting can be dragged and typed. */
.bslx-field-row { display: flex; align-items: center; gap: 8px; }
.bslx-range { flex: 1; min-width: 0; height: 20px; accent-color: var(--dsw-alias-brand-primary); }
.bslx-input-num { flex: none; width: 62px; text-align: right; font-variant-numeric: tabular-nums; }

/* ---- right panel (native right Sidebar) ------------------------------------
   The same explorer docked in a narrow column: the tree first, then the editor
   with the method outline beside it. Both panes stay mounted, so switching does
   not lose the CodeMirror view or the tree scroll. */
.bslx-root-sb { flex-direction: column; }
.bslx-sb-bar { display: flex; align-items: center; gap: 6px; padding: 6px 8px; min-height: 34px;
  border-bottom: 1px solid var(--dsw-alias-border-l1); font-size: 12px; flex: none; }
.bslx-sb-title { flex: 1; min-width: 0; display: flex; align-items: center; gap: 6px;
  overflow: hidden; white-space: nowrap; font-weight: 600; }
.bslx-sb-title strong { flex: none; font-weight: 600; letter-spacing: .04em; }
.bslx-sb-sub { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-weight: 400; color: var(--dsw-alias-label-secondary); font-size: 11px;
  font-family: var(--dsw-font-family-mono, monospace); }
.bslx-sb-body { flex: 1; min-height: 0; display: flex; }
.bslx-sb-tree { width: auto; flex: 1 1 auto; min-width: 0; border-right: none; }
.bslx-sb-code { flex: 1 1 auto; min-width: 0; }
.bslx-root-sb[data-bslx-pane="tree"] .bslx-sb-code { display: none; }
.bslx-root-sb[data-bslx-pane="code"] .bslx-sb-tree { display: none; }
/* The outline sits beside the code, as in the tab: the narrow column gives it a
   share of the width instead of hiding the code, and the user drags the divider
   to where it suits (double-click resets it). Long method names ellipsize; the
   row keeps the same content as the tab. */
.bslx-sb-split { flex: none; width: 6px; cursor: col-resize; background: transparent;
  border-left: 1px solid var(--dsw-alias-border-l1); margin-left: -1px; }
.bslx-sb-split:hover, .bslx-sb-split:active {
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 22%, transparent); }
.bslx-sb-outline { flex: 0 0 auto; min-width: 92px; max-width: 72%; min-height: 0; overflow: auto;
  background: var(--dsw-alias-bg-layer-1); container-type: inline-size; }
.bslx-sb-outline .bslx-method { gap: 4px; padding-left: 6px; padding-right: 6px; }
.bslx-sb-outline .bslx-region { display: none; }
/* Too narrow for the export badge: the name matters more, the badge stays in the
   tab and in the row title. */
@container (max-width: 170px) {
  .bslx-sb-outline .bslx-badge { display: none; }
}
.bslx-icon[data-active="true"] { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-brand-primary); }
.bslx-icon-text { font-size: 11.5px; font-weight: 600; letter-spacing: .02em; }
`
