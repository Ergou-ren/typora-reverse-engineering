# Runtime cache/invalidation observation matrix (phase201)

Fixture harness only. No positive accessibility value inquiry, production integration, activation, observer-closure claim, AT-support claim, or OS-level proof.

## Implementation

`FixtureReadFacade` now records append-only cache markers for write/read/commit/abort/invalidate with `(seq,epoch,transitionState,kind,valueClass)` and exports a redacted immutable artifact containing value hashes plus an artifact hash. The artifact feeds the existing cache/invalidation comparator. Disposable runtime host assembly is used for lifecycle context, but no positive runtime accessibility value inquiry is performed.

## Machine matrix

| row | result | evidence class |
|---|---|---|
| success lifecycle | write/read before, commit, invalidate, read after; comparator pass | fixture runtime lifecycle + comparator evidence |
| abort lifecycle | write/read before, abort, invalidate, original committed read; comparator pass | fixture runtime lifecycle + comparator evidence |
| stale cache hit | hard fail | comparator evidence |
| pre-commit leakage | hard fail | comparator evidence |
| post-abort stale value | hard fail | comparator evidence |
| missing invalidation | hard fail | comparator evidence |
| duplicate inconsistent values | hard fail | comparator evidence |
| unknown ordering/state | hard fail | comparator evidence |

## Limits

These markers are target-side fixture instrumentation, not proof of real AppKit cache behavior or OS mediation. They are not OS-level independent observation. Positive value inquiry remains no-go because runtime async observation, immutable full runbook, review approval, and stronger external observation remain missing. Conditional GO remains suspended.
