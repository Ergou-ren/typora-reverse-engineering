# Facade-first implementation plan and dependency map (phase158)

> **已被取代（2026-12-05）**：本文档属于"macOS 原生 + Rust 共享核心"路线，该路线已被 [ADR 0001](adr/0001-desktop-stack-and-product-direction.md) 取代，仅作为历史记录保留。

Design freeze only. No TextKit/AppKit connection, integration, activation, or conditional GO.

## Dependency and call-direction map

`NativeTransitionFacade` owns transaction state and may call: `NativeTextStorageAdapter`, `VersionedLayoutReadModel`, `CallbackGate`, `CommitPublisher`.

`InputCoordinator` may submit finalized/cancelled input intents to `NativeTransitionFacade`; it must never mutate storage directly. `DocumentLifecycleCoordinator` may serialize/block lifecycle operations around facade state. `AccessibilityMediator` may query `VersionedLayoutReadModel` snapshots and submit custom actions through `InputCoordinator`. `CommitPublisher` is the only object allowed to emit notifications/display invalidation after commit.

Forbidden directions: adapters must not call each other directly; read models must not mutate; callbacks must not process synchronously into model state; input/accessibility/lifecycle must not bypass the facade; notifications must not be posted by any object except `CommitPublisher`.

## Initialization order

1. immutable core/document reference and epoch snapshot type;
2. transaction state machine;
3. storage adapter fixture interface;
4. versioned layout/read snapshot model;
5. callback gate;
6. commit publisher;
7. input coordinator;
8. accessibility mediator;
9. lifecycle coordinator;
10. only after fixture tests pass, disposable TextKit fixture bindings.

## Prerequisites before disposable TextKit fixture

- fixture state machine and adverse interleavings green;
- object ownership/violation matrix green;
- explicit dependency injection with no shared mutable direct storage reference outside adapters;
- violation enum covers unknown path, unowned mutation/read, mixed read, active callback processing, early notification, cross-epoch input, lifecycle race;
- rollback/commit snapshot semantics exact;
- audit checklist exists for every platform entry point.

## Highest-risk platform seams

`NSTextStorageDelegate` synchronous firing; `NSLayoutManagerDelegate` asynchronous/layout timing; `NSTextInputClient` IME composition; accessibility runtime reads/custom actions; display loop invalidation; undo manager grouping; document open/save/revert/close lifecycle.

## First disposable TextKit fixture slice (not implemented)

Create a disposable, non-document TextKit stack behind adapters only. Implement one plain ASCII transition with no IME, no undo, no document lifecycle, no accessibility custom actions, and no production caller. Required proof: active mediated reads complete-before/fail-closed, callback processing deferred, notification flush only after commit, abort discards queued posts, rollback exact. Anything outside that slice must be fail-closed/excluded.

## Evidence reuse

Reuse fixture contracts, exact span/mapping/selection/lease/rollback assertions, Unicode/grapheme scans. Redo all observer closure, callback timing, notification, hit/layout/accessibility evidence in the facade-first fixture; old harness results are not transferable as architecture proof.
