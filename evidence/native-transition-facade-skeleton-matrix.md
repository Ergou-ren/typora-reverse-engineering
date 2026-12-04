# NativeTransitionFacade fixture-only skeleton matrix (phase153)

Fixture-only DEBUG skeleton; no real TextKit storage, layout, accessibility, production integration, or activation.

| row | ownership semantics verified | result |
|---|---|---|
| success | begin captures complete-before; staged mutation is not externally published; active reads return complete-before; hit read fail-closed; notification queued; commit publishes complete-after epoch+1 and flushes exactly one queued notification | pass |
| abort | staged mutation and queued notification discarded; read after abort returns original complete-before/after committed state `before@0` | pass |
| violations | mutation outside active facade, notification outside prepare window, and callback processing during active are machine-recorded violations/hard fail | pass |

Owned state transitions are `idle -> preparing -> committed` and `idle -> preparing -> aborted`. Violation cases are explicit enum values for direct read/mutation, unknown path, mixed read, active callback processing, and notification before commit.

Boundary: this validates ownership semantics only in a fixture. It does not connect to TextKit, prove platform observer closure, or restore conditional GO.
