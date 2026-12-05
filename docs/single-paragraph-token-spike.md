# Single-paragraph inline token integration spike

> **实现方案已被取代（2026-12-05）**：本文档描述的是 `prototype/` 中基于 ProseMirror/Milkdown 的实现。新编辑器改用 CodeMirror 6 单一原文模型（见 [ADR 0001](adr/0001-desktop-stack-and-product-direction.md)），本文记录的 Typora 行为结论仍然有效。

Date: 2026-12-02
Status: isolated ProseMirror integration spike implemented and browser-verified

## Purpose

Test whether the standalone inline-token position model can work inside a real ProseMirror editor before attempting a full Milkdown/schema migration.

The spike answers four questions:

1. Can Markdown delimiter metadata exist as real document positions?
2. Can arrow-key movement traverse those positions?
3. Can active inline expansion reveal them without changing serialization?
4. What editing/undo problems appear immediately?

## Implementation

Files:

- `prototype/src/lib/singleParagraphTokenSpike.ts`
- `prototype/src/InlineTokenSpike.tsx`
- styles in `prototype/src/App.css`
- browser coverage in `prototype/scripts/smoke-test.mjs`

The spike is intentionally isolated from the main Milkdown/Crepe editor. It creates a raw ProseMirror editor containing exactly one paragraph:

```text
aa **bb** cc [x](u) and `code`
```

The standalone tokenizer converts hidden syntax characters into real inline `mdSyntax` atom nodes, normally one node per source character. Visible content remains normal text. Formatting marks are retained only for visual rendering; token-aware serialization is authoritative and concatenates text plus `mdSyntax` characters directly.

Active construct detection uses construct ranges in the ProseMirror document. Node decorations add an active class to syntax nodes belonging to the construct under the caret.

## Positive results

### 1. Real delimiter positions work

Browser automation verified continuous arrow-key traversal through the paragraph positions. Strong, link, and inline-code metadata positions are real caret stops rather than simulated key offsets.

### 2. Active expansion works

- entering strong syntax/content positions activates construct `c1` and expands four strong syntax nodes: two opening `*` and two closing `*`;
- entering link syntax/content positions activates construct `c2` and expands five link syntax nodes: `[`, `]`, `(`, `u`, `)`;
- entering inline-code positions activates construct `c3` and expands two backtick nodes;
- leaving each construct collapses its syntax nodes.

### 3. Exact serialization works without duplication

The serializer returns exactly:

```text
aa **bb** cc [x](u) and `code`
```

Although visual marks also exist, they do not duplicate delimiters because the spike serializer treats token nodes/text as authoritative rather than using mark-driven Markdown serialization.

### 4. Basic edit undo and retokenization work

Typing `X` at paragraph start produced:

```text
Xaa **bb** cc [x](u) and `code`
```

Undo restored the exact initial source. After delimiter deletion, a paragraph-local retokenization transaction now updates the surviving inline structure instead of preserving stale marks. In the probed example, deleting one opening strong delimiter leaves source `*bb**`; the spike re-tokenizes it as valid emphasis `*bb*` plus a literal trailing `*`. The user deletion plus normalization are restored together by one undo.

## Critical technical finding: do not use `display: none`

Initially inactive `mdSyntax` nodes were hidden with `display: none`. Browser arrow-key traversal then skipped boundary positions around hidden atom nodes.

Changing inactive syntax nodes to zero-width layout instead — transparent color, zero font size, and zero opacity while remaining in layout — restored full position traversal. Active expansion restores normal font size/color/opacity.

This is an important integration constraint: delimiter positions must remain represented in browser layout even when visually collapsed. Completely removing them from layout loses caret stops.

## Exposed integration risk: partial delimiter deletion

The spike allows Backspace to delete a single `*` atom. As expected, this produces malformed source:

```text
aa *bb** cc [x](u) and `code`
```

Undo restores the deleted delimiter exactly. This is useful evidence, not a failure of the spike: it proves delimiter atoms are real editable document structure. But a production editor needs semantic deletion rules. Possible policies include:

