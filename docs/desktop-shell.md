# Desktop shell migration — first milestone

> **实现已冻结（2026-12-05）**：本文档描述的是 `prototype/` 中的 Electron 实现，该原型已冻结为行为参考。新应用的技术栈见 [ADR 0001](adr/0001-desktop-stack-and-product-direction.md)。

Date: 2026-12-02
Status: Electron shell running on macOS

## Decision

The prototype is migrating from a browser-only validation app toward a macOS desktop application. The first shell uses Electron because the existing editor is already a Chromium/React/TypeScript app, so Electron provides the fastest low-risk migration path while preserving the token-authoritative editor work.

This does not freeze the final packaging technology. Tauri or a more native shell can still be evaluated later if binary size, memory use, or platform integration become more important than migration speed.

## Implemented

- `electron/main.cjs` creates a macOS desktop window and loads the production Vite build.
- `electron/preload.cjs` exposes a minimal `desktopShell` bridge with platform/shell identity.
- Vite now uses relative asset paths so the production build works from `file://`.
- `npm run app` builds the renderer and starts the desktop shell.
- The Electron process and renderer were successfully launched on macOS.

## Native filesystem IPC — second milestone

Implemented in `electron/main.cjs` and exposed through `electron/preload.cjs`:

- native Markdown open dialog and UTF-8 file read;
- native save-as dialog and UTF-8 write;
- direct write back to the currently opened Markdown path;
- native assets-directory chooser;
- binary image read/write for runtime preview resolution and paste/drop persistence.

The renderer now detects `window.desktopShell`; in Electron it uses these IPC adapters instead of Chromium File System Access. Browser fallback behavior remains available for development and automated smoke tests.

Security note: the IPC adapter keeps `nodeIntegration` disabled and `contextIsolation` enabled. Filesystem access is now constrained in the main process: Markdown files must come from an explicit open/save dialog grant, and binary assets must stay inside explicitly selected assets directories. This is still a prototype permission model and does not yet handle symlink races, revocation, or per-module capabilities.

## Current limitations

- `.app` packaging now works locally through `npm run dist:mac`; output is unsigned and not yet notarized/distributed as `.dmg`.
- No native menu, document icons, recent files, drag-to-window open, or macOS window lifecycle polish yet.
- Electron is a pragmatic shell, not a claim that Typora itself is Electron-based; the reverse-engineering evidence already indicates Typora uses a different native/WebKit hybrid architecture.

## Next step

Implement desktop-native open-at-launch/drop-file workflows, then add app icon/signing/notarization and `.dmg` distribution. Continue hardening filesystem permissions with symlink/race resistance and per-module grants.

## Desktop integration and packaging baseline — third milestone

Implemented desktop-native integration:

- macOS `open-file` events and command-line Markdown paths are granted, read in the main process, queued, and delivered into the Markdown workspace module.
- A single-instance lock forwards subsequently opened Markdown paths to the existing window.
- Dropping a `.md`, `.markdown`, or `.txt` file onto the window opens it through the workspace file service; in Electron the dropped file path is resolved with `webUtils.getPathForFile` so saving can write back to the original file.
- Renderer workflows still consume only `WorkspaceFileService`; the module does not directly handle Electron IPC events.

Filesystem hardening improvements:

- granted files/directories are canonicalized through `realpath` where possible, reducing lexical `..` and symlink escape ambiguity;
- Markdown and binary writes now use same-directory temporary files plus rename, avoiding partial writes and reducing overwrite-time symlink race exposure;
- file modification timestamps are normalized to integer milliseconds to match renderer `File.lastModified` semantics.

Packaging baseline:

- the app now has an original generated icon at `prototype/build/icon.png` (reproducible through `scripts/generate-icon.py`, not copied from Typora);
- Markdown document associations are declared in the macOS bundle;
- `electron-builder` output was regenerated and the unsigned `.app` launches successfully;
- CDP verification confirmed that launching the packaged app with `/tmp/typora-clone-launch-test.md` opens that document without a false external-change prompt.

Signing/distribution path: `mac.identity` is currently `null` for local unsigned development. Distribution requires replacing that with a Developer ID certificate, enabling notarization credentials, and only then producing `.dmg` artifacts. Hardened runtime is already enabled in configuration.

Remaining limitations: renderer-initiated dropped-path opening still trusts the renderer process and is not yet a per-module capability grant; atomic rename reduces but does not formally eliminate all filesystem races; native menus, recent files, and full drag/drop QA remain future work.

## Native menu milestone

The desktop shell now installs a macOS application menu with standard App/Edit/View/Window roles plus File commands for New, Open, Save, and Save As. Menu commands are sent through the preload bridge to the workbench shell, which activates Markdown when needed and executes the already registered `markdown.*` workspace commands. This keeps menu behavior aligned with the command-service architecture instead of duplicating file logic in Electron.

Validation: lint, unit tests, browser smoke, production build, and unsigned `npm run dist:mac` packaging all pass. Native menu behavior is implemented but not yet covered by automated end-to-end menu interaction tests.
