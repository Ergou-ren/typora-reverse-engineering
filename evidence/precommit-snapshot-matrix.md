# Pre-commit coherent snapshot serving matrix (phase114)

Machine evidence from custom probe scenario `precommit-snapshot-matrix`. DEBUG-only prototype; production behavior unchanged.

## Snapshot contract

Capture a complete immutable snapshot before mutation, tagged with the current observability token. It contains accessibility value, selected range, line range, and layout height. During preparation, provider-mediated synchronous reads return this pre-commit snapshot even if direct storage has already changed. Success releases a complete after snapshot; reject/failure releases the unchanged before snapshot. No partial state is served.

## Matrix

- `mode=success capture=before-complete duringState=precommit-active duringCoherentBefore=true directStorageChanged=true releaseState=released releaseCoherent=true partialRead=false contract=capture-before-mutation;immutable-versioned;release-before-or-after-only appkitSyncLimit=provider-mediated-only storageDelegate=callback-still-fires
`
- `mode=reject capture=before-complete duringState=precommit-active duringCoherentBefore=true directStorageChanged=true releaseState=released releaseCoherent=true partialRead=false contract=capture-before-mutation;immutable-versioned;release-before-or-after-only appkitSyncLimit=provider-mediated-only storageDelegate=callback-still-fires
`
- `mode=failure capture=before-complete duringState=precommit-active duringCoherentBefore=true directStorageChanged=true releaseState=released releaseCoherent=true partialRead=false contract=capture-before-mutation;immutable-versioned;release-before-or-after-only appkitSyncLimit=provider-mediated-only storageDelegate=callback-still-fires
`

## Limits

This only protects provider-mediated callers. Real AppKit synchronous callers that bypass the provider can still read current storage, and storage/layout callbacks still fire. Blocking or globally mediating all AppKit/accessibility reads remains a hard integration constraint, not solved here.
