# Desktop shell migration — first milestone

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
