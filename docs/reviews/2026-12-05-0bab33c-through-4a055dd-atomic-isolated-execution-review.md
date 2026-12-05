# Review: observer/atomic isolated execution, phases 110–117

Reviewed commits: `0bab33c` through `4a055dd` (phases 110–117).
Review date: 2026-12-05.

## Scope

Covers observer suppression simulation, atomic execution feasibility decisions, disabled transition coordinator, layout/accessibility gating, precommit snapshots, isolated real commit execution, and post-commit validation.

## Overall verdict

This is a careful progression from simulation to a tightly isolated real mutation spike. The most important property is that the project did not overclaim: every phase distinguishes provider-mediated or isolated evidence from production/AT evidence.

Activation and production integration remain no-go. The isolated spike is useful feasibility evidence, not a production-ready atomic projection switch.

## Findings

### Observer suppression and feasibility (`0bab33c`, `871a6e0`)

The suppression simulation proves the desired observer contract in a model: observers see either complete before or complete after state, never mixed state. It also correctly identifies that real AppKit observers may fire synchronously and cannot be assumed suppressible.

The feasibility decision is appropriately narrow: conditional GO only for disabled isolated infrastructure, not production integration or activation.

### Disabled coordinator and version gating (`171d2f7`, `fb5b440`)

The DEBUG-only coordinator has no production call sites and performs preparation/validation without execution. The `NSTextStorage` callback evidence shows version-based deferral is possible for at least one callback family, but not suppression.

The layout/accessibility probe is crucial: synchronous reads cannot simply be deferred. Future atomic execution must either block external entry before mutation or serve coherent precommit snapshots. Callback deferral alone is insufficient.

### Precommit snapshot prototype (`ddef5a9`)

The immutable precommit snapshot design is the right mitigation for synchronous readers. Provider-mediated callers can receive complete before snapshots even while direct storage has changed, and release either complete after state or unchanged before state on success/failure.

The limitation is equally important: bypass callers are unprotected. This means the prototype does not yet establish production safety.

### Re-evaluation and isolated real execution (`0dd5a45`, `f82d90d`)

The conditional GO is justified only because the execution is isolated: DEBUG/compile-time gated, new surface/document instance, no user input/IME/paste/undo/external accessibility client, and rollback by destruction.

The isolated real transition is meaningful evidence. It shows a real storage/attribution mutation can be ordered with precommit snapshots and versioned callbacks such that provider-mediated reads do not observe partial state. It does not prove global observer suppression, production parity, or AT support.

### Post-commit validation (`4a055dd`)

Post-commit consistency evidence is strong for the isolated instance: visual storage, attribution, accessibility value/selectedRange/lineRange, layout height/geometry, caret/hit-testing, and tokens are coherent across LF/CRLF/Unicode success/reject/failure rows.

Remaining gaps are explicit and correct: accessibility posting, caret notification, and hit-testing invalidation beyond custom hooks are unverified.

## Cross-cutting concerns

1. The largest architectural risk is now caller mediation: AppKit has synchronous readers and callbacks that may bypass provider-mediated snapshots.
2. Isolated-instance success cannot be generalized to production until input, focus, undo, accessibility clients, and real surface lifecycle are included.
3. Notification posting is not evidence of actual assistive-technology receipt or correct user experience.
4. Future work should avoid widening activation scope before proving production integration in a disabled feature-flagged path.

## Recommendation

Proceed with phase 118 notification feasibility probe. After notification gaps are understood, the next review should focus on whether any production integration can be attempted behind a compile-time-disabled isolated path without violating the no-partial-state invariant.
