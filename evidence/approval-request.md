# Single-value inquiry approval request (phase209)

Reviewer approval is requested for one controlled execution of the approval-aware executable implementation. Positive branch, orchestration entrypoint, and complete artifact export and lifecycle ordering fix exist but all tests are dry-run/locked; no positive inquiry has been executed in this approval cycle.

## Exact scope

- approvedCommit: `41c2e0b0f8af676ba6bf6fa9bdee8c96da39e00e`
- runbookHash: `b1703945a4f12f2`
- approvalToken inputs: `approvedCommit|approvedRunbookHash|one-value-one-target-one-run`
- scope: one `value` attribute request, one validated disposable target, one run
- expiry: approval expires after that one run
- productionCallSites: 0

## Files/hashes reviewer should核查

- Runbook/artifact schema: `evidence/single-value-inquiry-immutable-runbook-design.md`
- Readiness re-audit: `evidence/single-value-inquiry-readiness-reaudit-phase204.md`
- Harness dry-run matrix: `evidence/approval-aware-single-value-harness-matrix.md`
- Locked executable branch matrix: `evidence/locked-positive-helper-matrix.md`
- Orchestration locked matrix: `evidence/orchestration-locked-matrix.md`
- Artifact completeness matrix: `evidence/artifact-completeness-matrix.md`
- Lifecycle ordering matrix: `evidence/orchestration-lifecycle-ordering-matrix.md`
- Positive helper implementation: `platform/macos-spike/Sources/macos-spike/main.swift`
- Harness implementation: `platform/macos-spike/Sources/macos-spike/NativeTransitionFacade.swift`

## Dry-run evidence summary

Artifact bundle capture uses per-label payloadHash, chain hash, and final bundleHash. Harness dry-run passes missing/wrong-commit/wrong-runbookHash/expired approval hard-fail rows. Locked executable positive helper and orchestration matrices pass missing approval, wrong commit binding, wrong runbook hash, expired approval, wrong approval token/implementation diff, orchestration dry-run, artifact completeness, lifecycle ordering/negative isolation, no duplicate contamination, missing-artifact rejection, hash chaining, and valid-shape dry-run/no-execution rows. `positiveExecuted=false`, `valueInquiries=0`; cache/async comparators pass. Runtime negative controls cover unsupported action/attribute, wrong epoch, duplicate, stale, outside host, and hierarchy bypass; teardown invalidation is covered.

## Commit binding model

`approvedCommit` is the implementation commit containing the executable branch, orchestration entrypoint, and complete artifact export and lifecycle ordering fix. Later docs/evidence commits are acceptable only if machine comparison of implementation files (`main.swift`, `NativeTransitionFacade.swift`, `App.swift`) between approvedCommit and current HEAD is empty; execution artifacts must record approvedCommit, current HEAD, and that diff result. Any implementation-file difference hard-fails.

## Risks / non-proof scope

Evidence remains cross-process corroboration plus fixture comparator evidence, not OS-level proof. Even if approval is granted and the one inquiry passes, it does not prove real AppKit cache/async behavior, AT receipt, observer closure, production readiness, activation readiness, or atomic behavior. Conditional GO remains suspended.
