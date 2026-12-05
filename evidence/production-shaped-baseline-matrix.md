# Production-shaped harness no-transition baseline matrix (phase123)

Machine evidence from custom probe scenario `production-shaped-baseline-matrix`. DEBUG-only harness; no projection transition, activation, production integration, or structural replacement execution.

## Matrix

- `baselineOK=true independentHarness=true windowCreated=true displayLoopRan=true noTransitionExecuted=true inventoryCount=18 focusControlled=true inputState=marked=false typingPending=false undo=false accessibilityUTF16=0 selected=0,0 line0=0,0 layoutHeight=14 revision=0 epoch=0 tokenStableNoTransition=true productionUnchanged=true productionCallSites=0 rollback=window-closed-document-removed evidenceGap=real-at-user-and-uncontrolled-input-unproven
`

## Interpretation

The harness creates and closes an independent real-window `MarkdownDocument`/surface, runs the display/layout loop, controls first responder state, observes clean input/undo state, reads accessibility APIs, and confirms stable revision/epoch/token with no transition. The visible production fixture canonical source and epoch remain unchanged. Real AT/user receipt and uncontrolled input remain evidence gaps. Rollback is window close plus document removal and harness-code revert.
