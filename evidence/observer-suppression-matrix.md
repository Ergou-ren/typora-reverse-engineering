# Observer suppression/version comparison dry-run matrix (phase110)

Contract: commit begin blocks new observer reads, prepare/validate defers reads, and release exposes either the unchanged before token after reject/cancel/failure or the complete after token after commit. Rendering/storage/attribution/caret/hit/accessibility/selection/layout work during preparation is internal and not observer-visible.

## Matrix

- `mode=success outcome=committed observerReads=before:model=1;epoch=0;rev=0;render=1|release:model=2;epoch=1;rev=0;render=2 deferredDuringPrepare=6 internalFamilies=3 uniqueReleasedTokens=2 coherent=true partialVisible=false contract=begin-block-prepare-defer-release-coherent realAppKitSuppression=evidence-gap
`
- `mode=reject outcome=rejected observerReads=before:model=1;epoch=0;rev=0;render=1|release:model=1;epoch=0;rev=0;render=1 deferredDuringPrepare=6 internalFamilies=3 uniqueReleasedTokens=1 coherent=true partialVisible=false contract=begin-block-prepare-defer-release-coherent realAppKitSuppression=evidence-gap
`
- `mode=cancel outcome=cancelled observerReads=before:model=1;epoch=0;rev=0;render=1|release:model=1;epoch=0;rev=0;render=1 deferredDuringPrepare=6 internalFamilies=3 uniqueReleasedTokens=1 coherent=true partialVisible=false contract=begin-block-prepare-defer-release-coherent realAppKitSuppression=evidence-gap
`
- `mode=failure outcome=failed observerReads=before:model=1;epoch=0;rev=0;render=1|release:model=1;epoch=0;rev=0;render=1 deferredDuringPrepare=6 internalFamilies=3 uniqueReleasedTokens=1 coherent=true partialVisible=false contract=begin-block-prepare-defer-release-coherent realAppKitSuppression=evidence-gap
`

All success/reject/cancel/failure rows are coherent with `partialVisible=false`. This is a simulation only. Real AppKit observer/notification suppression is an evidence gap: storage/accessibility observers may still be invoked synchronously unless a future implementation introduces explicit gating/version checks.
