# Token-authoritative hybrid integration

> **实现方案已被取代（2026-12-05）**：本文档描述的是 `prototype/` 中基于 ProseMirror/Milkdown 的实现。新编辑器改用 CodeMirror 6 单一原文模型（见 [ADR 0001](adr/0001-desktop-stack-and-product-direction.md)），本文记录的 Typora 行为结论仍然有效。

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


## Main hybrid-surface replacement milestone

The application `hybrid` projection now uses the token-authoritative editor by default. Milkdown/Crepe remains available as the `legacy` projection for comparison, but it no longer owns the primary editing path.

Verified integration behavior:

- initial load renders exactly one token-authoritative hybrid editor;
- typed `# Test **bold**` remains literal until Enter, then becomes a heading with nested strong structure;
- switching to source preserves exact canonical Markdown;
- the same document can enter the legacy Milkdown projection and return to the token hybrid projection;
- returning from source uses `replaceMarkdown` as one undoable token-editor transaction;
- smoke coverage now exercises the token editor as the main hybrid surface for round-trip fixtures, localized editing, typed heading/HR/list/link/image input, active delimiter expansion, source mode, and undo.

Architecturally, byte-exact preservation no longer depends on the Milkdown canonical-block adapter in the primary path: the token editor already serializes from canonical source positions and does not normalize untouched Markdown. The older preservation adapter remains relevant only to the legacy Milkdown comparison surface.
