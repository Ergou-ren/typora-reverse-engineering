# Accessibility notification narrowing matrix (phase134)

- `mode=success successPostOrder=valueChanged-after-complete;focusedUIElementChanged-after-complete tokenConsistent=true posts=2 misleadingRejectedPost=false completeAfterOnly=true postingObservability=true realATReceipt=unproven activationBlocking=true closedRows=accessibilityNotifications productionCallSites=0
`
- `mode=reject successPostOrder=valueChanged-after-complete;focusedUIElementChanged-after-complete tokenConsistent=true posts=0 misleadingRejectedPost=false completeAfterOnly=true postingObservability=true realATReceipt=unproven activationBlocking=true closedRows=accessibilityNotifications productionCallSites=0
`
- `mode=failure successPostOrder=valueChanged-after-complete;focusedUIElementChanged-after-complete tokenConsistent=true posts=0 misleadingRejectedPost=false completeAfterOnly=true postingObservability=true realATReceipt=unproven activationBlocking=true closedRows=accessibilityNotifications productionCallSites=0
`

Posting ordering is controlled and post-commit-only; reject/failure emits no misleading notification. Observability is not real AT receipt. If productionDisabledReady becomes true, it means only controlled-harness readiness for a disabled spike, not activation readiness.
