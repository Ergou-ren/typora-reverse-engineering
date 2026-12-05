# Shared-core ↔ macOS-native adapter synthesis (phases176–219)

> **已被取代（2026-12-05）**：本文档属于"macOS 原生 + Rust 共享核心"路线，该路线已被 [ADR 0001](adr/0001-desktop-stack-and-product-direction.md) 取代，仅作为历史记录保留。

This is the mainline transition note after the AX inquiry loop was closed. It converts runtime/facade evidence into adapter/protocol invariants without claiming production readiness.

## Evidence class boundary

The final one-value/one-target/one-run controlled execution passed unified artifact validation only as **cross-process corroboration plus fixture comparator evidence**. It does not prove OS-level accessibility mediation, real AppKit cache/async behavior, assistive-technology receipt, observer closure, production readiness, activation readiness, or atomic behavior. `conditional GO` remains suspended and production integration/activation remain no-go.

## Constraints that should become adapter/protocol invariants

| area | architecture consequence | implementation status |
|---|---|---|
| ownership | Storage, attribution, selection, layout, hit testing, accessibility, callbacks, notifications, input boundary, and document lifecycle need explicit owners; ambiguous provenance must fail closed. | become adapter object protocol and audit matrix |
| facade-first | Platform/native objects should be mediated through narrow facades rather than wrappers around incidental behavior. | become adapter boundary design; not production activation |
| read/write boundary | Canonical source and UTF-8 byte offsets stay in shared core; UTF-16/AppKit/grapheme conversion happens only at adapter edge. | already aligned with `CoreDocument`; enforce in protocol contract |
| projection epoch | Snapshot/intent leases must carry projection epoch; epoch advance invalidates stale snapshots/leases. | executable FFI evidence exists; contract fixture added in phase220 |
| input boundary | Pending IME/input cannot cross projection epoch; cancel/fail closed, never auto-commit after stale epoch. | contract fixture added; deeper native IME semantics remain adapter-owned/proven only for current spike matrix |
| callback deferral | Version deferral can order fixture callbacks but is not observer suppression or real AT behavior. | architectural warning/invariant, not proof |
| notification visibility | Notification/callback visibility is useful evidence but not real accessibility-delivery ordering. | platform-owned/unproven |
| cache/async uncertainty | Fixture cache/async comparators constrain desired sequencing but cannot prove real AppKit cache behavior. | platform-owned/unproven |
| accessibility provenance | Runtime-facing AX inquiries can be machine-attributed as `runtime-caller`; direct fixture calls must remain `fixture-api`; unknown provenance hard-fails. | protocol invariant and future diagnostics requirement |
| undo/lifecycle | Undo/redo/lifecycle must invalidate old leases/snapshots and must not double-own structural intent or resurrect stale input. | partially evidenced in spike; remains implementation contract rather than production proof |
| document lifecycle | Teardown must consume/revoke capabilities and make stale objects invalid. | contract fixture added; production lifecycle unproven |

## What remains platform-owned or unproven

- Real AppKit accessibility cache mutation/invalidation and async delivery ordering.
- Real assistive-technology receipt and behavior across diverse clients.
- Observer closure/suppression as an architecture property.
- Production activation, structural replacement, mixed tree planning, and table/UI expansion.
- Cross-process direct object references, which remain platform-inexpressible for this fixture.
- End-to-end native IME edge behavior beyond the existing controlled spike matrix.
- Production undo grouping/coalescing/selection restoration policy.

## Selected next mainline slice

**Shared-core ↔ macOS adapter boundary object contract for projection epoch, input, undo, and lifecycle.** This slice is highest value because it turns the validated facade/epoch/fail-closed conclusions into implementation shape without production activation or further AX inquiry.

Exact implementation plan:

1. Keep canonical source, edit inverse transactions, projection, and UTF-8 range semantics in Rust core.
2. Define the macOS adapter boundary as lease-oriented objects: projection snapshot, input/IME pending intent, undo transaction intent, and document lifecycle owner.
3. Require every lease/snapshot to carry projection epoch and fail closed on stale epoch, unknown provenance, repeated consumption, close, or teardown.
4. Route AppKit UTF-16/IME/selection conversion at the adapter edge only; never expose platform text positions to core.
5. Keep protocol/fixture skeleton non-production until reviewer approves a separately scoped migration slice.

## Phase220 skeleton

`AdapterBoundaryContracts.swift` adds a non-production executable fixture for epoch lease invalidation, one-shot input consumption, fail-closed teardown, and unknown-lease hard-fail. Phase221 adds `ConcreteAdapterBoundary.swift`, which wraps controlled `CoreDocument`/FFI snapshot and intent leases with acquire/validate/consume/release ownership and mutation propagation across edit/undo/redo/input cancellation. The custom probe matrix proves the skeleton semantics without touching production call sites or executing accessibility positive inquiry. These are protocol fixtures, not replacement adapters.

## Next-stage recommendation

Harden the controlled concrete wrappers into a narrower reviewed protocol: real input/IME callback-driven seam integration rather than manual seam invalidation, undo grouping/coalescing semantics, deterministic teardown release ownership, and fixture tests that exercise more surface ordering combinations without production activation. Do not integrate into the production editing path until independently reviewed.