- deleting a construct delimiter removes or unwraps the whole construct;
- deleting part of a multi-character delimiter consumes the delimiter unit as literal text intentionally;
- preventing partial delimiter deletion and moving selection instead;
- converting malformed token sequences back to literal text through controlled transactions.

Typora-compatible policy still needs targeted reverse-engineering probes.

## Current limitations

- exactly one paragraph;
- fixed initial fixture only;
- simple strong/emphasis/link/inline-code tokenizer, not a complete Markdown parser;
- retokenization is implemented only as crude whole-paragraph normalization in the isolated spike, not as production-grade minimal-range normalization;
- typing inside formatted ranges does not yet implement Typora-like mark continuation rules;
- deletion policy for delimiters is deliberately undefined;
- copy/paste behavior is untested;
- no multi-block positions, block markers, tables, images, or source-mode mapper;
- the spike does not yet integrate with Milkdown/Crepe input rules, commands, or serializer.

## Automated verification

`npm run smoke` now verifies:

- paragraph start is reachable;
- strong delimiter positions are traversable and expand four strong syntax nodes;
- link metadata positions are traversable and expand five link syntax nodes;
- inline-code backtick positions are traversable and expand two syntax nodes;
- exact token serialization has no duplicated delimiters;
- insertion at the token-aware start serializes correctly;
- undo restores exact initial source;
- partial delimiter deletion is re-tokenized into the surviving emphasis structure;
- undo restores the original source and delimiter nodes in one undo unit.

Current status: `lint`, unit tests, production build, and browser smoke all pass.

## Integration implication

The spike validates the central technical premise: **real per-character syntax nodes can provide Typora-like hidden delimiter caret positions inside ProseMirror**.

The next integration step should not be a full rewrite. It should be a controlled migration spike in the main editor for one restricted path:

1. parse or construct one simple paragraph with inline constructs;
2. replace the decoration-only active expansion path with real `mdSyntax` nodes for that paragraph;
3. implement custom inline serialization so marks do not duplicate syntax nodes;
4. add transaction filtering/normalization for token consistency;
5. define deletion behavior before generalizing to all paragraphs.

The largest remaining design risk is not caret movement; it is transaction semantics: typing, deletion, paste, undo grouping, and re-tokenization after arbitrary edits.

## Nested-list structural editing milestone

List indentation editing now operates on canonical Markdown lines rather than visual-only nesting. `Tab` inserts two leading spaces into the current list item and rebuilds the nested `list → listItem` tree; `Shift+Tab` removes up to two leading spaces and therefore promotes nested items. Pressing `Enter` on an empty list item first outdents it when indented, then removes the list marker at the root instead of creating endless empty items. Matrix coverage verifies indent, promote, nested-depth reconstruction, and root-list exit behavior.

Remaining limitations: ordered-list renumbering after insertion/deletion is still local rather than list-wide; multi-line list item content and complex nested continuation are not full CommonMark behavior yet.

## Ordered-list renumbering milestone

Pressing `Enter` inside an ordered list now renumbers following ordered items at the same indentation as part of the same canonical line transformation. Inserting a new item into `1/2/3` therefore produces consecutive `1/2/3/4` source rather than duplicate numbers. Renumbering skips deeper-indented continuation and nested content belonging to following items rather than stopping at the first non-marker line. The current implementation is still not a full container parser: renumbering is heuristic around malformed indentation and does not yet renumber independent nested levels.

## Ordered-list marker-removal renumbering milestone

Removing an ordered-list marker with `Backspace` at content start now also renumbers following ordered items at the same indentation while skipping deeper-indented continuation and nested content. Turning `1. first` into a plain paragraph renumbers `2/3` to `1/2` in canonical source even when continuation lines appear between items. This remains heuristic rather than full CommonMark container-aware deletion semantics.

## Multi-line list continuation parsing milestone

Indented plain paragraphs directly following a list marker are now parsed as list-item continuation leaves inside the real `list → listItem` tree instead of forcing the list to close. `listItem` schema now permits additional paragraph/list children, while continuation indentation is stored as hidden canonical prefix metadata. Matrix coverage verifies that `- parent` + indented continuation + nested child serializes exactly back to source.

## Continuation ownership and editing milestone

