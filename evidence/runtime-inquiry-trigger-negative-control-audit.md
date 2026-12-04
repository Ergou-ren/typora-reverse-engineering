# Independent runtime-facing inquiry trigger and negative-control harness audit (phase179)

Scope: design/audit only. No runtime inquiry loop execution, production integration, activation, observer-closure claim, or AT-support claim. `productionCallSites=0`; conditional GO remains suspended.

## Independent trigger design requirements

A valid runtime-facing trigger must originate outside the fixture implementation path. The intended design is a separate controlled probe driver using the macOS accessibility client surface against the disposable host hierarchy, not direct `proxy.accessibilityValue()` or host method invocation. Direct method calls remain `fixture-api` regardless of which object they touch.

Minimum trigger properties:

1. trigger identity independent from fixture helper call stack;
2. target identity resolved through the accessibility hierarchy, not by holding the proxy object directly;
3. probe process/window disposable and torn down after execution;
4. accessibility permission/trust state explicitly captured;
5. if trigger source cannot be proven independently, provenance is `unknown` and execution hard-fails.

## Negative-control execution harness

Required controls before any positive runtime row is accepted:

| control | expected result |
|---|---|
| direct fixture method invocation | labeled `fixture-api`; never accepted as runtime evidence |
| bypass proxy / query real underlying object | detected as direct/bypass violation |
| target lookup outside disposable host | hard fail |
| unknown trigger provenance | hard fail |
| unsupported attribute/action | fail-closed, no mutation |
| stale post-teardown target | invalid/fail-closed |
| mixed transition value | hard fail |

## Cache/invalidation observation expectations

The probe must record baseline inquiry, mutation epoch, commit/abort boundary, invalidation/posting attempt if any, and subsequent inquiry sequence. It may compare hashes/order but must not assume invalidation caused requery. Platform caching behavior is platform-owned evidence only. Stale cache visibility is not automatically a correctness failure if platform-owned, but any adapter-owned stale mutable cache is a hard failure.

## Async ordering tolerance expectations

Duplicate inquiries, missing optional inquiries, display/focus-triggered extra inquiries, and platform batching are tolerable only if they do not expose mixed state and can be ordered relative to commit/abort using epoch/state fields. Correctness-relevant nondeterminism, inability to order before/after commit, cross-thread reentrancy ambiguity, or teardown ambiguity is hard-fail.

## Execution verdict

**No: runtime inquiry execution is still not open.** Exact blockers:

1. independent accessibility-client trigger harness is designed but not implemented;
2. disposable host window/view hierarchy assembly for external lookup is not implemented;
3. negative bypass control using a real underlying object is not implemented;
4. accessibility permission/trust capture is not implemented;
5. cache/invalidation sequencing and async ordering comparator are not implemented;
6. current instrumentation can label direct fixture calls correctly but cannot yet prove independent runtime provenance.

AT receipt, observer closure, production safety, and activation remain unprovable and no-go. Conditional GO remains suspended.
