# P0 editor prototype architecture assessment

> **实现方案已被取代（2026-12-05）**：本文档描述的是 `prototype/` 中基于 ProseMirror/Milkdown 的实现。新编辑器改用 CodeMirror 6 单一原文模型（见 [ADR 0001](adr/0001-desktop-stack-and-product-direction.md)），本文记录的 Typora 行为结论仍然有效。

Date: 2026-12-01  
Status: first runnable architecture probe  
Implementation path: `prototype/`

Update: the first source-preservation adapter has since been integrated. See `docs/source-preservation-adapter.md`. Sections below that say “no preservation layer implemented” describe the pre-adapter P0 baseline.

## 1. Purpose

The P0 prototype tests whether the architecture inferred from R03–R06 can support a clean-room Typora-like editor:

```text
structured document tree
  → hybrid projection
  → source projection
  → explicit synchronization transactions
```

It is intentionally not a visual or behavioral 1:1 Typora clone. It uses open-source editor infrastructure so that architectural questions can be tested before investing in custom parsing, input rules, caret mapping, and platform integration.

## 2. Technology choices

| Layer | P0 implementation | Reason |
|---|---|---|
| Structured hybrid editor | Milkdown Crepe / ProseMirror | Provides a real document tree, transactions, history, Markdown parsing/serialization, lists/tables/code/math infrastructure |
| Source projection | CodeMirror 6 | Independent text editor with local undo history |
| App shell | React + Vite + TypeScript | Fast prototype iteration |
| File loop | Browser File System Access API | Validates open/save behavior without building a desktop shell yet |

These are implementation choices, not final product commitments. ProseMirror remains a strong candidate, but Milkdown Crepe itself exposes UI behaviors that are not Typora-compatible and may later need to be replaced by lower-level custom plugins.

## 3. Implemented architecture mapping

### 3.1 Structured document tree

The hybrid editor holds a ProseMirror document tree. The right-side inspector exposes a node histogram derived from `doc.toJSON()`, demonstrating that editing operates on structured nodes rather than a textarea plus rendered preview.

Relevant implementation:

- `prototype/src/HybridEditor.tsx`
- `prototype/src/App.tsx`

### 3.2 Hybrid projection

Milkdown Crepe provides the hybrid rich-text editing surface. The app keeps this editor mounted while source mode is shown, hiding it rather than destroying it. That preserves the hybrid editing surface and its undo history across mode switches.

### 3.3 Source projection

Source mode uses a separately mounted CodeMirror 6 editor containing raw Markdown text. Because it is mounted fresh when entering source mode, its undo history is local to the current source-editing session. This matches the R06 direction in which source-mode undo is not the global document undo surface.

### 3.4 Hybrid → source synchronization

Before entering source mode or saving, the application directly calls `crepe.getMarkdown()` instead of waiting for Milkdown's debounced listener. This implements the deliberate design deviation from Typora: pending transactions are flushed before serialization, avoiding the early-switch data-loss behavior observed in R03.

### 3.5 Source → hybrid synchronization

When returning to hybrid mode, the current Markdown is parsed and inserted through Milkdown's `replaceAll(markdown, false)` utility with `flush=false`. This dispatches a normal ProseMirror replace transaction rather than resetting editor state. Consequently the source edit can appear in hybrid undo history as a document command, matching the R06 requirement that source edits become undoable after returning to hybrid.

### 3.6 File open/save loop

In Chromium, the prototype uses `showOpenFilePicker` / `showSaveFilePicker` and `createWritable` to open and write Markdown files. Where File System Access is unavailable, it falls back to file input/download. This validates document lifecycle flow but is not yet a desktop-grade file model.

## 4. What P0 validates

1. A structured rich-text tree and a raw source projection can coexist against the same document.
2. Source edits can be committed back into the hybrid tree as an undoable transaction.
3. Mode switching can be explicit and lossless, unlike Typora's observed timing-sensitive synchronization edge.
4. Open/save can be built around the canonical document rather than around either editor widget.
5. ProseMirror's document tree is inspectable and suitable as a candidate canonical representation.

