# Accessibility/caret notification feasibility matrix (phase118)

Machine evidence from custom probe scenario `notification-feasibility-matrix`. DEBUG-only isolated-instance probe; production behavior unchanged.

## Matrix

- `mode=success posts=4 invoked=true orderingOK=true tokenOK=true misleadingRejectedPost=false object=isolated-surface observablePosting=true realATReceipt=unproven caretNotification=focusedUIElementChanged-feasible hitTesting=custom-only-sufficient-for-synchronous-layout-derived-hit-testing noHigherPlatformNotificationKnown=true productionCallSites=0
`
- `mode=reject posts=0 invoked=false orderingOK=true tokenOK=true misleadingRejectedPost=false object=isolated-surface observablePosting=true realATReceipt=unproven caretNotification=focusedUIElementChanged-feasible hitTesting=custom-only-sufficient-for-synchronous-layout-derived-hit-testing noHigherPlatformNotificationKnown=true productionCallSites=0
`
- `mode=failure posts=0 invoked=false orderingOK=true tokenOK=true misleadingRejectedPost=false object=isolated-surface observablePosting=true realATReceipt=unproven caretNotification=focusedUIElementChanged-feasible hitTesting=custom-only-sufficient-for-synchronous-layout-derived-hit-testing noHigherPlatformNotificationKnown=true productionCallSites=0
`

## Interpretation

`NSAccessibility.post(element:notification:)` can be invoked after an isolated successful transition for `.valueChanged` and `.focusedUIElementChanged`, in post-commit order and with the post-commit token. Reject/failure paths send no misleading post-commit notification. Observable posting is not evidence that a real assistive-technology client received or processed the notification. Hit-testing is synchronously derived from current layout in this surface, so custom invalidation is sufficient internally; no higher-level platform hit-testing notification is known to be required. Production integration remains no-go.
