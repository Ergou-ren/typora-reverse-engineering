# Real read facade interface fixture matrix (phase161)

Fixture-only read facade dispatch; no production integration, no IME/undo/lifecycle/custom accessibility, and no claim of platform observer closure.

| interface | active behavior | machine evidence |
|---|---|---|
| accessibility read | `FixtureReadFacade.accessibilityRead()` returns `complete-before:before` from facade-owned snapshot state | output includes exact facade-generated string and `readFacadeDispatch=true` |
| hit read | facade returns `-1` fail-closed during active transition | pass |
| layout height read | facade returns `-1` fail-closed during active transition | pass |
| commit/abort transition | facade state changes only through `commit(after:)` or `abort()` | success notification/rollback rows remain pass |

The probe no longer uses the test-side conditional `active ? before : storage` to decide active reads. However, this is still a fixture-level read interface: it does not yet intercept real AppKit accessibility/layout callers, and layout callback ownership remains unproven. Conditional GO remains suspended.
