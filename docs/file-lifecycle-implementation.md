# File lifecycle implementation (P0 usability track)

> **实现已冻结（2026-12-05）**：本文档描述的是 `prototype/` 中的 Electron 实现，该原型已冻结为行为参考。新应用的技术栈见 [ADR 0001](adr/0001-desktop-stack-and-product-direction.md)。

Date: 2025-12-02
Status: implemented in prototype shell; not yet reverse-engineered against Typora R07

## Implemented behavior

- `New` creates an empty untitled Markdown document after the same dirty-document confirmation.
- `Save As` always opens a save-location picker in File System Access browsers, or downloads a copy as fallback.

- Opening another document while the current document is dirty asks whether to discard unsaved changes.
- Browser/tab close uses `beforeunload` to warn while the document is dirty.
- Files opened through the File System Access API are polled for external modification.
- When an external modification is detected, the prototype shows a non-destructive warning with two explicit choices:
  - `Reload`: discard in-memory edits after confirmation and reload disk content;
  - `Keep editing`: acknowledge the external version and continue editing in memory.
- Saving while an unacknowledged external version exists asks whether to overwrite that version.
- A successful save refreshes the stored file modification timestamp and clears the external modification state.

## Intentional deviations from a strict Typora clone

These are product/architecture decisions, not claims about Typora behavior:

- External modification is explicit and non-destructive. The editor does not silently reload or overwrite the file.
- The user chooses whether to reload or keep editing before save.
- `Keep editing` does not merge versions; it only acknowledges divergence. A future version may add merge/diff UI.

## Verification

- `npm run lint`: pass
- `npm test`: pass
- `npm run smoke`: pass
- Manual browser probe: `New` creates `untitled.md`, keeps one hybrid editor surface, and reports `new empty document`.
- Existing structured editing, source projection, and token-spike regressions continue to pass.

## Limitations

- File System Access handles are browser/session scoped; the fallback file input cannot support write-back or modification polling.
- No automatic merge exists for simultaneous local/external edits.
- R07 Typora lifecycle behavior has not yet been reverse-engineered, so this is not a compatibility claim.
- Polling interval is a prototype simplification rather than a filesystem event subscription.
