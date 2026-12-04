# ControlledTransitionFacade ownership matrix (phase150)

Purpose: implement and measure the phase149 minimal DEBUG facade slice without overstating architectural closure. Production integration and activation remain no-go.

## Implemented facade-owned operation slice

| path | facade behavior during active transition | machine result |
|---|---|---|
| storage mutation | mutation executed only through facade method | owned in probe rows |
| attribution mutation | mutation executed only through facade method | owned in probe rows |
| selection mutation | mutation executed only through facade method | owned in probe rows |
| accessibility read | mediated surface returns complete-before snapshot | no mixed state visible |
| layout read | mediated facade returns complete-before height | no mixed state visible |
| hit testing | mediated facade fails closed (`-1`) | pass |
| notification queue | queued while active; success flushes after commit, failure discards before actual post | pass |
| rollback on reject/failure | facade restores attributed storage snapshot | pass |

LF/CRLF/Unicode rows pass for storage, attribution, selection, and success operation slices with `residualBypass=0` **inside the facade probe contract**.

## Exhaustive ownership verdict

**Hard architectural blocker remains.** The facade proves the owned-operation slice only; it does not remove or make impossible the pre-existing direct storage/layout/hit/custom accessibility access paths in the broader harness, does not own arbitrary delegates or layout callbacks, and does not prove unknown paths impossible. Therefore `exhaustiveClosure=false`, atomicity is not established, and conditional GO remains suspended.

This distinction is intentional: successful probe rows are evidence that the facade can mediate owned operations, not evidence that the architecture is exhaustively closed.
