# Source preservation adapter — first canonical-model implementation

> **实现方案已被取代（2026-12-05）**：本文档描述的是 `prototype/` 中基于 ProseMirror/Milkdown 的实现。新编辑器改用 CodeMirror 6 单一原文模型（见 [ADR 0001](adr/0001-desktop-stack-and-product-direction.md)），本文记录的 Typora 行为结论仍然有效。

> Status note (2026-12-02): this document describes the original semantic/LCS bridge. It is now the fallback path inside the canonical identity tracker documented in [canonical block identity and transaction-aware preservation](canonical-block-identity.md).

Date: 2026-12-01  
Implementation: `prototype/src/lib/sourcePreservation.ts`  
Tests: `prototype/src/test/sourcePreservation.test.ts`, `prototype/scripts/smoke-test.mjs`

## 1. Problem

Typora compatibility requires source preservation: loading a Markdown file and switching views must not normalize or rewrite untouched source. The first P0 prototype already validated structured editing, but Milkdown's serializer can normalize Markdown even when the user has made no semantic edit.

The adapter implemented here is the first narrow slice of the canonical document model's preservation layer. It does not attempt full inline/source-span mapping yet.

## 2. Implemented algorithm

The adapter receives two inputs:

1. `originalMarkdown` — the current preservation base, initially the exact file/source text;
2. `serializedMarkdown` — Markdown produced by the hybrid editor serializer.

It then:

1. parses both documents into mdast top-level blocks using remark with GFM and math enabled;
2. removes source positions and computes a semantic hash for every block;
3. if the entire top-level semantic sequence is identical, returns `originalMarkdown` byte-for-byte;
4. otherwise aligns original and serialized blocks with a longest-common-subsequence pass;
5. reuses the exact original source slice for every aligned unchanged block;
6. uses serializer output only for inserted or semantically changed blocks.

The result is therefore not a naive full-document normalization. In the controlled case:

```markdown
Title
=====

Alpha *unchanged*.

Gamma **bold**.
```

if only the final paragraph is semantically edited, the setext heading and unchanged paragraph retain their exact source spelling while only the final paragraph is reserialized.

## 3. Integration into the prototype

The prototype maintains `preservationBaseRef` as the current canonical source text.

- Opening a file resets the preservation base to the exact file bytes decoded as UTF-8 text.
- Source-mode edits update the preservation base directly, because source mode is authoritative raw Markdown while it is active.
- Hybrid serializer output is passed through `preserveMarkdownSource` before entering app state.
- Mode switching and saving use the adapted Markdown rather than raw serializer output.
- The inspector displays reused block count and whether the last merge was byte-exact.

This is still an adapter, not the final canonical model. It is deliberately isolated as a pure module so it can later be replaced by true node/span metadata without changing the app shell.

## 4. Verified behavior

Automated tests passed:

```text
npm test   — 5/5 unit tests passed
npm run smoke — all browser smoke assertions passed
npm run lint — passed
npm run build — passed
```

The browser smoke test verifies these integration properties:

1. the structured hybrid editor renders the sample document;
2. an untouched setext heading survives hybrid → source serialization byte-for-byte;
3. a source-mode edit is committed back into the hybrid tree;
4. hybrid undo removes that source-mode replace transaction;
5. `fixtures/mode-sync-valid.md` round-trips byte-for-byte after loading and switching to source mode without edits.

The fifth point is a meaningful correction over the initial P0 prototype: simply opening a valid fixture and switching modes no longer exposes Milkdown-normalized Markdown when the semantic document has not changed.

## 5. Current limitations

These limitations are explicit and should guide the next implementation step:

1. **Block granularity only.** A one-character inline edit causes the entire containing top-level block to be reserialized.
2. **Whitespace between blocks follows serializer output after edits.** Exact preservation is guaranteed for the no-semantic-edit case and for unchanged block interiors, not yet for every blank-line grouping in edited documents.
3. **Formatting-only commands are indistinguishable.** If the user intentionally runs a reformat/prettify command, semantic hashes may remain unchanged. The final model must represent such commands explicitly instead of inferring preservation solely from semantic equality.
4. **Nested blocks are coarse.** Lists and tables are compared as whole top-level mdast nodes; inner unchanged rows/items are not independently preserved.
5. **Malformed constructs depend on parser agreement.** The adapter currently uses remark/GFM/math close to Milkdown's parser. Any construct supported by Typora but not by Milkdown may be preserved byte-for-byte only when both sides parse to equivalent mdast structure.
6. **No caret/selection mapping.** Source spans are used for serialization preservation only; they are not yet connected to hybrid positions or cursor movement.
7. **No inline delimiter metadata model.** Hidden delimiter behavior from R05 remains future work.

## 6. Architectural significance

Despite the limitations, this milestone validates a crucial design point: serializer output does not have to become the canonical file text directly. A preservation adapter can mediate between structured edits and source bytes.

The long-term design should evolve from this heuristic adapter into explicit metadata:

```ts
interface CanonicalBlock {
  id: string;
  semanticNode: BlockNode;
  sourceSpan?: SourceSpanInfo;
  sourceText?: string;
  dirtySinceLastSerialization?: boolean;
}
```

At that point, block identity should come from canonical document operations rather than LCS inference. LCS is appropriate for P0 because it is small, testable, and exposes what information is missing.

## 7. Recommended next step

Implement **canonical block identity and transaction-aware preservation**:

1. assign stable IDs to top-level blocks when loading;
2. map ProseMirror top-level nodes to those IDs where possible;
3. mark only affected blocks dirty from actual transactions;
4. use exact source slices for clean blocks without semantic inference;
5. treat reformat/prettify as explicit source-formatting commands rather than semantic edits.

That step would remove the largest remaining uncertainty in the adapter: whether semantic equality means “untouched” or “intentionally reformatted.”
