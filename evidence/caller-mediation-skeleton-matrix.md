# Caller-mediation skeleton matrix (phase126)

Machine evidence from DEBUG-only harness spike. No transition execution, production integration, activation, or AT-support claim.

- `mode=success facade=accessibility-layout-hit-snapshot-provider beforeComplete=true releaseComplete=true partialRead=false transitionExecuted=false notificationsSent=0 misleadingNotification=false bypassInventory=ax-methods-mediatable;layoutManager-direct-internal-bypass;hit-helper-internal-bypass callbacks=version-defer-only suppression=false hardGaps=external-direct-layout-access,document-lifecycle,display-loop,real-at productionCallSites=0 rollback=close-remove-harness-revert
`
- `mode=reject facade=accessibility-layout-hit-snapshot-provider beforeComplete=true releaseComplete=true partialRead=false transitionExecuted=false notificationsSent=0 misleadingNotification=false bypassInventory=ax-methods-mediatable;layoutManager-direct-internal-bypass;hit-helper-internal-bypass callbacks=version-defer-only suppression=false hardGaps=external-direct-layout-access,document-lifecycle,display-loop,real-at productionCallSites=0 rollback=close-remove-harness-revert
`
- `mode=failure facade=accessibility-layout-hit-snapshot-provider beforeComplete=true releaseComplete=true partialRead=false transitionExecuted=false notificationsSent=0 misleadingNotification=false bypassInventory=ax-methods-mediatable;layoutManager-direct-internal-bypass;hit-helper-internal-bypass callbacks=version-defer-only suppression=false hardGaps=external-direct-layout-access,document-lifecycle,display-loop,real-at productionCallSites=0 rollback=close-remove-harness-revert
`

The provider-mediated facade returns coherent before/release snapshots for success/reject/failure. Direct internal layout/hit callers remain bypass risks; external direct layout access, document lifecycle, display loop, and real AT remain hard gaps. Callbacks remain version-defer-only, never suppression.
