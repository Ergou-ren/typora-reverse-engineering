# Image import and runtime path resolution — first implementation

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
