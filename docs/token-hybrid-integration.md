# Token-authoritative hybrid integration

Date: 2025-12-02
Status: first main-shell integration milestone

## Implemented behavior

The prototype now has three explicit editor projections:

- `hybrid`: existing Milkdown/Crepe structured editing shell
- `source`: CodeMirror Markdown source projection
- `token`: experimental token-authoritative hybrid projection

The token projection uses the canonical token editor in the main document shell rather than only in the isolated fixture panel. Token edits update the same canonical Markdown state used by open/save/source-mode behavior.

## Verified integration behavior

`prototype/scripts/token-projection-integration.mjs` writes `evidence/token-projection-integration.json` and covers:

1. switch from `hybrid` to `token`;
2. replace the document with `# Test **bold**` in token mode;
3. verify heading and strong token structure render;
4. switch to `source` and verify exact Markdown `# Test **bold**`;
5. switch back to `hybrid` and verify the Milkdown tree contains structured strong text.

Automated checks continue to pass:

- `npm run lint`
- `npm test`
- `npm run build`
- `npm run smoke`

## Architectural meaning

This is not yet a replacement of Milkdown. It is a controlled parallel projection that lets the token-authoritative editor mature inside the real file/source/preservation shell. It also creates a migration path:

1. token projection reaches feature parity for core Markdown blocks;
2. users can compare Milkdown hybrid and token hybrid behavior on the same document;
3. token mode becomes default only after compatibility and undo/caret behavior are strong enough.

## Limitations

- Token mode is line-oriented and does not yet support Milkdown feature parity.
- Tables are not structural in token mode.
- Code blocks are grouped only as line-oriented fence/code rows.
- Typora's delayed heading transformation is still not modeled.
- The old isolated token spike remains visible for regression testing and should later become a hidden developer fixture.
- Canonical source-preservation tracking is still driven by the Milkdown hybrid editor; token mode currently treats its own serialization as canonical exact Markdown.


## Editor-surface adapter milestone

`TokenHybridEditor` now exposes the same imperative surface shape as the Milkdown hybrid editor: `getMarkdown`, `getDocument`, `getDocumentJson`, `replaceMarkdown`, and `focus`. The underlying spike view can replace its full document as one undoable canonical transaction; browser verification confirms that `replaceMarkdown` updates exact source and a single undo restores the previous document. This is the integration precondition for using the token-authoritative editor as the main hybrid surface without changing the application shell API.
