# UndoManager transaction metadata source-of-truth audit (phase230)

> **已被取代（2026-12-05）**：本文档属于"macOS 原生 + Rust 共享核心"路线，该路线已被 [ADR 0001](adr/0001-desktop-stack-and-product-direction.md) 取代，仅作为历史记录保留。

## Verdict

**Current adapter-owned UndoManager metadata must remain diagnostic, not source-of-truth.** It is a parallel audit model. It does not drive grouping, registration, typing coalescing, inverse application, or selection restoration; treating it as authoritative now would create a second undo truth.

## Itemized audit

| item | current executable owner | metadata status | verdict |
|---|---|---|---|
| grouping lifecycle | surface `TypingUndoManager` begin/end grouping | post-hoc grouping IDs | diagnostic only |
| typing coalescing | mutable surface `TypingUndoBox` / `pendingTypingInsertion` | typing-run labels only | diagnostic only |
| structural edit grouping | segmented inverse registration path | policy label only | diagnostic only; no structural ownership transfer |
| undo/redo registration | `NSUndoManager.registerUndo` closures | audit rows after operations | diagnostic only; closures are executable truth |
| inverse transaction ownership | Rust core inverse data applied by surface closures | not represented as executable identity | must not move without transaction ownership redesign |
| surface selection state | surface visual/canonical endpoint mapping | display strings only | diagnostic only |
| selection restoration | surface structured `SelectionSnapshot` + projection-aware nearest mapping/clamping/fallback | only before/after strings, no semantic validation | blocks source-of-truth |

## Selection restoration blocker

Real restoration renders at a projection caret, maps canonical endpoints through nearest visual mapping, clamps when needed, preserves direction, and falls back to caret restoration. Phase229 metadata does not verify exact anchor/active/direction restoration, hidden-syntax remapping, clamping, or fallback behavior. It therefore cannot be executable selection state.

## Required invariants before reconsidering source-of-truth

1. Immutable structured transaction records using canonical UTF-8 ranges and structured selection snapshots.
2. One grouping owner: metadata would need to drive grouping decisions before `registerUndo`, not mirror them afterward.
3. Explicit transaction identity linking metadata row ↔ UndoManager closure ↔ core inverse transaction.
4. Typing coalescing enforced by the same state machine that mutates/finalizes pending typing insertion.
5. Restoration tests for exact restore, clamped restore, caret fallback, direction, hidden syntax, undo and redo.
6. Fail-closed divergence handling across metadata, closure, inverse transaction, and surface state.
7. Teardown invalidates registered undo closures or proves document lifetime prevents late execution.
8. Metadata never owns structural intent beyond referencing the FFI lease owner.

## Frozen next slice / stop conditions

Next controlled-only slice: **structured undo transaction schema v2 + parity audit**. Existing surface UndoManager remains executable truth; schema v2 adds structured diagnostics sufficient to compare grouping, inverse ranges, and restoration outcomes. Stop and redesign on any divergence, unrepresentable restoration semantics, or ownership ambiguity. Production integration/activation remain forbidden; conditional GO remains suspended.
