# Disposable TextKit fixture independent audit (phase160)

Audit only; no platform expansion. Conditional GO remains suspended.

| audit area | finding | verdict |
|---|---|---|
| storage ownership | `NSTextStorage` is `private` inside `DisposableTextKitFixtureAdapter`; no accessor exposes it; probe caller receives serialized result only | pass for exact fixture slice |
| escaping/direct references | no escaping storage accessor found in implementation; direct mutation methods are private adapter methods | pass, code-structure evidence rather than runtime exhaustive proof |
| callback firing vs processing | delegate firing is unavoidable and counted; while active it increments `deferred` without reading storage; processing occurs after active ends | pass for storage callback slice |
| synchronous processing into model | no model mutation occurs in callback; deferred processing records UTF16 length only | pass for fixture slice |
| active read semantics | `mediatedRead` is produced by a test-side conditional (`active ? "before" : storage`) rather than an independent read-facade interceptor; hit `-1` is also hard-coded by the same conditional | **insufficient for expansion** |
| mixed-state proof | no mixed state is exposed in probe output, but this is not proof that an independent observer cannot directly read storage if one somehow obtains it | limited evidence only |
| notification evidence | `actualPosts` is a counter transferred from a queue, not an actual platform notification post or runtime observation | **insufficient for notification closure** |
| rollback evidence | abort compares `NSTextStorage.isEqual` to pre-mutation attributed snapshot | strong for exact attributed rollback slice |

## Decision

Do **not** expand to layout/read facade yet. Exact blockers:

1. implement a real read facade interface through which active reads are dispatched, rather than test-side conditional values;
2. make hit/layout/accessibility reads call that facade and machine-prove fail-closed behavior;
3. implement commit publisher that performs or verifiably simulates platform posting at the adapter boundary, with externally observable post counting;
4. prove layout callback ownership/deferral before adding layout reads;
5. re-audit direct reference ownership after those real interfaces exist.

The fixture is valid as a narrow ownership/callback/rollback scaffold, not as observer-closure evidence.
