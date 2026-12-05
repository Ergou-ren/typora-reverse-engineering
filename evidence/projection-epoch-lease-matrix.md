# Projection model epoch/snapshot lease contract matrix (phase97)

Machine evidence from custom probe scenario `projection-epoch-lease-matrix`; Rust FFI regression `ffi_projection_epoch_snapshot_and_intent_lease_matrix` also passes. Production projection/editing behavior is unchanged; epoch advance is a shadow-only coherence-token harness operation.

## Contract

Lease validity now includes document identity/revision, caret state recorded at acquisition, exact visual range where applicable, and projection model epoch. Snapshot leases return `-110` when revision or epoch is stale. Intent leases return `-112` when revision, epoch, document identity, or exact visual range is invalid, and `-111` after consumption. Legacy parallel-array APIs and existing ABI records are unchanged.

## Matrix

- `epoch-advance epoch0=0 epoch1=1 beforeSnapshot=9 beforeIntent=1 staleSnapshot=-110 staleIntent=-112`
- `epoch-reacquire snapshot=9 intent=1`
- `epoch-document-edit staleSnapshot=-110 staleIntent=-112 epochUnchanged=true legacyProjectionUnchangedByEpoch=true`
- `epoch-undo staleSnapshot=-110 staleIntent=-112`
- `epoch-redo staleSnapshot=-110 staleIntent=-112`
- `epoch-contract documentRevision+caret+projectionEpoch=lease-validity legacyParallelArrays=unchanged productionProjection=unchanged`

## Interpretation

Advancing the projection epoch without any document edit makes old snapshot and intent leases stale (`-110`/`-112`), while newly acquired leases are valid. Document edit, undo, and redo still invalidate through revision change; document edits do not themselves advance projection epoch. This closes the model-only-switch coherence gap identified in phase96.

Intent leases must include the epoch because exact visual ranges and structural planner results depend on projection coordinates. Without epoch participation they could falsely validate against a different visual model.
