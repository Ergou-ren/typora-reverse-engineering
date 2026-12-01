# Structured Markdown P0 prototype

A clean-room prototype derived from the reverse-engineering behavior matrix in the parent repository. It is not Typora, does not use Typora code/assets, and is intended to validate architecture before deeper compatibility work.

## Implemented P0 loop

- Structured hybrid Markdown editing using Milkdown/ProseMirror.
- Raw Markdown source projection using CodeMirror 6.
- Explicit flush before hybrid → source serialization and before save.
- Source → hybrid conversion through one document-replace transaction, making the source edit visible to hybrid undo.
- Markdown open/save loop through the browser File System Access API, with file-input/download fallback.
- Structured-document inspector showing ProseMirror node counts.

## Run

```bash
npm install
npm run dev
```

Open the printed Vite URL in Chromium/Chrome for full file-system access support.

## Verify

```bash
npm run lint
npm run build
npm run smoke
```

`npm run smoke` launches headless Chrome and verifies hybrid rendering, hybrid → source serialization, source → hybrid commit-back, and hybrid undo of the source-edit replace transaction.

## Intentional P0 limitations

- This is an architecture probe, not a byte-exact Typora clone.
- Markdown may be normalized when round-tripped through the hybrid parser/serializer.
- Typora-specific input timing, hidden delimiter caret positions, image path policy, and exact table keyboard behavior are not yet implemented.
- Browser object URLs are used for pasted/uploaded images by the underlying editor integration; no resource-copy policy is implemented yet.

See `../docs/p0-editor-prototype.md` for the architecture assessment.
