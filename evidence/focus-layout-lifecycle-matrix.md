# Focus/layout/document lifecycle minimum probes matrix (phase121)

Machine evidence from custom probe scenario `focus-layout-lifecycle-matrix`. DEBUG-only probe-created windows/documents; no production integration implementation.

## Matrix

- `path=focusFirstResponder classification=unknown-real-interleaving caller=window-system synchronous=false focusBefore=true makeResponder=true focusAfter=true focusAfterMutation=true versioned=token-check-possible mediated=requires-window-serialization risk=focus-change-may-interleave mitigation=serialize-transition-with-focus-boundary evidenceGap=real-user-focus-churn-unproven
`
- `path=layoutSynchronousReads classification=read-impossible-without-stale-response caller=layout-display-loop synchronous=true beforeHeight=0 afterHeight=16 glyphCount=11 directReadsReflectCurrentStorage=true versioned=provider-mediated-only mediated=internal-wrapper-required risk=partial-layout-response mitigation=precommit-layout-snapshot-or-block evidenceGap=all-appkit-query-paths-unenumerated
`
- `path=documentLifecycle classification=unknown-serialization-risk caller=document-controller synchronous=true rev0=0 revAfterSave=0 revAfterLoad=0 epoch0=0 epochAfterSave=0 epochAfterLoad=0 versioned=revision-required mediated=document-boundary-required risk=io-or-revert-during-transition mitigation=serialize-open-save-revert-against-projection-commit evidenceGap=real-close-revert-menu-flow-unproven
`

## Interpretation

Focus can be assigned to an isolated surface and remains assigned across a local mutation in this controlled probe, but real user focus churn is unproven and transition serialization is still required. Layout synchronous reads reflect current storage/layout and cannot defer without stale responses; provider-mediated precommit snapshots or blocking are required. Document save/load left revision and epoch at 0 in this simple probe because no canonical edit occurred, but open/save/revert still has serialization risk if it interleaves a future transition; real close/revert menu flow remains unproven.
