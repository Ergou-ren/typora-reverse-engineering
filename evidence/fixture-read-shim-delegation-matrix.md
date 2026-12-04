# Fixture-only read shim delegation matrix (phase164)

No real AppKit caller, IME, undo, lifecycle, custom accessibility, production integration, activation, or conditional GO.

| row | machine evidence | result |
|---|---|---|
| shim success | accessibility/hit/layout methods each delegate to `VersionedReadFacade`; active outputs exact `complete-before:before`, `-1`, `-1`; post-commit outputs `complete-after:after`, `0`, `1`; delegation call order recorded | pass |
| violating injection | alternate violating facade still dispatches through adapter and produces failure/violation rather than hidden pass | pass |
| abort/direct/unowned simulation | direct/unowned/bypass reads are classified as violations; layout callback ownership remains explicitly unproven | pass as violation taxonomy, not closure |

Boundary: the shim is fixture-only delegation evidence. It does not intercept real AppKit accessibility/layout callers, and layout callback ownership remains a separate blocker.
