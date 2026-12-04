# Controlled-input baseline matrix (phase124)

Machine evidence from DEBUG-only production-shaped harness scenario `controlled-input-baseline-matrix`. No projection transition, activation, production integration, or structural replacement execution.

## Matrix

- `path=typing controlled=true canonicalHasX=true coalescingObservable=true boundaryBefore=requires-typing-flush action=break-typing-coalescing boundaryAfter=idle-ready breakVerified=true classification=controlled-harness-evidence realUserGap=true
`
- `path=paste controlled=true canonicalPaste=true metadataObservable=true flavor=plain-text provenance=unknown-real-input-not-structural pasteEvents=present classification=controlled-harness-evidence realUserGap=true
`
- `path=imeCancel controlled=true pendingBefore=true blockAction=block-pending-composition blockVerified=true cancelAction=cancel-pending-composition cancelVerified=true noAutoCommit=true classification=controlled-harness-evidence realIMEGap=true
`
- `path=imeCommit controlled=true commitVerified=true pendingAfter=false boundaryMutationObservable=true classification=controlled-harness-evidence realIMEGap=true
`
- `path=undoRedo controlled=true undoChanged=true redoRestored=true selectionRestoration=canonical-selection-remap-required groupingBoundary=pre-finalized classification=controlled-harness-evidence realUserUndoGap=true
`
- `path=harnessBoundary controlled=true noProjectionTransition=true epochUnchanged=true rollback=window-closed-document-removed productionCallSites=0 controlledEvidenceOnly=true bypassCallerGap=true realATGap=true
`

## Interpretation

Scripted typing exposes coalescing and the boundary break to `idle-ready`; paste canonical result and flavor/provenance metadata are observable without implying structural intent; IME pending composition can be blocked or canceled without auto-commit and can also commit through the normal input path; undo/redo restore canonical state in the controlled harness. These are controlled-harness results only: real user input timing, real IME clients, bypass callers, and real AT/user behavior remain gaps.
