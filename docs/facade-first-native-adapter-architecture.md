# Facade-first native adapter architecture decision (phase152)

> **已被取代（2026-12-05）**：本文档属于"macOS 原生 + Rust 共享核心"路线，该路线已被 [ADR 0001](adr/0001-desktop-stack-and-product-direction.md) 取代，仅作为历史记录保留。

Status: architecture freeze only. The current controlled-harness atomic-transition retrofit is stopped. No production integration, activation, or conditional GO is implied.

## Ownership architecture

| concern | owner | rule |
|---|---|---|
| canonical model, projection epochs, mapping, leases | Rust core | only core advances epochs or validates leases |
| storage text mutation | adapter transaction facade | direct storage mutation outside facade forbidden |
| attribution projection | adapter transaction facade | applied inside one staged transaction bundle |
| selection state | adapter transaction facade | canonical↔visual remap and selection publication are facade-owned |
| layout/caret/hit reads | adapter read facade | reads are complete-before, complete-after, or fail closed |
| accessibility reads/actions | adapter read facade + action mediator | no direct mixed-state reads; custom actions enter input boundary |
| storage/layout callback processing | callback gate owned by facade | firing may occur, processing defers until commit/abort; suppression is not claimed |
| notifications | commit publisher inside facade | queued until full success; abort discards before first external post |
| input boundary/IME | input coordinator feeding facade | composition cannot cross epoch; cancel/fail closed |
| document lifecycle | document coordinator | open/save/revert/close serialize with transactions or block |

## Single mediated facade boundary

The facade is the only path that can begin, prepare, commit, or abort visual transitions. It stages storage/attribution/selection/layout consequences privately, exposes versioned snapshots for external reads, and publishes exactly one coherent after-state. During an active transaction every external read must be one of: complete-before snapshot, complete-after snapshot after commit, or explicit fail-closed. Unknown/unowned paths are violations, not neutral evidence.

## Harness vs production boundary

The current DEBUG harness is evidence scaffolding and must not become the production adapter. Its exact compare, mapping, lease, rollback, and mediation probes are reusable as tests. Its direct-access implementation is not reusable as architecture. The production adapter must be designed facade-first rather than retrofitted.

## Migration/reuse order

Reuse as evidence/tests: exact span attribution comparison, Unicode/grapheme boundary scans, mapping/selection/lease checks, rollback-state assertions, notification queue expectations.

Rewrite facade-first: storage mutation orchestration, attribution application, layout/caret/hit access, accessibility mediation, callback processing, notification publication, input-boundary coordination, document lifecycle serialization.

## First implementation slice recommendation

Create a non-production native adapter design skeleton with a `NativeTransitionFacade` protocol and a fixture-only implementation that cannot mutate real document storage: transaction begin/prepare/commit/abort states, versioned snapshot type, violation enum, notification queue, and unit tests proving fail-closed reads before any storage integration. Only after that ownership skeleton passes should real TextKit storage be connected behind the facade.
