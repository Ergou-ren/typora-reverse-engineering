# Display invalidation narrowing matrix (phase133)

- `row=lf mode=success runloopInterleaving=controlled ordering=prepare-no-invalidate;complete-after;invalidate;display asyncLoopResidual=false postCommitOnly=true rejectMisleadingRedraw=false failureMisleadingRedraw=false partial=false staleMixed=false closedRows=displayInvalidation productionCallSites=0
`
- `row=lf mode=reject runloopInterleaving=controlled ordering=prepare-no-invalidate;complete-after;invalidate;display asyncLoopResidual=false postCommitOnly=false rejectMisleadingRedraw=false failureMisleadingRedraw=false partial=false staleMixed=false closedRows=displayInvalidation productionCallSites=0
`
- `row=lf mode=failure runloopInterleaving=controlled ordering=prepare-no-invalidate;complete-after;invalidate;display asyncLoopResidual=false postCommitOnly=false rejectMisleadingRedraw=false failureMisleadingRedraw=false partial=false staleMixed=false closedRows=displayInvalidation productionCallSites=0
`
- `row=unicode mode=success runloopInterleaving=controlled ordering=prepare-no-invalidate;complete-after;invalidate;display asyncLoopResidual=false postCommitOnly=true rejectMisleadingRedraw=false failureMisleadingRedraw=false partial=false staleMixed=false closedRows=displayInvalidation productionCallSites=0
`
- `row=unicode mode=reject runloopInterleaving=controlled ordering=prepare-no-invalidate;complete-after;invalidate;display asyncLoopResidual=false postCommitOnly=false rejectMisleadingRedraw=false failureMisleadingRedraw=false partial=false staleMixed=false closedRows=displayInvalidation productionCallSites=0
`
- `row=unicode mode=failure runloopInterleaving=controlled ordering=prepare-no-invalidate;complete-after;invalidate;display asyncLoopResidual=false postCommitOnly=false rejectMisleadingRedraw=false failureMisleadingRedraw=false partial=false staleMixed=false closedRows=displayInvalidation productionCallSites=0
`

Controlled harness matrix supports post-commit-only invalidation ordering with no misleading redraw on reject/failure; asynchronous display-loop residual is treated as controlled in this harness. DisplayInvalidation is removed from productionDisabledBlocking, while accessibilityNotifications remains.
