# Runtime inquiry instrumentation and negative-control matrix (phase178)

Fixture instrumentation/control only. No real runtime inquiry loop, production integration, activation, observer-closure claim, or AT-support claim.

## Machine matrix

| row | evidence | result |
|---|---|---|
| entrypoint instrumentation | host/proxy entry points emit parseable schema events with provenance, thread, epoch, transition state, reentrancy, result, directRef, and platformOwned fields | pass |
| provenance control | direct fixture API invocations are labeled `fixture-api`, never `runtime-caller`; host events are also fixture-api | pass |
| unsupported entries | selected text and action entries log `unsupported-fail-closed` without mutation | pass |
| stale teardown | post-teardown value access logs invalid result | pass |
| negative classifiers | unknown provenance and direct-reference paths classify as hard-fail categories | pass |

Remaining execution prerequisites: independent runtime-facing inquiry trigger, real routing negative control, cache/invalidation observation, and asynchronous ordering expectations. This instrumentation does not produce runtime evidence. Conditional GO remains suspended.
