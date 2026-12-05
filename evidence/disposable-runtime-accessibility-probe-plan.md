# Disposable runtime accessibility probe plan / teardown / inquiry logging design (phase173)

Scope: probe plan/design freeze only. No runtime connection implementation, production integration, activation, observer-closure claim, or AT-support claim. `productionCallSites=0`; conditional GO remains suspended.

## Probe purpose

The future disposable probe may measure only runtime-seam behavior:

- whether AppKit routes accessibility inquiries to the facade-owned host/adapter rather than real view/storage/layout internals;
- inquiry timing, ordering, thread affinity, reentrancy, caching, and invalidation behavior;
- unsupported attribute/action behavior;
- notification invocation/delivery-side observation where measurable;
- display/focus interactions with the disposable accessibility hierarchy.

It cannot prove actual AT receipt/interpretation, exhaustive observer closure, production safety, or activation readiness.

## Disposable object graph

1. One disposable `NSWindow` or offscreen host window, created only for the probe and never attached to production document/window infrastructure.
2. One facade-owned host `NSView` inserted into that window/view hierarchy.
3. One accessibility adapter proxy child, parented to the host, holding only shim/protocol references.
4. One fixture `VersionedReadFacade` behind the shim.
5. No direct storage/layout/container references in host/adapter. If the probe needs TextKit objects to compare behavior, they remain private to a separate fixture adapter and are never exposed to the accessibility chain.
6. Teardown invalidates adapter identity, removes host from hierarchy, closes/releases window, clears probe log ownership, and verifies no lingering reference can perform post-teardown reads.

## Probe scenarios

| scenario | purpose | expected evidence |
|---|---|---|
| static hierarchy inquiry | verify parent/child/role/frame routing | inquiry rows show adapter entry points only |
| value inquiry before mutation | verify baseline routing | complete committed value via shim→facade |
| active transition inquiry | verify complete-before/fail-closed behavior under runtime inquiry timing | no mixed text/layout value observed |
| post-commit inquiry | verify complete-after visibility only after commit | no after value before commit boundary |
| abort inquiry | verify original committed state after abort | no staged value leakage |
| unsupported attribute inquiry | classify AppKit behavior for excluded attributes/actions | unsupported rows logged, no silent mutation/direct fallback |
| invalidation/re-inquiry | observe caching and invalidation ordering | cache behavior explicitly recorded, not assumed |
| focus/display interaction | observe whether display/focus causes extra inquiries or bypass | all entries classified by provenance |
| notification scenario | compare logical post, platform invocation, and observable runtime inquiry response | no AT receipt claim |
| teardown/post-teardown inquiry | verify stale objects fail closed | no post-teardown read success |

## Exact logging schema

One newline-delimited row per event. Required fields, in stable order:

```text
probeEvent=<schema-version> seq=<monotonic-int> scenario=<scenario-name> provenance=<runtime|host|adapter|shim|facade|fixture|platform|unknown> entry=<attribute-or-action-or-callback-name> thread=<main|nonmain|unknown> epoch=<int> transitionState=<idle|preparing|committed|aborted> reentrant=<true|false> result=<value-class|fail-closed|unsupported|violation> valueHash=<stable-nonsecret-hash-or-none> directRef=<true|false|unknown> platformOwned=<true|false> notes=<pipe-safe-token-list>
```

Rules:

- `seq` is monotonic within probe execution.
- `valueHash` may classify equality/ordering without logging user content.
- `provenance=unknown` is always a hard failure.
- `directRef=true` or `directRef=unknown` on host/adapter/shim paths is a hard failure.
- `platformOwned=true` is informational for timing/caching but cannot be treated as adapter-controlled behavior.
- rows must distinguish invocation of an API from observed downstream delivery/receipt.

## Attribute/action invocation matrix

| entry | minimal probe behavior |
|---|---|
| role/parent/children/frame/label/static metadata | allowed static/host-owned responses |
| value/text content | allowed only adapter→shim→facade |
| selected text / insertion point / ranges / line indices | unsupported/excluded |
| custom mutation/editing/selection actions | unsupported/fail-closed |
| hit testing / layout-derived geometry | excluded unless separately contracted and fail-closed during active transition |
| lifecycle/focus/display side effects | logged only; no ownership claim |

## Hard-fail conditions

Stop and hard-fail the probe if any occur:

1. unknown/unowned inquiry path appears;
2. host/adapter/shim/facade holds or exposes direct storage/layout/container references;
3. any runtime inquiry bypasses the adapter to real platform internals;
4. mixed/partial transition state becomes visible;
5. active hit/layout/range inquiry cannot fail closed;
6. unsupported action mutates state or triggers hidden default behavior;
7. post-commit data appears before commit or staged data survives abort;
8. teardown leaves a callable stale adapter/shim/facade path;
9. runtime behavior requires callback suppression rather than owned/deferred processing;
10. ordering/thread/reentrancy behavior makes correctness nondeterministic;
11. evidence would need to infer AT receipt or observer closure from controlled API invocation.

## Teardown requirements

- invalidate adapter identity and shim references where possible;
- remove host from accessibility/view hierarchy;
- close disposable window and release ownership graph;
- verify post-teardown invocation fail-closed/violation;
- flush immutable probe log before process exit;
- record whether platform caching retains stale data after teardown; retention is evidence of platform behavior, not adapter state.

## Explicit non-goals

No production integration, no activation, no structural replacement, no real AT-support claim, no observer-closure claim, no reference links/images or mixed tree planner work, and no expansion to IME/undo/lifecycle/custom accessibility actions.
