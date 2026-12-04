# Runtime seam gap triage and implementation-order freeze (phase170)

Scope: triage/order freeze only. This does not lower any requirement in `evidence/facade-first-runtime-seam-requirements.md`; no runtime connection, production integration, activation, observer-closure claim, or AT-support claim. `productionCallSites=0`; conditional GO remains suspended.

## Gap triage

| blocker / gap | classification | rationale | allowed next evidence |
|---|---|---|---|
| direct storage/layout/container references escaping adapters | **eliminable by adapter object replacement** | ownership can be enforced through private references, protocol boundaries, and no escaping accessors | continue source/runtime reference inventories and negative-compile/probe evidence |
| read facade/shim/caller chain not used by real runtime callers | **needs platform experiment validation** | fixture DI proves semantics, not AppKit caller adoption; interception/adoption must be observed | disposable runtime-facing shim experiment only after caller provenance design is frozen |
| storage callback processing discipline | **partially eliminable by adapter replacement; firing timing remains platform-owned** | processing can be gated, but AppKit chooses callback delivery timing | fixture timing matrix plus runtime callback provenance experiment; never claim suppression |
| asynchronous layout timing and AppKit-internal layout processing | **non-bypassable architectural constraint for stock TextKit path** | platform-internal layout work cannot be made transactional by wrapper/facade code; replacing the whole layout engine may change the constraint but is unproven and large-scope | either explicit exclusion/fail-closed design or a separate full layout-engine replacement feasibility study; no production claim meanwhile |
| partial platform-visible notification posts | **non-bypassable architectural constraint** | individual accessibility notifications cannot be transactionally rolled back once posted | design must minimize/serialize posts or accept hard failure; measure invocation order only, never infer AT receipt |
| real `NSAccessibility.post` delivery / observer installation | **needs platform experiment validation** | invocation is observable but delivery/observer registration are runtime properties | controlled runtime probe with real observer evidence, still not AT receipt |
| AT receipt/consumption | **non-bypassable external behavior** | assistive technology behavior is external and cannot be owned or made atomic by the editor | optional black-box measurement only; never a correctness prerequisite claim unless independently evidenced |
| observer closure | **non-bypassable evidentiary constraint** | closure is an exhaustive negative property; adapters cannot prove it by isolated success | path inventory, dynamic tracing, adversarial probes, explicit exclusions; unknown paths fail closed |
| IME/input-client boundary | **needs platform experiment validation; likely partially adapter-replaceable** | input coordination can be owned, but platform input timing and composition callbacks require runtime evidence | disposable input-client seam matrix after lifecycle/read seams stabilize |
| undo manager integration | **needs platform experiment validation; partially adapter-replaceable** | undo grouping can be owned, but platform undo registration side effects need evidence | fixture boundary first, then disposable runtime probe |
| document lifecycle/save/revert/close during transitions | **needs platform experiment validation; partially adapter-replaceable** | lifecycle ownership can be modeled, but real document/window callbacks are platform-driven | fixture contract expansion before any runtime connection |
| custom accessibility actions | **needs platform experiment validation; partially adapter-replaceable** | custom action entry points can be adapter-owned, but runtime invocation semantics must be proven | explicit design/matrix; currently excluded |
| display invalidation/focus/selection interplay | **temporarily unknown** | not yet inventoried deeply enough to classify | inventory first; unknown means fail-closed |

## Frozen implementation order

1. **Inventory before implementation**: for each seam, enumerate caller provenance, callback timing, mutation/read/write paths, platform-owned internals, and unknown paths.
2. **Fixture ownership before runtime probes**: implement the narrowest fixture contract that can express violations and fail-closed behavior.
3. **Negative evidence before positive evidence**: prove direct/unowned paths are violations or impossible before recording any positive success row.
4. **Single-seam disposable runtime probes only after prerequisites**: no combined runtime integration; each probe must isolate one seam and record platform-owned effects separately.
5. **Cross-seam interaction only after single-seam evidence**: IME×layout×notification×lifecycle interactions are out of scope until their individual seams have evidence.
6. **No production call sites at any stage** until conditional GO is separately reinstated by review; it is currently suspended and must not be restored.

## Stop conditions

Stop immediately and hard-fail the seam if any of the following occurs:

- unknown/unowned read, mutation, callback processing, notification, layout, input, or lifecycle path is discovered;
- direct storage/layout/container reference escapes an adapter;
- partial visible platform state can be produced during active transition or failed commit;
- asynchronous platform behavior makes ordering indistinguishable or non-deterministic in a way that affects correctness;
- evidence requires suppressing platform callbacks rather than owning/deferring processing;
- AT receipt, observer closure, production readiness, or activation would need to be inferred from fixture-only success;
- a proposed solution requires wrapper retrofit around the old harness rather than facade-first adapter ownership.

## Decision

The next implementation-worthy seam is **not** a runtime connection. It is a caller-provenance inventory/design freeze for runtime-facing accessibility entry points, because real caller adoption is still unknown and is a prerequisite for evaluating whether the existing shim/caller chain can ever be used by AppKit.
