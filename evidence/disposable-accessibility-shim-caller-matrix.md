# Disposable accessibility shim caller matrix (phase166)

Fixture-only narrow caller object. No real accessibility runtime, IME, undo, lifecycle, custom actions, production integration, activation, or conditional GO.

| row | machine evidence | result |
|---|---|---|
| caller reference inventory | runtime Mirror inventory is only `shim:FixtureReadShim`; no storage/layout/container/facade-internal direct references | pass |
| success reads | active caller reads exact `complete-before:before`, hit `-1`, layout `-1`; post-commit reads exact `complete-after:after`, hit `0`, layout `1` through shim→facade | pass |
| abort reads | active reads complete-before/fail-closed; post-abort reads original committed snapshot `complete-after:before` | pass |
| violating facade injection | injected violating facade surfaces `direct-mixed-after|0|1` through caller and is detected as hard-fail evidence rather than hidden | pass |

Direct/unowned reads are architectural violations. Remaining blockers: real AppKit accessibility runtime interception/receipt, layout callback ownership, IME/undo/lifecycle/custom accessibility, platform-visible notifications, observer closure, and conditional GO.
