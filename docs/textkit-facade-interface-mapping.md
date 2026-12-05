# Facade-first TextKit adapter interface mapping (phase155)

> **已被取代（2026-12-05）**：本文档属于"macOS 原生 + Rust 共享核心"路线，该路线已被 [ADR 0001](adr/0001-desktop-stack-and-product-direction.md) 取代，仅作为历史记录保留。

Design freeze only. No integration, real storage mutation, activation, or conditional GO.

| AppKit/TextKit entry | disposition | facade-first owner / reason |
|---|---|---|
| `NSTextStorage` mutation | replace behind adapter object | `NativeTextStorageAdapter` owned by transaction facade; direct mutation forbidden |
| `NSTextStorageDelegate` firing | uncontrollable firing; wrap processing | `CallbackGate` records firing, defers processing; never claims suppression |
| `NSLayoutManager` layout queries | replace behind read facade | `VersionedLayoutReadModel`; direct mixed-layout queries forbidden |
| `NSLayoutManagerDelegate` | wrap/delegate owner | callback processing deferred or fail-closed |
| `NSTextContainer` geometry | wrap inside layout read model | no external direct ownership |
| custom `NSView` rendering/hit testing | replace with facade-first view adapter | hit tests consult versioned layout snapshots or fail closed |
| accessibility value/selection/line/custom reads | replace/wrap mediated facade | complete-before/complete-after/fail-closed only |
| accessibility custom actions | replace with mediator entry | actions become versioned input intents, never direct mutations |
| `NSTextInputClient` typing/paste/IME | replace with input coordinator | finalize/cancel before epoch transitions; no cross-epoch composition |
| undo manager | wrap transaction boundary | undo intents enter canonical transaction planner and facade |
| display invalidation | wrap commit publisher | invalidate only after complete-after state is visible |
| accessibility notifications | replace with commit publisher | queue until commit; abort discards before first external post |
| document open/save/revert/close | lifecycle coordinator | serialize with transactions or block/fail closed |

## Entries that cannot be mere wrappers

`NSTextStorage` mutation, hit testing, accessibility custom actions, input client composition, and notification publication cannot be safely retrofitted as wrappers around the old harness because direct paths remain semantically visible. They must be facade-first adapter objects with ownership boundaries from the start.

## Implementation-order plan

1. fixture-only ownership protocols and state machine contract (done);
2. adapter object model design skeleton: `NativeTextStorageAdapter`, `VersionedLayoutReadModel`, `InputCoordinator`, `CallbackGate`, `CommitPublisher`, `LifecycleCoordinator`;
3. fixture integration tests across those objects without TextKit;
4. only then connect a disposable TextKit fixture behind the adapters;
5. independent observer-closure audit before any controlled transition spike is reconsidered.

## Risks

- AppKit callback firing is uncontrollable; only processing can be deferred.
- Accessibility and hit testing have many entry points; missing one is an atomicity violation.
- IME composition crosses platform callbacks and cannot be hidden by superficial wrappers.
- Treating the old probe harness as production architecture would repeat the retrofit failure.
