# Runtime-facing accessibility adapter object exact minimal design contract (phase172)

Scope: design contract only. No real runtime connection, production integration, activation, observer-closure claim, or AT-support claim. `productionCallSites=0`; conditional GO remains suspended.

## Frozen object model

### Host container

A future disposable runtime probe needs a facade-owned host `NSView` whose only accessibility role is to control provenance. It must expose exactly one accessibility child: the adapter object. It must not expose storage, layout manager, text container, facade internals, mutation methods, or unmanaged accessibility children.

### Adapter object type

The minimal adapter object should be an `NSAccessibilityElement`-style accessibility proxy object owned by the accessibility mediator/facade, parented to the disposable host. It must hold only the read shim/protocol reference. This choice keeps the first runtime probe narrow. It does **not** solve eventual production editor-surface integration; that remains a separate design.

## Identity and hierarchy contract

| property | frozen rule |
|---|---|
| runtime identity | stable for one fixture epoch; object identity is discarded rather than mutated across structural ownership changes |
| parent | exactly the facade-owned disposable host; no alternate parent |
| children | empty in the minimal slice; no text-range child tree |
| frame | static or host-provided disposable frame; must never query layout while transition active |
| role | fixed text-oriented role for probe only; no claim of production accessibility completeness |
| lifetime | created for probe, owned by mediator/host, invalidated on teardown; no global registration |
| epoch behavior | epoch transition invalidates outstanding assumptions; adapter cannot independently decide before/after |

## Attributes inventory

| attribute / entry | minimal slice status | owner/source |
|---|---|---|
| role | static design value | adapter contract |
| parent | host reference only | mediator-owned hierarchy |
| children | empty array | adapter contract |
| frame | static/host-provided, transition-independent | host/adapter contract |
| value/text content | shim → facade only | read facade |
| label/description | static probe metadata only | adapter contract |
| selected text / insertion point / visible range / line/range attributes | excluded | requires separate input/selection/layout evidence |
| custom actions | excluded | requires separate action mutation contract |

## Actions inventory

No mutation or custom accessibility actions are in the minimal slice. Any action invocation is unsupported/fail-closed. Editing, selection, undo, IME, and lifecycle actions require separate contracts and must not be silently exposed by AppKit defaults.

## Threading, reentrancy, and caching fail-closed rules

1. Adapter assumes main-thread-only access for the minimal probe; unexpected thread/context is a hard violation unless runtime evidence proves a safe rule.
2. Reentrant inquiry while a facade read is in progress is fail-closed or returns the documented complete-before snapshot only if the facade already guarantees that state; it must never inspect partially mutated layout/storage.
3. Adapter stores no independently cached text/layout values. Snapshot semantics remain facade-owned.
4. AppKit/AT inquiry timing, ordering, caching, batching, reentrancy, and thread affinity are platform-owned. The design must record them, not claim control.
5. Any inquiry path not listed in the inventory is unsupported/fail-closed until inventoried.
6. If the host or runtime can bypass the adapter and inquire the real view/storage/layout directly, the probe is a hard failure.

## Sole allowed call direction

`AppKit runtime inquiry → facade-owned host/adapter object → shim → VersionedReadFacade`

Forbidden directions and references:

- adapter/host → storage/layout/container;
- adapter/host → facade internal state or mutation methods;
- shim/facade → runtime/caller/AT object;
- test helper → direct storage/layout/facade internals;
- platform object → unowned model mutation or direct post.

## Evidence split

Design/fixture-verifiable without runtime connection:

- object ownership graph and Mirror/source reference inventory;
- compile-time absence of direct storage/layout/container references;
- shim delegation-only behavior;
- violating facade injection detection;
- static attributes/actions inventory conformance;
- fail-closed branch logic using injected facade states.

Requires disposable runtime probe before any further claim:

- AppKit actually routes inquiries to host/adapter rather than real view internals;
- inquiry timing/order/thread/reentrancy behavior;
- platform caching/invalidation behavior;
- whether unsupported attributes/actions are bypassed or synthesized by AppKit;
- notification delivery/observer installation behavior;
- display/focus interactions with accessibility hierarchy.

Cannot be proven even by controlled runtime probe alone:

- exhaustive observer closure;
- actual AT interpretation/receipt across assistive technologies;
- production safety or activation readiness.

## Decision gate for the next slice

A runtime probe may be designed only after a probe plan names the exact host, parent-child wiring, static metadata, unsupported-attribute behavior, inquiry logging method, fail-closed behavior, and teardown. It must remain disposable and non-production. Any inability to prevent direct real-view/platform-object inquiry is a hard blocker, not a caveat.
