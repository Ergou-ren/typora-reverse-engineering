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

## Current limitations

- Native file open/save and assets-directory persistence still use the browser-oriented code paths; dedicated Electron IPC filesystem adapters are the next milestone.
- No signed/notarized `.app` or `.dmg` packaging yet.
- No native menu, document icons, recent files, drag-to-window open, or macOS window lifecycle polish yet.
- Electron is a pragmatic shell, not a claim that Typora itself is Electron-based; the reverse-engineering evidence already indicates Typora uses a different native/WebKit hybrid architecture.

## Next step

Implement Electron main-process file APIs and expose them through the preload bridge: read/write Markdown files, choose document files, choose assets directories, copy image bytes, and resolve document-relative resources without browser picker restrictions.
