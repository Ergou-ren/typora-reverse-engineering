# Milkdown `mdSyntax` schema migration investigation

> **实现方案已被取代（2026-12-05）**：本文档描述的是 `prototype/` 中基于 ProseMirror/Milkdown 的实现。新编辑器改用 CodeMirror 6 单一原文模型（见 [ADR 0001](adr/0001-desktop-stack-and-product-direction.md)），本文记录的 Typora 行为结论仍然有效。

Date: 2026-12-02
Status: investigation complete; direct additive migration is rejected as the primary path

## Question

Can the main Milkdown/Crepe editor adopt the validated single-paragraph `mdSyntax` approach by simply adding an inline atom node type and post-processing paragraphs?

## Relevant Milkdown facts

Milkdown CommonMark parses inline Markdown into ProseMirror marks:

- `**bold**` → text range with `strong` mark;
- `*italic*` → text range with `emphasis` mark;
- `` `code` `` → text range with `inlineCode` mark;
- `[label](url)` → text range with `link` mark.

Its Markdown serializer also generates delimiters from those marks. The delimiter characters are not nodes in the parsed document tree.

Milkdown does expose extensibility APIs such as `$nodeSchema`, `parseMarkdown`, and `toMarkdown`, so adding a schema node is technically possible. The hard part is not schema registration; it is semantic ownership of inline delimiters.

## Why a simple additive migration fails

### 1. Duplicate serialization

If real syntax nodes are inserted while existing marks remain authoritative, Milkdown's mark serializer still emits delimiters. If syntax nodes also serialize themselves, output duplicates delimiters.

Example risk:

```text
****bold****
```

or malformed nested output rather than `**bold**`.

### 2. Metadata-only syntax nodes do not satisfy deletion behavior

A superficial alternative is to insert hidden syntax nodes only as caret-position placeholders and make their Markdown serialization empty. That can preserve correct output initially, but deleting a placeholder then has no effect on serialized Markdown.

This contradicts the new delimiter deletion evidence: Typora deletion removes one real delimiter character and changes the source/structure.

### 3. Token-authoritative serialization conflicts with Milkdown marks

To make deletion meaningful, syntax nodes must participate in authoritative serialization. But then strong/emphasis/code/link cannot continue to use Milkdown's mark serializers for the same constructs. The integration must replace part of Milkdown's inline parse/serialize pipeline, not merely decorate it.

### 4. Retokenization conflicts with input rules

Milkdown input rules transform typed delimiter text into marks. A token-authoritative model must instead transform typed delimiter text into syntax nodes plus visible content. Leaving both systems active creates competing representations and unpredictable transaction ordering/undo grouping.

### 5. Undo and normalization are coupled

The spike proved deletion plus retokenization can be grouped into one undo unit in a controlled raw-ProseMirror environment. In the Milkdown editor, input rules, plugin transactions, and appendTransactions all interact. Correct behavior requires a designed transaction pipeline, not ad hoc post-processing.

## Architectural conclusion

A drop-in additive `mdSyntax` migration into Milkdown/Crepe is the wrong path.

The correct path is a **token-authoritative inline editing layer**:

1. inline Markdown tokenization owns delimiter characters and source positions;
2. formatting is derived from token structure for rendering;
3. serialization is token-authoritative;
4. input/deletion/paste rules operate on token structure;
5. ProseMirror is used as a rendering/selection surface, not as the semantic owner of inline Markdown syntax.

Milkdown/Crepe can remain temporarily useful for block-level editing, file lifecycle, tables, images, and demo scaffolding, but it should not be treated as the final inline compatibility layer.

## Recommended task order

### Track A — core correctness

1. Extend the isolated token editor from one fixed paragraph to editable simple paragraphs.
2. Add controlled input transformation tests for typing delimiters, deleting delimiters, undo, paste, and malformed syntax.
3. Define a minimal inline transaction pipeline: raw edit → local source extraction → tokenization → normalized replacement → caret mapping.
4. Only then integrate this inline layer into the main editor block by block.

### Track B — demo usability

Because Track A is deep infrastructure, continue product-visible work in parallel:

1. file lifecycle: dirty state, close confirmation, recent/open/save behavior;
2. block-level editing quality;
3. table and image behavior;
4. UI shell closer to the clean-room specification.

This avoids blocking all visible progress on the hardest inline architecture problem.

## Decision for the next milestone

Do **not** attempt direct additive migration in the main Milkdown editor. The next core milestone should be a multi-edit transaction matrix in the isolated token editor, because that matrix will determine whether the token-authoritative design can handle real editing before integration.
