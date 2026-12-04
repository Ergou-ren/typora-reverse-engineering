# Runtime-facing accessibility caller provenance matrix (phase171)

Scope: inventory/design freeze only. No real accessibility runtime connection, production integration, activation, observer-closure claim, or AT-support claim. `productionCallSites=0`; conditional GO remains suspended.

## Runtime-facing chain inventory

| chain position | provenance / owner | allowed reference ownership | allowed call direction | violation / unknown-path rule | current evidence |
|---|---|---|---|---|---|
| AppKit runtime / AT inquiry | platform-owned; timing, threading, reentrancy, caching, and inquiry identity are not adapter-owned | none; runtime must never receive direct storage/layout/container references | runtime may invoke only a runtime-facing accessibility adapter object | unknown inquiry path or direct platform object exposure is fail-closed violation | no runtime connection evidence |
| runtime-facing accessibility adapter object | must be facade/accessibility-mediator-owned; **currently absent** | may hold only shim/protocol reference; no storage/layout/container or facade internal state | adapter/caller → shim only | direct reference, mutation method, or facade internals exposure is violation | hard blocker: no NSObject/NSAccessibility-compatible object connected to hierarchy |
| disposable fixture shim caller | fixture-owned experimental object | holds only `FixtureReadShim`; machine Mirror inventory shows no platform object reference | caller → shim read methods only | any direct read/write/bypass is violation | proven fixture-only, not runtime-facing |
| fixture read shim | fixture adapter boundary object | holds only `VersionedReadFacade` protocol implementation; no storage/layout/container references | shim → facade protocol only | direct platform reads or deciding before/after itself are violations | proven fixture-only |
| versioned read facade | read-semantics owner | owns snapshot scalar state and complete-before/complete-after/fail-closed decisions | facade exposes reads; no reverse call into caller/runtime | mixed reads or non-fail-closed active hit/layout reads are violations | protocol/DI and violating injection proven |
| disposable TextKit fixture adapter | platform-object owner | privately owns storage/layout/container/delegate and read facade; no escaping accessor | adapter drives mutation/rollback; external callers must not touch objects | escaping reference or helper bypass is violation | fixture-only ownership evidence exists |
| storage/layout/container | platform objects owned privately by adapter, but their internals remain platform-owned | no external owner/caller may hold them | adapter-owned methods only | unowned access/timing/reentrancy is violation or hard blocker | direct access absent in fixture; runtime closure unproven |

## Can the existing shim/caller chain be adopted by AppKit?

**No, not as currently implemented.** Exact hard blockers:

1. the fixture caller is a DEBUG-only plain Swift class, not an accessibility object AppKit can inquire through the accessibility hierarchy;
2. it is not connected to any window/view/accessibility parent-child tree and has no runtime identity, frame, role, children, or lifecycle ownership suitable for AppKit inquiries;
3. no accessibility attributes/actions/calling convention have been inventory-mapped or provenance-classified;
4. AppKit inquiry timing/threading/reentrancy/caching behavior is platform-owned and unmeasured;
5. no proof exists that AppKit would route all reads through the shim rather than touching the real view/storage/layout objects directly;
6. AT inquiry/receipt cannot be inferred from API-level fixture calls.

A future runtime-facing object could adopt the shim/protocol only if it is a facade-owned accessibility adapter object (for example a deliberately designed `NSAccessibilityElement`/view-level adapter), holds no direct platform object references, is inserted into the accessibility hierarchy in a disposable probe, and all runtime inquiries are machine-proven to route through it. That is a separate experiment and is not authorized here.

## Design constraints carried forward

- AT receipt/interception remains unprovable from controlled invocation evidence.
- Observer closure remains unproven; unknown paths fail closed.
- Layout timing/internal processing and notification delivery remain hard blockers.
- IME/undo/document lifecycle/custom accessibility/display/focus/selection remain excluded.
- Conditional GO remains suspended; production integration and activation remain no-go.
