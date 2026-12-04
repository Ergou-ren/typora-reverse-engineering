# Input boundary controller primitive matrix (phase105)

Machine evidence from custom probe scenario `input-boundary-controller-matrix`. This is a no-behavior-change runtime gate skeleton: it detects input state and validates readiness, but cross-model projection commit remains fail-closed `-115` and production input/editing/undo behavior is unchanged.

## State machine

`idle-ready`, `blocked-pending-composition`, `requires-typing-flush`, and `blocked-unsafe-selection`. Pending IME composition blocks the boundary unless explicitly canceled first; the controller never auto-commits composition. Finalized IME/paste input is already ready. Open typing coalescing must be finalized/broken before validation. Unsafe selection remap blocks validation.

## Matrix

- `kind=pending-cancel stateBefore=blocked-pending-composition action=cancel-pending-composition stateAfter=idle-ready validate=1 controllerCommit=-115 undoEvidence=not-applicable productionUnchanged=true rules=pending-composition-blocks;cancel-or-finalize-before-boundary;typing-group-break;no-auto-commit`
- `kind=pending-prohibited stateBefore=blocked-pending-composition action=block-pending-composition stateAfter=blocked-pending-composition validate=-1 controllerCommit=-115 undoEvidence=not-applicable productionUnchanged=true rules=pending-composition-blocks;cancel-or-finalize-before-boundary;typing-group-break;no-auto-commit`
- `kind=ime-commit-finalized stateBefore=idle-ready action=already-finalized stateAfter=idle-ready validate=1 controllerCommit=-115 undoEvidence=not-applicable productionUnchanged=true rules=pending-composition-blocks;cancel-or-finalize-before-boundary;typing-group-break;no-auto-commit`
- `kind=paste-finalized stateBefore=idle-ready action=already-finalized stateAfter=idle-ready validate=1 controllerCommit=-115 undoEvidence=not-applicable productionUnchanged=true rules=pending-composition-blocks;cancel-or-finalize-before-boundary;typing-group-break;no-auto-commit`
- `kind=typing-open stateBefore=requires-typing-flush action=break-typing-coalescing stateAfter=idle-ready validate=1 controllerCommit=-115 undoEvidence=not-applicable productionUnchanged=true rules=pending-composition-blocks;cancel-or-finalize-before-boundary;typing-group-break;no-auto-commit`
- `kind=undo-redo-finalized stateBefore=requires-typing-flush action=break-typing-coalescing stateAfter=idle-ready validate=1 controllerCommit=-115 undoEvidence=undo=true redo=true productionUnchanged=true rules=pending-composition-blocks;cancel-or-finalize-before-boundary;typing-group-break;no-auto-commit`
- `kind=selection-remap-failure stateBefore=blocked-unsafe-selection action=block-unsafe-selection-remap stateAfter=blocked-unsafe-selection validate=-1 controllerCommit=-115 undoEvidence=not-applicable productionUnchanged=true rules=pending-composition-blocks;cancel-or-finalize-before-boundary;typing-group-break;no-auto-commit`

## Interpretation

Pending composition moves from blocked to ready only after explicit cancel; if cancel is not allowed it remains blocked and validation is not attempted. IME commit and paste are finalized transactions. Typing starts in `requires-typing-flush` and reaches `idle-ready` after coalescing break. Undo/redo still restore/reapply canonical content after the boundary preparation. Selection remap failure blocks validation. Every row preserves controller commit `-115`; there is no activation.
