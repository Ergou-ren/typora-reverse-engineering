# Canonical block identity and transaction-aware preservation

> **实现方案已被取代（2026-12-05）**：本文档描述的是 `prototype/` 中基于 ProseMirror/Milkdown 的实现。新编辑器改用 CodeMirror 6 单一原文模型（见 [ADR 0001](adr/0001-desktop-stack-and-product-direction.md)），本文记录的 Typora 行为结论仍然有效。

Date: 2026-12-02  
Implementation: `prototype/src/lib/canonicalDocument.ts`  
Integration: `prototype/src/App.tsx`, `prototype/src/HybridEditor.tsx`  
Tests: `prototype/src/test/canonicalDocument.test.ts`, `prototype/scripts/smoke-test.mjs`

## 1. Purpose

The first preservation adapter inferred unchanged blocks with semantic equality and longest-common-subsequence alignment. That was useful as a bridge, but it could not distinguish “untouched block” from “semantically equivalent block that was intentionally rewritten.”

This milestone adds a canonical block tracker. It uses stable top-level block identity to decide which source slices may be reused, and keeps the semantic/LCS adapter only as a conservative fallback.

## 2. Identity model

ProseMirror documents are immutable trees. In ordinary localized transactions, unchanged branches are normally reused as the same JavaScript object. The implementation uses that property conservatively:

```ts
WeakMap<ProseMirrorNode, string>
```

- When a document is loaded, each top-level ProseMirror child receives an internal ID such as `b1`, `b2`, `b3`.
- Each ID has a block state: clean/dirty plus the exact source text for that block.
- If the same top-level node object survives a transaction, the ID survives with it.
- A newly created top-level node object has no prior state and is treated as dirty.
- After serialization, current blocks become clean with the source text chosen for that serialization.

The tracker intentionally does not expose IDs in Markdown or the ProseMirror schema. They are runtime preservation metadata.

## 3. Rebase validation

Identity tracking is only enabled after a rebase validates that three sequences correspond:

1. top-level ProseMirror children;
2. top-level mdast blocks in the exact source Markdown;
3. top-level mdast blocks in the initial serializer output.

The validation requires equal counts and equal semantic block sequences. If validation fails, all blocks are dirty and serialization falls back to the older semantic/LCS adapter.

Milkdown/Crepe can append a trailing empty paragraph for editing convenience. Because an empty trailing paragraph has no Markdown block representation, the tracker ignores one final empty paragraph when collecting top-level blocks.

## 4. Serialization behavior

For each serialization:

1. collect current top-level nodes;
2. assign dirty states to unknown/new node objects;
3. verify that identity mapping is valid and the serialized block count matches;
4. if no block is dirty and the block order is unchanged, return the current source base byte-for-byte;
5. otherwise reuse exact `sourceText` for clean blocks and serializer output for dirty/new blocks;
6. use serializer whitespace gaps between blocks;
7. mark all current blocks clean and update the canonical source base.

The order check is necessary. Deleting or reordering blocks can leave every remaining block clean while still changing the document; those operations must not trigger the byte-exact shortcut merely because `dirtyBlocks === 0`.

## 5. Prototype integration

`HybridEditor` now exposes the actual ProseMirror document object in addition to serialized Markdown. `App` owns one `CanonicalDocumentStore` per application session:

- opening a file resets the store to exact file text;
- hybrid initialization rebases the store after the editor is ready;
- hybrid edits serialize through `serializeWithPreservation`;
- source-mode edits replace the canonical source base directly;
- returning from source mode re-parses the document and rebases identity mapping;
- the inspector exposes preservation mode (`identity` or `semantic-fallback`) and reused block counts.

## 6. Verified behavior

Current checks passed:

```text
npm test       — 11/11 unit tests passed
npm run lint   — passed
npm run build  — passed
npm run smoke  — passed, including the R03 fixture round-trip matrix
```

Unit coverage includes:

- untouched exact preservation by identity;
- localized edit: one replaced block dirty, one stable block clean;
- insertion: inserted block dirty while surrounding stable blocks are reused;
- deletion: the exact-source shortcut is not used merely because remaining blocks are clean;
- reorder: source blocks move with their stable identity;
- fallback: an invalid identity/count mapping conservatively uses semantic/LCS preservation.

Browser smoke coverage additionally validates the actual Milkdown/ProseMirror object-identity assumption. Typing into the first paragraph of the sample document yields:

- preservation mode: `identity`;
- reused source blocks: `6/7`;
- the edit remains localized instead of invalidating the whole document.

## 7. Current limitations

1. **Top-level block granularity.** Inline edits still reserialize the containing top-level block.
2. **Object identity is an implementation invariant, not a formal API guarantee.** It is validated in browser smoke tests, but future Milkdown/ProseMirror upgrades must rerun those tests.
3. **Parser correspondence is required.** Identity mode activates only when source and serializer block sequences can be aligned during rebase.
4. **Blank-line gaps still follow serializer output after edits.** Clean block interiors are exact; inter-block whitespace is not yet independently preserved.
5. **Nested blocks are coarse.** List items, table rows, and table cells do not yet have independent identity/source slices.
6. **No selection/caret mapping.** The tracker is a serialization preservation mechanism, not yet the R05 position-mapping implementation.
7. **Replacement-heavy operations may lose identity.** Any framework operation that reconstructs unchanged nodes creates new objects and conservatively marks them dirty.

## 8. Architectural significance

This is the first prototype slice where preservation decisions are based on edit provenance rather than only semantic inference. It validates the central canonical-model direction:

- Markdown text remains the serialization boundary;
- ProseMirror supplies the structured editable tree;
- runtime metadata carries stable block identity and exact source slices;
- semantic/LCS alignment remains useful only when canonical identity cannot be validated.

The R03 fixture round-trip matrix is documented in [round-trip regression matrix](roundtrip-regression-matrix.md). The next highest-value step is to extend identity below top-level blocks into list items, table rows/cells, and inline delimiter spans.
