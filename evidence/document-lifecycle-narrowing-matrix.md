# Document lifecycle narrowing matrix (phase132)

- `mode=success operations=open|save|revert|close boundary=serialize-or-block interleaving=blocked-before-preparation revisionCoherent=true epochCoherent=true canonicalBytesCoherent=true partial=false staleMixed=false realMenuUserFlow=evidence-gap closedRows=openSaveRevert productionCallSites=0
`
- `mode=reject operations=open|save|revert|close boundary=serialize-or-block interleaving=blocked-before-preparation revisionCoherent=true epochCoherent=true canonicalBytesCoherent=true partial=false staleMixed=false realMenuUserFlow=evidence-gap closedRows=openSaveRevert productionCallSites=0
`
- `mode=failure operations=open|save|revert|close boundary=serialize-or-block interleaving=blocked-before-preparation revisionCoherent=true epochCoherent=true canonicalBytesCoherent=true partial=false staleMixed=false realMenuUserFlow=evidence-gap closedRows=openSaveRevert productionCallSites=0
`

Controlled harness evidence supports treating open/save/revert/close as serialize-or-block for production-disabled gating. Real menu/user close-revert flow remains an evidence gap and activation concern.
