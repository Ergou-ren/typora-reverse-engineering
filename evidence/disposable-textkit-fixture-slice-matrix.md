# Disposable TextKit fixture exact slice matrix (phase159)

Exact slice only: disposable non-document TextKit stack behind fixture adapters, one plain ASCII transition, no IME/undo/document lifecycle/accessibility custom actions/production caller. Conditional GO remains suspended.

| row | active reads | callbacks | notifications | rollback/commit | result |
|---|---|---|---|---|---|
| success | mediated read remains complete-before `before`; hit read fail-closed `-1` | storage callback fires but processing is deferred until after commit | one queued notification flushes only after commit (`actualPosts=1`) | no rollback required | pass |
| abort | same active-read boundary | deferred processing observes restored before-state | queued notification discarded (`actualPosts=0`) | attributed storage exact rollback | pass |

Platform seam findings: `NSTextStorageDelegate` firing is synchronous and unavoidable, but processing can be deferred in this disposable fixture. Layout/input/accessibility/display/undo/lifecycle are outside this exact slice and remain excluded rather than proven. No production document/window/surface or production caller is connected.

## Dependency-injection hardening note

The probe was tightened so the disposable `NSTextStorage` is private to `DisposableTextKitFixtureAdapter`, has no escaping accessor, and fixture mutation/read/rollback occur only inside adapter-owned methods. The probe caller receives only serialized results. This addresses the shared mutable direct-storage-reference concern inside the exact slice; broader platform observer closure remains unproven.
