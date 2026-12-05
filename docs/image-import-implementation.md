# Image import and runtime path resolution — first implementation

> **实现已冻结（2026-12-05）**：本文档描述的是 `prototype/` 中的 Electron 实现，该原型已冻结为行为参考。新应用的技术栈见 [ADR 0001](adr/0001-desktop-stack-and-product-direction.md)。

Date: 2026-12-02
Status: first browser-prototype milestone

## Implemented behavior

The token-authoritative hybrid editor now handles image insertion in two browser input paths:

1. **Image data paste**: pasting clipboard image data inserts Markdown image syntax instead of ignoring the image or pasting only text.
2. **Image file drop**: dropping an image file into the editor inserts Markdown image syntax at the drop position.

Both paths currently use a project-relative destination form:

```markdown
![dropped-test](assets/dropped-test.png)
```

This intentionally follows the clone's preferred project-relative policy rather than Typora's observed default absolute-path output.

The editor keeps the canonical Markdown destination unchanged while resolving imported resources through a runtime object URL registry. Thus the document source remains clean Markdown, while the visual frame can render the dropped/pasted image during the current browser session.

Repeated imports avoid collisions by adding numeric suffixes such as `assets/image-2.png`.

## Validation

Browser smoke coverage now verifies that dropping a generated PNG:

- creates a structured `.token-spike-image` object;
- serializes exactly as `![dropped-test](assets/dropped-test.png)`;
- resolves the rendered frame through a runtime `blob:` URL;
- writes image bytes through a mocked File System Access assets-directory adapter.

A manual browser probe also verified clipboard image-data paste as `![image](assets/image.png)`.

## Current limitations

Persistence is now available through an explicit **Assets** folder chooser:

- The user selects a local assets directory once per browser session through Chromium File System Access.
- Later paste/drop imports write image bytes into that directory while keeping the Markdown reference project-relative.
- Existing `assets/...` references are also scanned and resolved through that directory when a document is opened.

Remaining limitations:

- Browser file handles do not expose the containing directory of an opened Markdown file, so the prototype cannot infer the correct assets directory automatically.
- The directory handle is session-local and is not yet restored after reload.
- No image context menu, resize handles, copy/move/delete file operations, remote image cache, or missing-image diagnostics yet.

## Architectural direction

The import pipeline should remain split into:

1. canonical Markdown reference (`assets/name.png`);
2. resource registry/resolver (`src → loadable URL or bytes`);
3. persistence adapter (browser session memory now; desktop filesystem adapter later).

That separation preserves clean-room token editing while allowing a future Electron/Tauri/native shell to implement real project-relative copying without changing the editor's canonical document model.

## Implementation milestone — compatible image destination forms

The token-authoritative inline parser now accepts three Typora-observed image destination forms without normalizing their source:

```markdown
![raw](assets/my image.png)
![angle](<assets/my image.png>)
![title](assets/red.png "title here")
```

Raw-space local paths are accepted as image destinations. Angle brackets remain hidden canonical syntax while the construct destination is the inner path (`assets/my image.png`). A quoted title suffix remains hidden canonical metadata while the construct destination stops before the title (`assets/red.png`). Browser matrix coverage verifies all three forms produce structured image marks, correct `data-src` metadata, and exact source serialization.

Remaining limitation: single-quoted and parenthesized titles are treated as title suffixes by the same whitespace heuristic, but full CommonMark destination edge cases and link-title parity are not yet implemented.

## Implementation milestone — resource resolution states and missing-image diagnostics

The image runtime now distinguishes four resource states: `resolved`, `missing`, `unresolved`, and `external`. Imported or successfully scanned `assets/...` files resolve to object URLs; missing scanned files remove any stale preview URL and expose a visible dashed broken-image state; unresolved local paths remain distinguishable from confirmed missing files; `http`, `data`, and `blob` destinations are treated as external/direct resources.

The Markdown module scans direct image destinations and full/collapsed/shortcut reference-style image definitions through the selected assets directory. Percent-encoded paths are decoded for filesystem lookup while canonical Markdown destinations remain unchanged. Browser smoke coverage verifies an existing image, a missing image, and a reference-style image resolve to `resolved / missing / resolved` respectively after selecting the mocked assets folder.

Remaining limitation: browser resolution still requires the user to select the assets directory explicitly; automatic document-relative filesystem resolution belongs in the desktop file-service adapter. Absolute local paths and `file://` URLs are not yet resolved through a native adapter.

## Implementation milestone — desktop document-relative assets resolution

In the Electron shell, opening or saving a Markdown document now implicitly grants access only to the sibling `assets/` directory beside that document, rather than the whole document directory. The Markdown module automatically uses that directory as the image assets adapter when a desktop file-backed document is loaded. Existing `assets/...` image references are therefore resolved without requiring the user to manually choose an assets folder, while paste/drop imports write into the same document-relative location.

The browser prototype still requires an explicit assets-folder selection because browser file handles do not expose the containing directory of an opened Markdown file. Desktop end-to-end coverage (`npm run test:image-desktop`) opens a temporary document with one existing and one missing image and verifies automatic `resolved / missing` states.

Security limitation: the automatic grant is limited to the conventional sibling `assets/` directory. Absolute image paths outside that directory remain unresolved unless a future explicit user action grants access.
