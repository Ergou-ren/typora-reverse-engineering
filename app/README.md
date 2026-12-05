# Workbench (app/)

v0.1 skeleton of a clean-room, Typora-like Markdown editor.

**Stack:** Tauri 2 + Rust backend, React 19 + TypeScript + Vite frontend,
CodeMirror 6 editor. macOS first. No Typora code, assets, themes, or icons.

## Layout

- `src-tauri/` — Rust backend. Custom commands: `read_text_file`,
  `write_text_file` (atomic: unique temp file in the same directory,
  permissions carried over, fsync, then rename — symlinks resolved first),
  `startup_elapsed_ms` (elapsed since an `Instant` captured at the top of
  `main`), `open_markdown_dialog` / `save_markdown_dialog` (native dialogs,
  run in Rust), plus the dev-only `dev_config`. All file access goes through
  a grant set: paths the user picks in a dialog (or the dev override) are
  canonicalized and granted; reads/writes of anything else are rejected.
- `src/platform/` — `Platform` interface with a Tauri implementation and an
  in-memory browser fallback chosen at runtime, so plain `vite dev` and unit
  tests work. Business code imports only from `src/platform`, never
  `@tauri-apps/*`.
- `src/modules/markdown/` — the editor module. `hybrid.ts` is the pure
  decoration computation (Node-testable); `hybridView.ts` is the ViewPlugin
  wrapper that only processes `view.visibleRanges`; `editor.ts` wires the CM6
  state, the hybrid/source `Compartment`, and the `Mod-/` toggle.
- `src/perf/` — performance helpers.

## Commands

```sh
npm install
npm run dev        # vite dev server (browser fallback platform, sample doc)
npm test           # vitest: hybrid decoration unit tests
npm run lint       # oxlint
npm run format     # prettier --write (check: npm run format:check)
npm run build      # tsc + vite build
npm run tauri dev  # dev app (requires Xcode Command Line Tools)
npm run tauri build -- --debug   # debug .app bundle
npm run gen-fixtures             # regenerate fixtures-perf/{1mb,10mb}.md
```

Rust side:

```sh
cd src-tauri && cargo check && cargo fmt --check && cargo clippy
```

