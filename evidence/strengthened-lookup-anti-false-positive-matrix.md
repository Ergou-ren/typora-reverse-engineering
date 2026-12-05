# Strengthened lookup anti-false-positive matrix (phase192)

Lookup-only strengthening. No runtime value inquiry execution, production integration, activation, observer-closure claim, or AT-support claim.

## Machine matrix

| control | evidence | result |
|---|---|---|
| duplicate detection | helper recursively collects all matching probe identifiers and hard-fails with `error=duplicate-target` when two same-identity targets exist | pass |
| capability-bound validation | helper outputs binding hash over opaque token + expected runHash + epoch; parent consumes capability only when independent pid, exact metadata, no-inquiry evidence, and binding hash all match | pass |
| no consume without validation | consume path is conditional on lookup success and corroboration; wrong/forged/reused/epoch cases remain violations | pass |
| AX error taxonomy | helper emits explicit errors including none/no-target/invalid-target/wrong-epoch/duplicate-target/untrusted-or-denied/missing/corrupt classes | pass |
| no-value-request evidence | helper instrumented attribute requests show only AXChildren/AXIdentifier and zero value requests; target-side proxy log shows zero value entries immediately after lookup; still instrumented self/host evidence, not external proof | pass |
| negative controls | wrong/stale/forged/unknown/outside/direct/value-action cases remain violation/absent | pass |

Instrumentation is stronger than the prior hardcoded self-report but still not independent OS-level proof. Controlled runtime value inquiry remains no-go. Conditional GO remains suspended.
