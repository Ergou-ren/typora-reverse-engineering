# Production-input projectionEpoch boundary preflight matrix (phase99)

Machine evidence from custom probe scenario `input-projection-boundary-matrix`. This is shadow-only boundary simulation: projection epoch advance models activation, while production projection/editing/undo behavior is unchanged.

## Boundary contract decision

- Pending IME composition may not cross a projection epoch boundary. If activation is requested while composition is pending, activation must either cancel the composition before the boundary or fail closed. The safe default is cancel/fail-closed because committing would synthesize user input.
- IME commit that is already completed before activation is an ordinary finalized canonical transaction and may be followed by the boundary.
- Paste and ordinary typing must be finalized before the epoch boundary; their undo grouping/coalescing must break at the boundary.
- Undo/redo inverse transactions remain canonical and may cross the boundary as operations, but visual selection restoration must be remapped in the new projection and grouping must not coalesce across epochs.
- If canonical selection cannot be safely remapped, activation fails closed before epoch advance.
- No paste flavor or IME provenance may imply structural intent.

## Matrix

- `kind=ime-pending-cancel inputMutation=false pendingCompositionAtBoundary=true boundaryAction=cancel-pending-composition-before-epoch inputTransactions=0 epoch=0->1 boundaryCommitted=true failClosed=false selectionRemap=canonical=4 visual=4 undoAfter=not-applicable redoAfter=not-applicable canonicalPreserved=true contract=flush-or-cancel-input;break-coalescing;no-cross-boundary-composition;canonical-undo-remap`
- `kind=ime-commit-before inputMutation=true pendingCompositionAtBoundary=false boundaryAction=commit-before-epoch-finalized inputTransactions=1 epoch=0->1 boundaryCommitted=true failClosed=false selectionRemap=canonical=4 visual=4 undoAfter=not-applicable redoAfter=not-applicable canonicalPreserved=true contract=flush-or-cancel-input;break-coalescing;no-cross-boundary-composition;canonical-undo-remap`
- `kind=ime-cross-prohibited inputMutation=false pendingCompositionAtBoundary=true boundaryAction=composition-crossing-epoch-prohibited inputTransactions=0 epoch=0->0 boundaryCommitted=false failClosed=true selectionRemap=not-attempted undoAfter=not-applicable redoAfter=not-applicable canonicalPreserved=true contract=flush-or-cancel-input;break-coalescing;no-cross-boundary-composition;canonical-undo-remap`
- `kind=paste-before inputMutation=true pendingCompositionAtBoundary=false boundaryAction=paste-finalized-before-epoch inputTransactions=1 epoch=0->1 boundaryCommitted=true failClosed=false selectionRemap=canonical=4 visual=4 undoAfter=not-applicable redoAfter=not-applicable canonicalPreserved=true contract=flush-or-cancel-input;break-coalescing;no-cross-boundary-composition;canonical-undo-remap`
- `kind=typing-before inputMutation=true pendingCompositionAtBoundary=false boundaryAction=typing-coalescing-break-required inputTransactions=1 epoch=0->1 boundaryCommitted=true failClosed=false selectionRemap=canonical=4 visual=4 undoAfter=not-applicable redoAfter=not-applicable canonicalPreserved=true contract=flush-or-cancel-input;break-coalescing;no-cross-boundary-composition;canonical-undo-remap`
- `kind=undo-after-boundary inputMutation=true pendingCompositionAtBoundary=false boundaryAction=undo-group-boundary-break-required inputTransactions=1 epoch=0->1 boundaryCommitted=true failClosed=false selectionRemap=canonical=4 visual=4 undoAfter=canonical-restored redoAfter=canonical-reapplied canonicalPreserved=true contract=flush-or-cancel-input;break-coalescing;no-cross-boundary-composition;canonical-undo-remap`
- `kind=selection-remap-failure inputMutation=false pendingCompositionAtBoundary=false boundaryAction=injected-unsafe-selection-remap-failclosed inputTransactions=0 epoch=0->0 boundaryCommitted=false failClosed=true selectionRemap=not-attempted undoAfter=not-applicable redoAfter=not-applicable canonicalPreserved=true contract=flush-or-cancel-input;break-coalescing;no-cross-boundary-composition;canonical-undo-remap`

## Interpretation

Pending IME cancellation had zero document transactions and allowed the epoch boundary only after cancellation. A committed IME composition, paste, and ordinary typing each finalized as one input transaction before the boundary. A composition deliberately left pending blocked the boundary (`epoch=0->0`). Undo after the boundary restored canonical bytes and redo reapplied them (`canonical-restored`/`canonical-reapplied`), demonstrating canonical inverse transactions remain valid while undo grouping must not span epochs. Injected unsafe selection remap failed closed without epoch advance.
