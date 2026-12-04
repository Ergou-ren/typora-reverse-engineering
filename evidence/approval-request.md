# Single-value inquiry approval request (phase207)

Reviewer approval is requested for a locked implementation only; positive helper mode exists but is hard-locked and no positive inquiry has been executed.

## Exact scope

- approvedCommit: `d59e931a27095bd7a4a724f0bad3ee63affb43ec`
- runbookHash: `b1703945a4f12f2`
- scope: one `value` attribute request, one validated disposable target, one run
- expiry: approval expires after that one run
- productionCallSites: 0

## Files/hashes reviewer should核查

- Runbook/artifact schema: `evidence/single-value-inquiry-immutable-runbook-design.md`
- Readiness re-audit: `evidence/single-value-inquiry-readiness-reaudit-phase204.md`
- Harness dry-run matrix: `evidence/approval-aware-single-value-harness-matrix.md`
- Locked positive mode matrix: `evidence/locked-positive-helper-matrix.md`
- Locked mode implementation: `platform/macos-spike/Sources/macos-spike/main.swift`
- Harness implementation: `platform/macos-spike/Sources/macos-spike/NativeTransitionFacade.swift`

## Dry-run evidence summary

Artifact bundle capture uses per-label payloadHash, chain hash, and final bundleHash. Dry-run matrix passes missing/wrong-commit/wrong-runbookHash/expired approval hard-fail rows and valid-shape eligibility without execution. Locked positive helper matrix passes missing approval, wrong commit binding, wrong runbook hash, expired approval, and valid-shape-no-execution rows. `positiveExecuted=false`, `valueInquiries=0`; cache/async comparators pass. Runtime negative controls cover unsupported action/attribute, wrong epoch, duplicate, stale, outside host, and hierarchy bypass; teardown invalidation is covered.

## Risks / non-proof scope

Evidence remains cross-process corroboration plus fixture comparator evidence, not OS-level proof. Even if approval is later granted and the one inquiry passes, it does not prove real AppKit cache/async behavior, AT receipt, observer closure, production readiness, activation readiness, or atomic behavior. Conditional GO remains suspended.
