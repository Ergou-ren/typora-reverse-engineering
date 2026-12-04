# Production path inventory matrix (phase120)

Machine-readable inventory emitted by custom probe scenario `production-path-inventory-matrix`. Audit only; no integration implementation and production behavior unchanged.

## Matrix

- `path=accessibilityValue caller=AX/external-sync synchronous=true versioned=possible-provider-snapshot mediated=possible-accessibility-wrapper classification=documented-unsafe-currently transitionRisk=partial-storage-read requiredMitigation=route-through-versioned-provider-or-block
`
- `path=accessibilitySelectedTextRange caller=AX/external-sync synchronous=true versioned=possible-provider-snapshot mediated=possible-accessibility-wrapper classification=documented-unsafe-currently transitionRisk=mixed-selection-storage requiredMitigation=versioned-selection-snapshot
`
- `path=accessibilityRangeForLine caller=AX/external-sync synchronous=true versioned=possible-provider-snapshot mediated=possible-accessibility-wrapper classification=documented-unsafe-currently transitionRisk=partial-line-range requiredMitigation=versioned-layout-text-pair
`
- `path=accessibilityCustomActions caller=AX/external-sync synchronous=true versioned=filterable-by-version mediated=possible-accessibility-wrapper classification=unknown-real-at transitionRisk=unexpected-action-invocation requiredMitigation=disable-or-version-filter-structural-action
`
- `path=layoutUsedRectEnsureLayout caller=layout/display-loop-sync synchronous=true versioned=difficult-same-object mediated=internal-mediation-only classification=unknown transitionRisk=partial-layout-response requiredMitigation=serialize-layout-or-precommit-layout-snapshot
`
- `path=glyphQueries caller=layout/display-loop-sync synchronous=true versioned=difficult-same-object mediated=internal-mediation-only classification=unknown transitionRisk=mixed-storage-layout requiredMitigation=block-or-version-layout-queries
`
- `path=caretGeometry caller=first-responder/display-sync synchronous=true versioned=possible-provider-snapshot mediated=possible-internal-wrapper classification=documented-unsafe-currently transitionRisk=caret-from-mixed-layout requiredMitigation=versioned-caret-snapshot
`
- `path=focusFirstResponder caller=window/system-async synchronous=false versioned=token-check-possible mediated=mediation-possible classification=unknown transitionRisk=focus-change-during-transition requiredMitigation=serialize-transition-with-focus-boundary
`
- `path=hitTesting caller=mouse/display-sync synchronous=true versioned=possible-if-layout-versioned mediated=internal-mediation-only classification=documented-unsafe-currently transitionRisk=hit-index-from-mixed-layout requiredMitigation=versioned-layout-hit-test
`
- `path=storageDelegateCallback caller=AppKit-callback synchronous=false versioned=deferrable mediated=delegate-wrapper classification=mediated-partially transitionRisk=callback-still-fires requiredMitigation=version-defer-processing-no-suppression-claim
`
- `path=layoutDelegateCallback caller=AppKit-callback synchronous=false versioned=deferrable mediated=delegate-wrapper classification=mediated-partially transitionRisk=callback-still-fires requiredMitigation=version-defer-processing
`
- `path=insertText caller=real-input-sync synchronous=true versioned=not-applicable-input-blocked mediated=input-boundary-controller classification=blocked-required transitionRisk=input-during-transition requiredMitigation=block-until-boundary-ready
`
- `path=setMarkedText caller=IME-client-sync synchronous=true versioned=not-applicable-input-blocked mediated=input-boundary-controller classification=blocked-required transitionRisk=pending-composition-crosses-epoch requiredMitigation=cancel-or-block-never-auto-commit
`
- `path=paste caller=real-input-sync synchronous=true versioned=not-applicable-input-blocked mediated=input-boundary-controller classification=blocked-required transitionRisk=paste-crosses-transition requiredMitigation=finalize-before-transition
`
- `path=undoRedo caller=user/menu-sync synchronous=true versioned=canonical-inverse-versioned-required mediated=undo-boundary-controller classification=documented-unsafe-currently transitionRisk=selection-restore-stale requiredMitigation=break-coalescing-remap-selection
`
- `path=openSaveRevert caller=document-lifecycle-sync synchronous=true versioned=document-revision-versioned mediated=document-controller-boundary classification=unknown transitionRisk=io-during-transition requiredMitigation=serialize-document-lifecycle
`
- `path=displayInvalidation caller=runloop-async synchronous=false versioned=token-ordering-possible mediated=render-controller classification=mediated-partially transitionRisk=display-before-complete-state requiredMitigation=invalidate-only-after-coherent-commit
`
- `path=accessibilityNotifications caller=accessibility-post-explicit synchronous=false versioned=postcommit-token-possible mediated=notification-controller classification=mediated-partially transitionRisk=misleading-post-on-failure requiredMitigation=post-only-after-success
`

## Unsafe/unknown summary

Documented unsafe current paths include synchronous accessibility reads, caret geometry, hit testing, and undo/redo selection restoration. Unknown/minimum-probe paths include layout `usedRect`/glyph queries, focus/first-responder interleaving, real AT custom action behavior, and document lifecycle serialization. Input paths are classified blocked-required until their existing input-boundary controller is integrated. Storage/layout callbacks are only partially mediated because callbacks still fire even when processing can be version-deferred.
