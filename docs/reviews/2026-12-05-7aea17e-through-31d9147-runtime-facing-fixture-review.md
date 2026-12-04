# Consolidated review: runtime-facing facade fixture line, phases 160–175

Reviewed commits: `7aea17e` through `31d9147` (phases 160–175).
Review date: 2026-12-05.

Evidence considered:

- `evidence/disposable-textkit-fixture-audit-matrix.md`
- `evidence/read-facade-interface-matrix.md`
- `evidence/read-facade-boundary-audit-matrix.md`
- `evidence/versioned-read-facade-di-matrix.md`
- `evidence/fixture-read-shim-delegation-matrix.md`
- `evidence/shim-caller-prerequisite-matrix.md`
- `evidence/disposable-accessibility-shim-caller-matrix.md`
- `evidence/notification-publisher-boundary-matrix.md`
- `evidence/layout-callback-ownership-seam-matrix.md`
- `evidence/facade-first-runtime-seam-requirements.md`
- `evidence/runtime-seam-gap-triage.md`
- `evidence/accessibility-caller-provenance-matrix.md`
- `evidence/runtime-accessibility-adapter-contract.md`
- `evidence/disposable-runtime-accessibility-probe-plan.md`
- `evidence/inquiry-logging-schema-matrix.md`
- `evidence/runtime-host-adapter-prerequisites-matrix.md`

## Overall verdict

This is a coherent and disciplined evidence line. The project correctly moved away from retrofitting the old harness and is now building a facade-first ownership model piece by piece. The central positive pattern is consistent: ownership, delegation, dependency injection, violation detection, redacted machine-readable evidence, and explicit separation of controllable adapter behavior from platform-owned behavior.

The central negative conclusion is equally important: none of this yet proves runtime observer closure, real accessibility behavior, platform-visible notification delivery, atomic layout behavior, production integration, or activation readiness.

## What is now credible inside fixture boundaries

Within their narrow fixture scopes, the evidence supports:

- adapter-private storage ownership in the disposable TextKit slice;
- separation of storage callback firing from deferred processing;
- fixture read-facade dispatch rather than test-side conditionals;
- protocol/DI replaceability for `VersionedReadFacade`;
- shim delegation without direct storage/layout references;
- a narrow accessibility shim caller that only holds shim/protocol references;
- explicit distinction among logical queued posts, platform-visible post invocation, and AT receipt;
- layout callback firing/processing separation in fixture semantics;
- a frozen runtime accessibility adapter contract based on a facade-owned host view and proxy child;
- machine-parseable inquiry logging with redaction and provenance classification.

## What remains hard blocked or unproven

The evidence correctly refuses to claim:

- real AppKit accessibility runtime interception or AT inquiry/receipt;
- observer closure;
- production atomic transition semantics;
- control over AppKit layout timing/internal processing;
- platform-visible notification delivery/observer behavior;
- IME, undo, lifecycle, custom accessibility actions, focus, selection, or display-loop correctness;
- production integration or activation readiness.

These are not minor leftovers. They are the difference between fixture architecture evidence and platform correctness evidence.

## Important architectural conclusions

1. Existing plain fixture shim/caller objects cannot be adopted by AppKit as-is because they are not runtime accessibility objects in a hierarchy.
2. Runtime-facing accessibility requires a facade-owned adapter object/proxy with explicit identity, frame, role, parent/children, lifetime, and fail-closed unsupported surface.
3. The only acceptable direction is runtime/AppKit inquiry → adapter object → shim → versioned read facade. Direct access to storage/layout/container/facade internals is an architectural violation.
4. Runtime probes must distinguish API-invoked fixture evidence from actual runtime caller evidence. Confusing those would recreate earlier false-positive problems.
5. Partial visible notification posts cannot be rolled back; they must be prevented by commit-only publication, or they remain hard blockers.

## Assessment of the current plan

The decision to implement a narrowly scoped disposable runtime-facing host/adapter object graph is reasonable because prerequisites are now explicit: reference inventory, hierarchy contract, unsupported-entry rules, teardown ownership, and machine-auditable logging all exist.

However, even a successful object graph will still be controlled-construction evidence only. The next meaningful evidence jump will be actual AppKit inquiry routing/timing/reentrancy/caching behavior, and that must not be conflated with AT receipt or observer closure.

## Recommendation

Proceed with phase 176 only as a controlled construction/access object-graph slice. Require Mirror/reference inventory and negative-path probes. Do not enter the real runtime inquiry loop until the object graph and teardown/ownership behavior are independently audited.
