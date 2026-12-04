# NativeTransitionFacade protocol/state-machine contract matrix (phase154)

Fixture-only contract expansion; no real TextKit storage/layout/accessibility, production integration, activation, or conditional GO.

| row | expected contract | machine outcome |
|---|---|---|
| success | `idle -> preparing -> committed`; active reads complete-before; post-commit read complete-after epoch+1; notification flush count=1 | pass with explicit read strings/epoch |
| abort | `idle -> preparing -> aborted`; staged mutation/queued notification discarded; committed snapshot remains `before@0` | pass |
| violation injection | mutation outside facade, notification outside prepare window, active immediate callback processing | exact violation enum names recorded |
| lifecycle | open serialized in idle; save/revert blocked in preparing with `lifecycleDuringActive`; close serialized after abort | pass |
| input/lease | pending IME crossing active transition fails closed; finalized typing accepted; stale lease epoch=0 -> `-110` violation; current epoch=1 valid | pass |
| illegal transitions | commit/abort from idle produce unknown-path violations and leave state idle | pass |

## Contract boundary

The fixture now records expected state, actual state/result strings, violation enum names, snapshot epoch, lease status, and notification outcome. It still does not prove platform observer closure, TextKit integration, real IME behavior, or production readiness. Conditional GO remains suspended.
