# Controlled surface integration plan (phase226)

> **已被取代（2026-12-05）**：本文档属于"macOS 原生 + Rust 共享核心"路线，该路线已被 [ADR 0001](adr/0001-desktop-stack-and-product-direction.md) 取代，仅作为历史记录保留。

Scope: controlled harness only. This plan is not production readiness and does not activate production integration.

## Remaining seams and dependency order

1. Async callback registration: controlled surface mutation sources must register explicit callback emitters, preserving boundary-owned drain/deferral.
2. Real UndoManager metadata: undo/redo grouping, coalescing, and selection restoration metadata must flow through adapter-owned transaction metadata rather than ad-hoc surface state.
3. Deterministic close-all expansion: async registrations and future event sources need deterministic unregister/close ownership.
4. Production ownership audit: only after controlled integration is stable; production remains forbidden.

## UndoManager metadata vs async callback registration

| candidate | risk | testability | control | assessment |
|---|---|---|---|---|
| real UndoManager metadata | touches existing undo manager behavior; regression risk in selection restoration/coalescing | high because current probe already exercises undo/redo/menu/typing | controllable but invasive | important, but should follow stable event registration so undo mutations are consistently invalidated |
| async callback registration | ordering/reentrancy risk; artificial if only synchronous test helper | high with machine rows for registration, deferral, unknown/duplicate source, drain order | controlled-only and small | better next slice because it hardens the event contract before deeper surface integration |

## Selected next implementation slice

**Async callback registration fixture**. Acceptance criteria:

- controlled sources register explicitly;
- duplicate/unknown registration or emission hard-fails;
- callback emission is deferred into boundary-owned invalidation queue, not synchronous state mutation;
- pending invalidation blocks input commit fail-closed;
- drain remains reentrancy-safe;
- no production call sites or behavior change.

Phase226 adds a small controlled skeleton validating registration, duplicate/unknown rejection, and deferred async event delivery. It is not yet wired into real surface callbacks; that wiring is the next implementation task.