## 5. Known incompatibilities with Typora behavior

These are intentional P0 gaps, not overlooked details:

| Area | Typora-derived requirement | P0 gap |
|---|---|---|
| Byte-exact preservation | untouched source must round-trip exactly | Milkdown parse/serialize may normalize Markdown even without edits |
| Input timing | `#` converts after Enter, while lists/quotes convert immediately | Milkdown uses its own input rules |
| Hidden delimiter caret mapping | caret movement includes hidden inline delimiter positions in inline constructs | P0 uses native ProseMirror positions and rendering behavior |
| Active inline expansion | entering emphasis/link/code reveals delimiters in a controlled local way | Milkdown/Crepe uses its own link/tooltip behavior |
| Source preservation | original source spans should survive untouched regions | no preservation layer implemented |
| Table behavior | rectangular table commands, row-major Tab selection semantics, pipe escaping | underlying GFM table support exists but exact R09 behavior is unverified/unmatched |
| Image paths | local relative/absolute/resource-resolution policy | pasted images use browser object URLs; no resource copy/move/path policy |
| Desktop integration | native open/save/dirty/window behavior | browser File System Access only |
| Preferences | strict mode, math/highlight/subscript/superscript feature flags | no preference model yet |

## 6. Architectural findings

### Finding 1: ProseMirror is appropriate for the canonical tree

The prototype confirms that ProseMirror supplies the crucial primitives required by the document model design: structured nodes, schema constraints, transactions, selection, undo history, and replace operations. It is a plausible foundation for the final canonical model.

### Finding 2: Markdown text should remain a serialization boundary, not the canonical editing state

Using serialized Markdown as the bridge is sufficient for P0 but lossy. The final implementation needs a custom parser/preservation layer so source metadata survives untouched. Markdown text should be generated from canonical tree plus preservation metadata rather than treated as the authoritative model.

### Finding 3: Explicit flush points are easy to enforce

The P0 implementation shows that mode switches and save operations can synchronously read the active projection. This supports the design decision to avoid Typora's observed timing-sensitive synchronization loss.

### Finding 4: The asymmetric undo model can be represented naturally

Keeping hybrid mounted while remounting source mode naturally produces source-local undo. Committing source edits back through a normal replace transaction makes those edits visible in hybrid undo. This validates the core undo architecture, although exact grouping and selection restoration still need custom work.

### Finding 5: Crepe is useful for architecture validation but not for final Typora compatibility

Crepe accelerates prototyping but carries its own UI and input-rule assumptions. Future work should either disable/replace most Crepe features or move down to Milkdown/ProseMirror primitives and implement Typora-derived input rules explicitly.

## 7. Verification performed

Commands run in `prototype/`:

```bash
npm run lint
npm run build
npm test
npm run smoke
```

All passed. `npm run smoke` launches headless Chrome against a temporary Vite server and verifies:

1. the sample document renders in the structured hybrid editor;
2. hybrid content serializes into the source projection;
3. an edit made in source mode is committed back into the hybrid tree;
4. hybrid undo removes that source-mode replace transaction;
5. untouched source formatting and the retained R03 valid fixture round-trip byte-for-byte when no semantic edit has occurred.

The production build emits a large-chunk warning because Crepe bundles many language/highlighting modules; this is a packaging concern, not a correctness failure.

## 8. Next implementation decisions

Recommended next step: implement a **thin canonical document adapter** instead of immediately polishing UI.

Priority order:

1. Add round-trip tests with retained fixtures from R03–R06.
2. Measure exactly where Milkdown normalization breaks byte-exact preservation.
3. Implement custom input-rule timing for heading/list/quote/task behavior.
4. Implement active-inline delimiter rendering and caret mapping rules.
5. Decide whether to keep Milkdown as parser/serializer or replace it with a controlled unified/remark-based preservation layer.
6. Only after those decisions, invest in Typora-like shell UI, file tree, preferences, and native packaging.

This order is chosen because preservation and input timing affect the core model. Polishing UI before resolving them risks building on the wrong abstraction.
