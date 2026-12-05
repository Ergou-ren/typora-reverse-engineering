# ProjectionTransitionCoordinator/version-gate matrix (phase112)

Compile-time/debug-only infrastructure evidence from custom probe scenario `transition-coordinator-version-gate-matrix`. Coordinator is compiled only in DEBUG probe code, defaults `enabled=false`, has zero production call sites, and never executes a transition.

## Matrix

- `coordinator-success enabled=false outcome=prepared-not-executed rollback=remove-or-revert-disabled-coordinator;no-runtime-rollback execution=not-executed
`
- `coordinator-reject-incomplete enabled=false outcome=rejected-incomplete-bundle rollback=none-required execution=not-executed
`
- `coordinator-reject-input enabled=false outcome=rejected-input-boundary rollback=none-required execution=not-executed
`
- `coordinator-failure enabled=false outcome=rejected-failure-injected rollback=none-required execution=not-executed
`
- `coordinator-disabled-gate compileTimeDebug=true enabled=false productionCallSites=0 storageUnchanged=true canonicalUnchanged=true accessibilityUnchanged=true
`
- `observer-version-gate callbackInvoked=true callbackCount=1 callbackEvidence=didProcess range=0,7 delta=2 utf16=7 deferrableByVersionCheck=true deferred=1 processedDuringPrepare=0 releasedAfterCommitToken=1 suppression=false accessibilityObserverCoverage=unknown layoutObserverCoverage=unknown hardGap=real-appkit-observer-suppression-unproven gateTokenFinal=after-token
`

## Observer feasibility result

A real `NSTextStorage` delegate callback is invoked during editing and can apply a version-token check to defer work: the probe callback was deferred during the simulated prepare token and released after the post-commit token. This proves deferrable callback logic is possible for this callback shape, but it does **not** prove suppression: the callback still fires, layout and accessibility observer coverage remain unknown, and real AppKit observer suppression is still a hard evidence gap.

Rollback remains remove/revert of the disabled coordinator; there is no runtime rollback because no transition executes.
