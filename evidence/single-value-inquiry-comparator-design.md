# Single-value inquiry comparator harness design (phase193)

Design only. No value inquiry execution, production integration, activation, observer-closure claim, or AT-support claim. `productionCallSites=0`; conditional GO remains suspended.

## Exact sequence

1. create disposable assembly/facade epoch and issue single-use capability;
2. validate independent lookup: distinct helper pid, permission state, exact runHash/epoch metadata, capability binding hash, exactly one target, explicit AX error taxonomy;
3. record pre-inquiry target-side log cursor and facade state;
4. helper performs at most one `value` attribute request in a future execution slice;
5. target-side instrumentation records entry, seq/timestamp, thread, reentrancy, epoch/transition state, result/hash, and provenance;
6. parent records commit/abort boundary with immutable sequence numbers;
7. post-boundary response/log ordering is compared using hashes/classes only, never raw canonical text;
8. teardown invalidates target and post-teardown access must fail.

## Required fields

`independentPid`, `permissionState`, `runHash`, `epoch`, `capabilityBindingHash`, `duplicateCount`, `provenance`, `errorClass`, `seq`, `timestamp`, `thread`, `reentrant`, `transitionState`, `requestedAttribute`, `responseHash`, `resultClass`, `targetLogCursor`, `cacheMarker`, `invalidationMarker`, `commitSeq`, `abortSeq`, `teardownState`.

## Expected rows

| row | expected comparator result |
|---|---|
| success active inquiry | before commit: complete-before or fail-closed; after commit: complete-after only |
| abort | active staged value never visible; after abort original committed hash only |
| failure-before-commit | zero visible post-commit value; no partial staged leakage |
| mid-failure after partial platform effect | unrollbackable hard blocker, not success |
| unsupported attribute/action | fail-closed/violation, no mutation |
| stale post-teardown | invalid/hard fail |
| wrong epoch/capability/runHash | reject before inquiry |
| duplicate target | hard fail before inquiry |
| unknown provenance | hard fail |
| async duplicate inquiries | acceptable only if ordering and value classes remain unambiguous |

## Diff logic

Compare event ordering by `(seq, epoch, transitionState)` first and timestamp only as diagnostic. Response hashes must match fixture-owned expected hash classes. Any response that cannot be ordered relative to commit/abort is a hard fail. Cache/invalidation is platform-owned evidence and never proof of adapter control.

## Boundary

Even a passing comparator would prove only one controlled runtime value-inquiry slice. It would not prove AT receipt, observer closure, production readiness, activation readiness, or atomic behavior.

## Remaining execution blockers

- implementation of comparator/instrumentation fields;
- cache/invalidation sequencing mechanism;
- async ordering comparator implementation;
- real runtime negative inquiry controls;
- OS-level independent observation or equivalent stronger evidence.
