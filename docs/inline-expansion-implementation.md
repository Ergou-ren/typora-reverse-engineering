# Inline delimiter expansion implementation

> **实现方案已被取代（2026-12-05）**：本文档描述的是 `prototype/` 中基于 ProseMirror/Milkdown 的实现。新编辑器改用 CodeMirror 6 单一原文模型（见 [ADR 0001](adr/0001-desktop-stack-and-product-direction.md)），本文记录的 Typora 行为结论仍然有效。

Date: 2026-12-02
Status: first active-inline visual expansion milestone implemented in the clean-room prototype

## Purpose

Implement the first observable part of R05: when the caret or a local selection enters an inline Markdown construct, reveal that construct’s Markdown metadata without mutating the canonical document or Markdown serialization.

This is a clean-room implementation guided by externally observed Typora behavior. It does not copy Typora implementation, styles, assets, or proprietary code.

## R05 baseline

Relevant observed Typora rules:

- Active bold reveals `**`; active italic reveals `*`; active inline code reveals backticks.
- Active links reveal brackets and destination, approximately `[label](target)`.
- Expansion is transient visual state; leaving the construct collapses it.
- Local selection inside a construct can expand delimiters; broad document selection does not.
- Block-level structural markers such as `#`, `-`, `>`, table pipes, and code fences do not become editable inline source in hybrid mode.

## Milkdown baseline before this milestone

Milkdown/Crepe represents inline formatting as ProseMirror marks rendered through normal DOM elements such as `<strong>`, `<em>`, `<code>`, and `<a>`. The Markdown delimiters are not present as DOM text. Therefore:

- no active delimiter expansion existed;
- clicking a link did not reveal its destination inline;
- hidden delimiter positions cannot be represented directly by ordinary ProseMirror text positions.

## Implemented behavior

The prototype now includes `src/lib/inlineExpansion.ts` and corresponding CSS in `src/App.css`.

Implemented rules:

1. When the collapsed caret is inside active bold text, the active text range exposes opening and closing `**` metadata visually.
2. When the caret is inside active italic text, it exposes `*` metadata.
3. When the caret is inside active inline code, it exposes backtick metadata.
4. When the caret is inside active inline strikethrough, it exposes `~~` metadata.
5. When the caret is inside a link, it exposes `[` before the active text segment and `](href)` after it.
6. When the caret leaves the inline construct, the decoration disappears.
7. A local selection contained within one marked text segment also triggers expansion.
8. Broad/document-wide selection does not trigger expansion because it is not contained in a single marked inline segment.

The implementation uses ProseMirror inline decorations plus CSS pseudo-elements. The decoration is presentation-only: it does not insert delimiter characters into the ProseMirror document and does not affect Markdown serialization.

## Browser regression coverage

The Playwright smoke test now verifies:

- caret inside strong expands active bold delimiters;
- caret inside emphasis expands active italic delimiters;
- caret inside inline code expands active backticks;
- caret inside a link expands brackets and destination;
- expansion collapses after caret leaves;
- local word selection inside strong expands bold delimiters;
- document-wide selection suppresses inline expansion.

Current verification status: `npm run smoke` passes.

## Important architectural limitation: caret positions

This milestone intentionally implements visual expansion only. It does not yet implement Typora-like hidden delimiter caret positions.

R05 shows that Typora arrow-key movement can step through hidden inline delimiter positions: in `aa **bb** cc`, the positions occupied by the `*` characters are traversable even when invisible. Milkdown’s current mark-based model cannot represent those positions as document positions because the delimiter characters do not exist in the ProseMirror document tree. CSS pseudo-element text is also not editable or selectable.

Therefore faithful hidden-delimiter caret mapping requires a deeper schema/model change. Likely options are:

1. represent inline delimiter tokens as real zero-width or metadata-bearing nodes/marks in the canonical document tree;
2. introduce a custom inline token node type for Markdown delimiters while hiding inactive tokens visually;
3. implement a separate selection-mapping layer over a source-position-aware canonical tree.

Option 1 or 2 is more compatible with ProseMirror than trying to simulate invisible positions only through key handlers. This is a major reason the current Milkdown/Crepe layer remains a prototype substrate rather than a final compatibility layer.

## Additional limitations

- Expansion currently applies per text segment, so a mark split into multiple text nodes may expand only the segment under the caret rather than the entire semantic mark range.
- Nested emphasis chooses one active construct by a fixed priority; exact nested-expansion behavior still needs a dedicated probe/design.
- Link expansion reveals the destination for the active text segment, but not necessarily the entire contiguous link if the label is split by nested formatting.
- The visual styling is intentionally minimal and not a Typora visual clone.
- Caret movement through hidden delimiters is not implemented.
- Inline math, images, footnotes, highlights, subscript, and superscript expansion are not implemented.

## Verification commands

```sh
cd prototype
npm run lint
npm test
npm run build
npm run smoke
```