Continuation ownership is now resolved by indentation inside the recursive list-tree builder, so a parent-level continuation after a nested child remains attached to the parent item instead of closing the list. Inside a non-empty continuation line, `Enter` now creates a sibling list item using the owning item marker while `Shift+Enter` inserts an indented soft continuation line. Matrix coverage verifies exact serialization for parent continuation after a nested child, sibling-item creation, and soft line continuation.

Remaining limitations: blank continuation lines do not yet have dedicated Enter/Backspace behavior; nested children after a split continuation are not re-owned with Typora-specific structural semantics; blank-line continuation and full CommonMark indentation rules remain future work.

## Indented fenced-code-in-list milestone

Indented fenced code blocks can now belong to the real `list → listItem` tree. The list builder tracks opening/closing fence state inside the pending list segment, so unindented or variably indented code content remains part of the fenced block while the opening fence indentation determines list ownership. Contiguous fenced leaves are wrapped in a real `codeBlock` child under `listItem`; matrix coverage verifies exact serialization for a parent-level fenced block after a nested child. Pressing `Enter` inside a code line inserts a single newline and preserves the current line indentation rather than terminating the block.

Remaining limitations: malformed unclosed fences and full CommonMark container indentation are not yet accurately modeled.

## Blank-line continuation milestone

List grouping no longer treats a blank line as an automatic list terminator. Loose list items separated by an empty line remain in the same canonical list structure, and an indented continuation paragraph after that blank line can still belong to the owning item. Fenced-code grouping also uses open-fence state rather than single-newline adjacency, so blank lines inside fenced code blocks remain inside the same `codeBlock` both at top level and inside list items. Matrix coverage verifies exact serialization for loose-list continuation, blank lines in list-owned fenced code, and blank lines in top-level fenced code.

Empty continuation lines now have dedicated Enter/Backspace behavior, and nested continuation Enter uses the nearest preceding list-marker indentation. Remaining limitations: full CommonMark loose/tight rendering semantics and container indentation remain future work. Typora probes show ordinary blank separators outside raw blocks are not editable cursor lines, so the suffix-based separator representation is intentional rather than a compatibility defect.

## Indented quote-in-list milestone

Quote parsing is now indentation-aware, so a quote line such as `  > quote` keeps its complete canonical prefix (`indent + marker`) while exposing indentation metadata for list-tree ownership. Indented quote leaves directly following a list item are grouped into the owning `listItem`; in particular, a parent-level quote after a nested child remains attached to the parent item. Matrix coverage verifies exact serialization for this ownership case and `Enter` continuation inside a list quote.

## Raw-block blank-line and interactive fence update

Line splitting now preserves physically blank lines inside fenced code, display-math, and YAML raw blocks as editable empty leaf lines instead of absorbing all consecutive newlines into the previous block suffix. Outside those raw containers, blank lines still act as canonical block separators. This removes the immediate blocker for interactive fence editing: pressing Enter after an opening ``` or `$$` line creates a blank editable content line plus the closing fence, and typing content lands inside the raw block rather than inside the closing fence marker.

The editing-feel matrix now covers typing ``` / Enter / `abc` and `$$` / Enter / `x^2`, with exact canonical serialization and real `codeBlock`/`mathBlock` structure. A trailing single newline now also receives a terminal empty leaf position, which is required for Shift+Enter softbreak editing at document end. Blank lines outside raw containers intentionally remain suffix-backed separators: controlled Typora probes show ArrowDown skips them rather than placing the caret inside an editable empty line. Their exact newline count is preserved in canonical source, but Enter behavior around runs of three or more separators remains nonlinear and still needs a dedicated probe.

Softbreak lines now carry `softBefore`/`softAfter` block metadata when adjacent non-empty plain paragraph lines are separated by exactly one newline. The hybrid editor removes inter-paragraph margins across that boundary, so `Shift+Enter` reads as a visual line break rather than a blank-line paragraph gap. The first character typed at a line start forces a canonical rebuild so this metadata appears immediately. Inline tokenization now spans adjacent plain softbreak lines, so constructs such as `**abc\ndef**` share one delimiter-run parse and one construct identity while exact physical-line serialization is preserved. List continuations, quotes, table cells, and raw blocks still use line-local inline tokenization.

