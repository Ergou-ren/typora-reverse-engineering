# Atomic execution implementation feasibility decision (phase111)

Decision: **conditional GO for disabled-by-default infrastructure only; NO-GO for real cross-model projection commit or activation.**

## Prerequisite status

| prerequisite | state | risk |
|---|---|---|
| projection controller | prototype skeleton | validates but commit always `-115` |
| transaction bundle validation | prototype complete | not yet a production transaction object |
| canonical/visual mapping | prototype exact/fail-closed | byte-level only; adapter integration still needed |
| UTF-16/grapheme conversion | narrow evidence done | real editing/accessibility integration untested |
| input boundary | runtime gate skeleton | not yet enforced by real commit controller |
| replacement plumbing | parallel object skeleton | still ordinary execution only |
| rendering observability | instrumented | measures legacy pipeline only |
| epoch/version tokens | instrumented | useful for comparison but no enforcement |
| observer suppression | simulation only | real AppKit suppression/version gating unknown |
| accessibility | implementation/API evidence only | real AT/user evidence missing |

## AppKit observer suppression feasibility

It is not yet proven that real AppKit `NSTextStorage`/layout/accessibility observers can be suppressed or deferred during a synchronous storage mutation. A plausible implementation technique is versioned reads plus explicit observer gate: observers receive callbacks but immediately compare a transaction generation/token and defer work until post-commit release. Whether this covers all AppKit/accessibility notification paths is unknown and requires a narrow spike. Therefore no design may claim full suppression yet.

## Allowed first implementation slice

Allowed, if disabled by default and behavior-preserving:

1. Implement a production-adjacent `ProjectionTransitionCoordinator` behind a compile-time/debug feature boundary.
2. It may prepare and validate complete transaction bundles, input-boundary state, observer version tokens, and rollback metadata.
3. It may instrument observer version comparison/gating as a narrow feasibility spike.
4. It must not switch visual projection, storage, attribution, accessibility, editing, or input behavior.
5. Rollback is removal/revert of the disabled coordinator; no runtime migration exists because no activation occurs.

Not allowed yet:

- real explicit-shadow storage/attribution commit
- user-visible feature flag or activation path
- cross-model runtime rollback
- structural replacement execution in paste/IME/typing
- claiming real AT or observer suppression support

## Minimum evidence gaps before real commit implementation

- machine proof that observer version gating covers storage/layout/accessibility callbacks without partial reads
- real AT/manual accessibility evidence plan or implementation
- integration of input boundary and replacement transaction object with the coordinator
- post-commit accessibility text/range validation
- production rendering parity tests against explicit-shadow output
