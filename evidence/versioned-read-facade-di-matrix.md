# VersionedReadFacade protocol/DI matrix (phase163)

Fixture-only protocol/DI refactor; no real AppKit caller, shim, production integration, activation, or conditional GO.

| check | result |
|---|---|
| protocol boundary | `VersionedReadFacade` protocol defines begin/commit/abort and accessibility/hit/layout read methods |
| default implementation | `FixtureReadFacade` implements complete-before/complete-after/fail-closed semantics |
| dependency injection | `DisposableTextKitFixtureAdapter` receives any `VersionedReadFacade` at initialization instead of hard-coding the concrete class |
| alternate implementation | `ViolatingReadFacade` can be injected and is actually dispatched |
| violation detection | violating implementation produces mixed/non-fail-closed read outcome and probe records failure/violation rather than treating it as pass |
| direct helper bypass | no test helper decides before/after/fail-closed outside facade methods in the probe path |

Shim prerequisites are closer but not complete: real caller interception, shim-only delegation, layout callback ownership, and platform notification visibility remain unproven.
