# Adapter boundary protocol v1 (frozen controlled-harness contract)

> **已被取代（2026-12-05）**：本文档属于"macOS 原生 + Rust 共享核心"路线，该路线已被 [ADR 0001](adr/0001-desktop-stack-and-product-direction.md) 取代，仅作为历史记录保留。

Scope: controlled harness only; not production integration/activation.

Protocol objects: projection snapshot lease, structural intent lease, pending input/IME lease, undo/redo mutation seam, projection epoch, callback invalidation events, boundary-owned drain, deterministic teardown close-all, typed errors.

Invariants:

1. Snapshot/intent leases are acquired through the adapter boundary over the CoreDocument/FFI seam; callers never own raw FFI pointers.
2. Every lease is epoch/revision bound. Edit, undo, redo, or explicit epoch advance makes prior leases stale.
3. Input/IME pending intent never auto-commits across mutation or cancellation; cancellation is fail-closed.
4. Surface mutation emits invalidation events. Boundary-owned drain processes them later; callbacks do not synchronously mutate boundary state.
5. Pending invalidation blocks input commit. Reentrant drain is a hard-fail violation.
6. Intent consumption is one-shot. Lease release is exactly-once. Unknown, stale, consumed, double-released, closed, or torn-down leases hard-fail with typed errors.
7. Teardown closes all outstanding leases exactly once, then blocks future acquisition/commit.
8. Typed errors are `unknownLease`, `staleLease`, `doubleConsume`, `doubleRelease`, `epochMismatch`, `closed`, `teardown`, `inputConflict`, `invalidState`.

Ownership audit:

- Rust core owns canonical bytes, revision, projection epoch, parser/projection semantics, transactions, inverse edit data, and raw FFI object memory.
- FFI seam owns only explicit acquire/validate/consume/release operations and error codes; it does not own UI grouping or lifecycle policy.
- Adapter boundary owns lease identity/lifetime, typed errors, epoch/mutation validation, input conflict policy, callback drain, and teardown close-all.
- Controlled surface seam owns conversion of controlled edit/undo/redo/IME operations into invalidation events; it does not own canonical semantics or lease release.
- Surface/AppKit owns rendering, selection, IME callbacks, undo manager behavior, clipboard, accessibility, and platform conversion at the edge; it must not bypass the boundary to mutate core state.
- No production owner exists yet; production integration remains forbidden.

Known unowned/not-yet-owned paths: real production surface instrumentation, async callback source registration, undo grouping metadata integration with the real UndoManager, multi-document/window ownership, production accessibility lifecycle. These are blockers, not silent gaps.
