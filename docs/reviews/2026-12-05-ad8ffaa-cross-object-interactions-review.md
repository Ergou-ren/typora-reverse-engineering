# Review: cross-object fixture interactions, phase 157

Reviewed commit: `ad8ffaa` (`Add cross-object facade interaction tests`).
Review date: 2026-12-05.

Evidence inspected directly: `evidence/cross-object-fixture-interaction-matrix.md`.

## Verdict

Phase 157 is a useful adverse-interleaving test layer for the fixture-only facade model. It moves beyond static object contracts and exercises the interactions most likely to break ownership semantics.

It remains fixture-only evidence and cannot answer real TextKit/AppKit asynchronous timing or platform delivery questions.

## Accepted evidence

The matrix covers the right adversarial cases:

- callback firing during active transaction while processing is deferred;
- pending IME crossing a transition boundary;
- save attempted during active transaction;
- notification queued then discarded on abort;
- stale and current lease validation after commit;
- cross-owner direct mutation/post violations;
- immediate callback processing detected as an exact violation enum.

The use of expected/actual strings, state, violation enums, epoch/lease outcomes, and notification outcomes is materially better than broad booleans.

## Limitations

The fixture cannot yet distinguish design correctness from platform feasibility. Real AppKit callback timing, input client behavior, accessibility delivery, display invalidation, undo integration, and document lifecycle interactions remain unproven.

## Recommendation

Before connecting even a disposable TextKit fixture, complete an implementation dependency map. It should define ownership direction, initialization order, forbidden calls, prerequisites, and the exact first platform slice. This is the right point to pause architectural expansion and make the platform integration boundary explicit.
