# Runtime negative inquiry control harness matrix (phase198)

Negative runtime-facing controls only. No positive value inquiry, production integration, activation, observer-closure claim, or AT-support claim.

## Machine matrix

| row | trigger path | evidence | result |
|---|---|---|---|
| unsupported attribute/action on valid target | independent helper through macOS accessibility client path | unsupported selected-text inquiry and press action reach proxy, fail closed, no mutation, zero value attribute requests | pass |
| wrong epoch | independent helper runtime-facing lookup | blocked as wrong-target-or-epoch; no unsupported request reaches target | pass |
| duplicate target | independent helper runtime-facing lookup | duplicate-target hard fail; neither target receives unsupported request | pass |
| stale teardown | independent helper runtime-facing lookup | no-target hard fail | pass |
| unknown/direct/mixed | fixture classifier/evaluator | distinct hard-fail classifications | pass but fixture-only |
| outside host / bypass proxy | fixture-level controls only | not yet true runtime negative evidence | explicitly insufficient |

## Interpretation

This is stronger runtime negative evidence than prior fixture-only controls because unsupported attribute/action rows are triggered through an independent runtime-facing helper. However outside-host and bypass-proxy negative inquiry coverage remains fixture-only, and OS-level independent observation, runtime cache/invalidation, and async runtime controls remain missing. Positive single-value inquiry therefore remains no-go. Conditional GO remains suspended.
