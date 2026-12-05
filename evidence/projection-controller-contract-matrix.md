# Runtime projection epoch controller skeleton contract (phase101)

Machine evidence from custom probe scenario `projection-controller-contract-matrix`; Rust FFI regression `ffi_projection_controller_skeleton_contract_matrix` also passes. This is a boundary skeleton only, not an activation implementation and not a production projection switch.

## Contract

The runtime document state now exposes a current projection model and epoch. The only active production model is legacy (`1`). Explicit-shadow (`2`) is a validation target but commit execution is deliberately unimplemented. Unsupported models reject `-113`, same-model no-op requests reject `-114`, and validated cross-model commit requests fail closed `-115` without changing model or epoch. Document edits increment document revision but do not advance projection epoch; snapshot leases therefore remain valid across rejected commits and become stale on edits.

## Matrix

- `controller-default model=1 epoch=0 unsupportedValidate=-113 sameValidate=-114 explicitValidate=1 invalidCommit=-113 sameCommit=-114 explicitCommit=-115 unchangedAfterReject=true productionUnchanged=true`
- `controller-edit-lease beforeLease=7 leaseAfterRejectedCommit=7 editMutated=true epochUnchangedByEdit=true leaseAfterEdit=-110`
- `controller-boundary execution=unimplemented-failclosed transaction=not-real-switch storageAttributionAccessibility=not-implemented activation=no inputImeUndo=unchanged simulationReview=not-production-switch accessibilityRealEvidence=hard-blocker`

## Boundary limitation

The controller does not yet perform real storage, attribution, canonical/visual mapping, selection, hit-testing, or accessibility transactions. It is a fail-closed coordination point for a future atomic projectionEpoch implementation. Prior atomic switch and input-boundary evidence remains simulation/prototype evidence, not production-switch evidence. Real accessibility user/AT evidence and input/IME/undo production integration remain hard blockers.
