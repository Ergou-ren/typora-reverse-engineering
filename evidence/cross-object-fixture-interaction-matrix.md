# Cross-object fixture interaction matrix (phase157)

Fixture-only adverse interleavings; no real TextKit/AppKit, production integration, activation, or conditional GO.

| row | adverse interleaving | machine outcome |
|---|---|---|
| abort race | callback fires during active but processing deferred; pending IME crosses boundary; save attempted during active; notification queued then abort | IME fail-closed, save blocked with violation, callback-processing violation absent, notification flushed=0, snapshot remains `before@0` |
| commit race | finalized typing during active; commit then stale/current lease validation | typing accepted, notification flushed=1, epoch0 lease stale `-110`, epoch1 valid, post-commit read `after@1` |
| cross-owner race | racing direct storage mutation and direct notification post from wrong owners | both explicit violation outcomes/reports |
| active callback processing | callback processes immediately during active transition | exact `callbackProcessingDuringActive` violation |

Rows print expected/actual strings, state, violation enums, epoch/lease/notification outcomes. Uncovered gaps remain real TextKit behavior, asynchronous platform callback timing, real IME, accessibility delivery, and production integration. Conditional GO remains suspended.
