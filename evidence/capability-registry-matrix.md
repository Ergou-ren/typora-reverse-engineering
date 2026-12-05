# Opaque capability/run-id fixture registry matrix (phase185)

Fixture registry only. No runtime lookup/inquiry, production integration, activation, observer-closure claim, or AT-support claim.

## Machine matrix

| row | evidence | result |
|---|---|---|
| valid single-use | random run id/token validates once; second use detects reused capability | pass |
| negative paths | wrong capability, wrong epoch, stale teardown, unknown provenance, and direct object reference all produce distinct violation results | pass |
| scope | no runtime lookup, inquiry, routing claim, or AT claim | pass |

Remaining runtime lookup blockers: real runtime-facing helper target lookup, capability exchange transport, externally discoverable run identity, cache/invalidation comparator, async ordering comparator, real bypass negative control. Conditional GO remains suspended.
