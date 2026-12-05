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
npm run build      # tsc + vite build
npm run tauri dev  # dev app (requires Xcode Command Line Tools)
npm run tauri build -- --debug   # debug .app bundle
npm run gen-fixtures             # regenerate fixtures-perf/{1mb,10mb}.md
```

Rust side:

```sh
cd src-tauri && cargo check && cargo clippy
```

Lockfiles (`package-lock.json`, `src-tauri/Cargo.lock`) are committed; every
dependency is pinned to an exact version published at least 7 days before use.

## Editor model

The CodeMirror document **is** the Markdown source — there is no second
rendered text model. Hybrid mode is a CM6 extension in a `Compartment` that
hides inline delimiters with `Decoration.replace({})` and styles content with
`Decoration.mark`. Source mode reconfigures the same compartment to empty, so
selection and undo history survive toggling (`Mod-/`).

Reveal rule: a construct is expanded iff any selection range intersects it,
**boundaries inclusive** — so the caret can step into delimiters with arrow
keys (no `atomicRanges`). Heading marks are revealed when any selection range
touches the heading's line.

**IME guard:** while `view.composing` is true, decorations are mapped through
changes rather than rebuilt; they rebuild once composition ends. Rebuilding
mid-composition breaks CJK input. Note: real CJK IME typing cannot be
automated reliably — verify manually.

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
- Dev-only: open a file at startup with `WORKBENCH_OPEN=/path/to/file.md` or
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
  `keybindings.openFile`, `keybindings.reload`, `editor.toggleSourceMode`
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

## Generated fixtures

`fixtures-perf/*.md` are generated (`npm run gen-fixtures`) and gitignored.
Verification artifacts in `.verify/` are also gitignored.