Lockfiles (`package-lock.json`, `src-tauri/Cargo.lock`) are committed; every
dependency is pinned to an exact version published at least 7 days before use.
DOMPurify (used to sanitize document-derived HTML before it enters the
app's privileged webview DOM) is dual-licensed "MPL-2.0 OR Apache-2.0"; this
project uses it under the Apache-2.0 option.

## Editor model

The CodeMirror document **is** the Markdown source — there is no second
rendered text model. Hybrid mode is a CM6 extension in a `Compartment` that
hides inline delimiters with `Decoration.replace({})` and styles content with
`Decoration.mark`. Source mode reconfigures the same compartment to empty, so
selection and undo history survive toggling (`Mod-/`).

Reveal rule: a construct is expanded iff any *eligible* selection range
intersects it, **boundaries inclusive** — so the caret can step into
delimiters with arrow keys (no `atomicRanges`). Heading and block markers are
revealed when an eligible range touches their line. **Eligibility:** a range
is eligible iff it is empty, or it sits on a single line without covering
that whole line. Select-all, full-line and multi-line selections are
ineligible and reveal nothing — the document stays rendered (R05RT-18/19).

**IME guard:** while `view.composing` is true, decorations are mapped through
changes rather than rebuilt; they rebuild once composition ends. Rebuilding
mid-composition breaks CJK input. Note: real CJK IME typing cannot be
automated reliably — verify manually.

## Input behavior

**Enter in hybrid mode** (`hybridEnter`, bound at highest precedence ahead of
`markdownKeymap`):

- In a paragraph or heading (ATX/setext), Enter starts a new paragraph —
  it inserts a blank line, splitting mid-text if needed (`ab|c` → `ab` +
  blank line + `c`), like Typora.
- In lists, quotes, code blocks, tables and HTML blocks Enter is *not*
  intercepted: CodeMirror's `insertNewlineContinueMarkup` runs instead —
  bullets/tasks/quotes continue (`- a|` → `- a\n- |`, ordered numbers
  increment), and Enter on an empty list marker exits the list.
- Fence auto-close: typing a fence line like ` ```py ` and pressing Enter at
  line end inserts a blank line plus the closing fence, caret on the middle
  line. Known limitation: a bare fence typed *above* an existing fenced block
  pairs with that block's closer in the parse, so no auto-close fires.
- Shift-Enter stays a plain newline (standard keymap).

**Auto-pair:** only `(`, `[`, `{` pair in both modes (quotes, `*` and `` ` ``
do not); typing the closing character skips over an auto-inserted one, and
Backspace inside an empty pair deletes both. Delimiter deletion otherwise
removes one character at a time, matching the R05 evidence (locked in as
`deletion.test.ts` cases).

## Performance instrumentation

- On first editor mount + focus, `[perf] startup-to-editable <ms>` is logged
  and shown in the status bar (process start → editable, measured in the Rust
  backend from the top of `main`).
- On file open: invoke start → content dispatched → next `requestAnimationFrame`
  paint; logged as `[perf] open <bytes> <ms>` and shown in the status bar.
- React does not re-render per keystroke: editor state lives in CM6, and
  status updates (word count, dirty flag) are throttled to ~150ms through a
  small external store.
- The hybrid ViewPlugin only computes decorations for `view.visibleRanges`.
- Dev-only: open a file at startup with `WORKBENCH_OPEN=/path/to/file.md`
  (works in `tauri dev` too — e.g. `WORKBENCH_OPEN="$PWD/fixtures/blocks.md" npm run tauri dev`
  opens the block-element fixture) or
  `--open /path/to/file.md`; `WORKBENCH_BENCH=1` runs a 200-keystroke typing
  benchmark after open (`[perf] typing p50/p95/max`); `WORKBENCH_MODE=source`
  starts in source mode; `WORKBENCH_DEBUG_CMDS=1` shows the `[cmd]` invocation
  log in the status bar (it always goes to `console.debug` regardless).
- Keystroke path: no per-keystroke `toString()` anywhere. Dirty tracking
  compares CM6 `Text` by identity/equality in a trailing 300 ms debounce;
  word count is a chunk-wise scan over `doc.iter()` in the same debounce
  (CJK chars count as one word each). `setStatus` is a no-op when nothing
  changed, so React never re-renders per keystroke.
- CSP: `default-src 'self'; script-src 'self'; style-src 'self'
  'unsafe-inline'; img-src 'self' asset: data:; connect-src ipc:
  http://ipc.localhost` (`'unsafe-inline'` only for styles because CM6
  injects style attributes at runtime).

## Commands, keybindings, and menu

All keyboard behavior goes through the command system in `src/commands/`
(see `../docs/adr/0002-commands-and-keybindings.md`):

- Commands are registered in a central registry with a scope (`global` or
  `module:markdown`). The dispatcher in `commands/dispatcher.ts` is the only
  window-level `keydown` listener in the app; inside the editor, a generated
  CM keymap (rebuilt whenever the binding table changes, in a `Compartment`
  at `Prec.highest`) dispatches the same commands.
- Precedence: user keybindings file > module defaults > core defaults.
  Invalid entries are skipped with a warning shown in the status bar
  (`Keybindings: N warnings`, hover for the list) — startup never blocks.
- Command ids: `file.open` (⌘O), `file.save` (⌘S), `file.saveAs` (⇧⌘S),
  `keybindings.openFile`, `keybindings.reload`, `window.close` (⌘W),
  `app.quit`, `editor.toggleSourceMode`
  (⌘/), `editor.undo` (⌘Z), `editor.redo` (⇧⌘Z), `editor.indentMore` (⌘]),
  `editor.indentLess` (⌘[), `editor.moveLineUp/Down` (⌥↑/⌥↓),
  `editor.copyLineUp/Down` (⇧⌥↑/⇧⌥↓), `editor.deleteLine` (⇧⌘K),
  `editor.insertBlankLine` (⌘⏎), `editor.simplifySelection` (⎋).
- Reserved on macOS (never bindable): ⌘Q, ⌘H, ⌘M, ⌘Tab, ⌘`.

### User keybindings file

`~/Library/Application Support/dev.workbench.app/keybindings.json` — JSONC
(comments and trailing commas allowed):

```jsonc
{
  "version": 1,
  "bindings": [
    // rebind save:
    { "key": "Mod-Shift-y", "command": "file.save" },
    // remove the default Cmd+S:
    { "key": "Mod-s", "command": "file.save", "unbind": true },
  ]
}
```

Keys are CM-style: modifiers `Shift-Meta-Ctrl-Alt` in any order plus `Mod`
(⌘ on macOS, Ctrl elsewhere), lowercase letters, named keys (`ArrowUp`,
`Enter`, `Escape`, `Space`, `Tab`, `F1`–`F12`, …). `scope` defaults to the
command's own scope. `keybindings.openFile` (View menu) creates the file with
a commented template and opens it; saving that file in the editor reloads
keybindings automatically. `keybindings.reload` reloads explicitly.

### Native menu

The frontend builds a menu spec from the registry + binding table and Rust
installs it with Tauri's menu APIs (`set_menu` command): Workbench app menu,
File, Edit, View, Window. Menu clicks emit `menu-command` to the frontend.
**Exactly-once:** keys that are menu accelerators are skipped by the webview
layers (editor keymap and dispatcher) — the native menu is the sole key path
for them. Dev logging: every invocation logs `[cmd] <id> via
<menu|editor|dispatcher> ×N` and shows it in the status bar.

### Testing notes: synthetic keystrokes and IME

This machine's active input source may be a Chinese IME, and macOS sends
synthetic keystrokes (System Events / osascript) *through the active input
method* — typed characters arrive in the webview as uncommitted composition
(marked) text, which also swallows following Cmd-key shortcuts. For reliable
keyboard automation, switch the input source to ABC/U.S. before sending keys,
or set text via `pbcopy` + ⌘V instead of typing. Real typing and Chinese IME
input have been verified manually by the owner.

Memory measurement is out of scope for v0.1: the WebKit web content process
runs out-of-process on macOS, so meaningful numbers need a separate probe
(e.g. `footprint` on the right process). Revisit in a later round.


## Unsaved-content recovery (ADR 0003)

Edits that haven't been saved are snapshotted to
`~/Library/Application Support/dev.workbench.app/recovery/` so a crash,
force-quit, Dock quit, logout or power loss can't destroy them:

- Each document session writes `<id>.md` (full text) + `<id>.json` (meta:
  original path, snapshot time, fingerprint of the disk version the edits
  are based on) + holds `<id>.lock` for the session's lifetime. Everything
  is `0600` inside a `0700` directory; writes are atomic (`.md` before
  `.json`, so meta existing implies a complete body).
- Snapshots are written off the keystroke path: after 2s of idle, at most
  every 10s during continuous typing, and immediately when the window loses
  focus. Unchanged content (compared as `Text` objects, never stringified)
  is skipped. Large snapshots travel to Rust as a raw IPC body rather than
  JSON (10MB JSON invoke cost ~110ms vs ~7ms encode + few ms send).
- Snapshots are deleted on save, on undo-back-to-saved, on "Don't Save",
  and on clean close/quit.
- At startup, orphans (lock free ⇒ owning process is gone) are asked about
  newest-first: **Recover** loads the snapshot dirty without touching the
  original file (the path is re-granted so ⌘S can write it; the snapshot is
  first re-written under the new session, then the orphan is retired);
  **Discard** deletes it; **Later** asks again next launch. If the file
  changed on disk since the snapshot, the dialog warns that saving would
  overwrite those changes.

## Document lifecycle

- The native window title is the file name (or `Untitled`); the same name is
  shown centered in the drag strip, followed by a muted `— Edited` while
  dirty. On macOS the close button shows the edited dot via
  `NSWindow.setDocumentEdited:`.
- Closing the window (⌘W / red button) or quitting (⌘Q) with unsaved changes
  is intercepted: a native dialog offers Save / Don't Save / Cancel. Save
  runs the normal save flow (save-as for untitled); a failed or cancelled
  save aborts the close. Don't Save closes without writing. Clean documents
  close immediately. Re-entrant close requests while the dialog is open are
  ignored.

## Hybrid block rendering

Block constructs render structurally in hybrid mode; any selection touching
a block marker's line reveals its raw source (same rule as headings):

- Fenced/indented code: monospace lines on `--code-bg` with rounded first/
  last lines. Untouched fence lines collapse into thin chrome — the opening
  fence becomes a header bar with the language name right-aligned, the
  closing fence a thin rule; touching the line with the caret reveals the
  raw fence source. No inline processing inside code.
- Quotes: left border, depth tint up to 3 levels; `>` markers hidden when
  the line isn't touched.
- Math: inline `$…$` renders as KaTeX in place (raw source when touched);
  `$$` blocks render through the block-widget layer (ADR 0008) — untouched
  blocks are replaced by the rendered formula, touching one reveals the raw
  source with a live preview underneath. KaTeX lazy-loads on first use
  (separate chunk); until then raw TeX shows styled as code.
- YAML front matter renders as a quiet monospace box; the `---`/`...`
  delimiter lines collapse into thin rules unless the caret line touches
  them.
- Tables: GFM tables are replaced by an editable grid on the block layer
  (ADR 0008 §2.4). Cells are contenteditable and writes go back as minimal
  cell edits — only the edited cell's source range changes, the rest of the
  table stays byte-identical (no reformatting on edit). Tab/Shift-Tab move
  across cells (Tab in the last cell appends a row), Enter/arrows move or
  exit, Escape exits below. An empty caret never reveals a table; a
  non-empty selection inside (e.g. a find match) shows raw source.
  Phase 2: unfocused cells show rendered inline content (bold/emphasis,
  code spans, links, math when KaTeX is loaded — sanitized before entering
  the DOM; links don't navigate, clicking focuses the cell) and focus
  switches back to the raw Markdown text. Structural commands live under
  the Table menu: insert/delete/move rows and columns, per-column
  alignment, Format Table (display-width-aware re-padding: CJK counts 2,
  combining marks 0), and Insert Table. Mod-Enter in a cell inserts a row
  below, Alt-Up/Down move the row (delegating the line commands);
  Ctrl-Mod-ArrowLeft/Right move columns.
- Mermaid: a fence with info string exactly `mermaid` becomes a diagram
  block on the same block-widget layer — untouched fences are replaced by
  the rendered SVG (theme derived from the palette tokens), touching one
  reveals the raw fence source with a debounced (~300ms) live preview
  underneath that keeps showing the previous successful render until the
  new one is ready. Parse errors show the message in `--code-invalid` and
  never throw. Mermaid lazy-loads on first diagram (separate chunk); the
  library is async by nature, so widgets swap SVG into their DOM and call
  `requestMeasure()` when ready.
- Lists: bullet markers become `•` widgets, ordered markers stay as muted
  text. Task markers become real checkboxes when the line isn't touched —
  clicking one toggles `[ ]`/`[x]` in the source (undoable, caret doesn't
  move).
- Horizontal rules: the dashes collapse into a drawn rule when untouched.
  Setext headings are styled like ATX headings (never confused with HRs).

### Images

`![alt](dest)` renders as an inline/block image when the caret is outside
the construct (inclusive boundaries reveal the raw source). Resolution
(`src/modules/markdown/images.ts`, pure + tested):

- `<angle bracketed>` destinations are unwrapped; percent-encoding decoded.
- `https://` loads remotely. **`http://` is never loaded** (unresolved
  placeholder), and other URL schemes are rejected.
- `file://` and absolute POSIX paths resolve locally; relative paths resolve
  against the document's directory — untitled documents can't resolve them
  (placeholder).
- Local files are served by the custom `wbimg:` URI scheme implemented in
  Rust: only absolute paths whose **canonicalized** target has an image
  extension (png/jpg/jpeg/gif/webp/avif/bmp/svg/ico, case-insensitive) are
  served, with correct `Content-Type` and `X-Content-Type-Options: nosniff`.
  The canonicalization check defeats symlink tricks (a `evil.png` symlink to
  a `.txt` is rejected). Any path on disk is allowed — the extension
  allowlist + `<img>`-only usage is the security boundary.
- Known gaps vs R10I-06: raw unbracketed spaces in destinations are not
  images per CommonMark (the parser doesn't produce an `Image` node);
  reference-style images and HTML `<img>` tags are out of scope for v0.1.

## Generated fixtures

`fixtures-perf/*.md` are generated (`npm run gen-fixtures`) and gitignored.
Verification artifacts in `.verify/` are also gitignored.

## Find and replace

⌘F opens the find panel, ⌥⌘F opens it with the replace row; ⌘G / ⇧⌘G jump to the
next/previous match (also in the Edit menu). The panel supports case-sensitive,
regular-expression and whole-word toggles, live match counts (debounced, capped
at 1000+), Replace and Replace All. Enter jumps to the next match, Shift-Enter to
the previous, Escape closes the panel and returns focus to the editor. Opening
with a single-line selection prefills the query with the selected text.

Search matches the Markdown source text — including hidden delimiters — so a
match landing inside a hidden construct reveals it via the normal selection rule.

## Syntax highlighting

Fenced code blocks with a known info string (` ```python `, ` ```js `…) are
highlighted in both modes. Language grammars are lazy-loaded chunks
(`@codemirror/language-data`), so the main bundle stays small; fences without a
language or with an unknown one render as plain text.

## Image paste and drop

Pasting image data or dropping image files copies the image into an `assets/`
folder next to the document and inserts a relative Markdown reference. Rules:

- Clipboard content with both text and an image snapshot (Word/Excel copies)
  pastes as **text** — images only when there is no text.
- Files are copied, never moved — the original stays where it was.
- Name collisions: identical bytes reuse the existing file; different bytes
  get a numeric suffix (`name-2.png`, `name-3.png`…). Pasted images are named
  `image-<timestamp>.png`.
- Untitled documents must be saved first — a Save As dialog appears before
  anything is inserted; cancelling inserts nothing.
- Multiple images insert as separate paragraphs in one transaction, so one
  undo removes all snippets. Undo does **not** delete the copied files — they
  stay in `assets/` (they cost nothing and re-doing the paste reuses them).
- Non-image file drops are rejected with a status message; text drags are
  untouched.
