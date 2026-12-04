# Layout/accessibility observer version-gating matrix (phase113)

Machine evidence from custom probe scenario `layout-accessibility-gating-matrix`. This is a narrow feasibility probe only; production rendering/editing/input/accessibility behavior is unchanged.

## Matrix

- `layout-callback classification=callback-deferrable observed=true count=1 evidence=didCompleteLayout atEnd=true versionCheck=can-defer-work suppression=false
`
- `layout-read classification=read-impossible-without-stale-response syncCaller=usedRect/ensureLayout partialRisk=layout-may-reflect-current-storage mitigation=precommit-snapshot-or-postcommit-only
`
- `accessibility-value classification=read-impossible-without-stale-response syncCaller=AXValue valueUTF16=7 mitigation=versioned-precommit-snapshot-never-partial
`
- `accessibility-range classification=read-impossible-without-stale-response syncCaller=AXSelectedTextRange/AXRangeForLine selected=7,0 line=0,7 mitigation=versioned-precommit-snapshot-never-partial
`
- `accessibility-custom-action classification=read-deferrable-but-not-at-evidence actions=Structural Edit Intent note=action-list-can-be-filtered-by-version-real-user-invocation-unproven
`
- `atomic-impact callbacksMayDefer=true synchronousReads=require-precommit-versioned-snapshot ordering=block-external-entry-before-storage-mutation;complete-commit;invalidate;release suppressionNotProven=true
`

## Atomic execution impact

`NSLayoutManager` completion callbacks are observable and their work can be version-deferred, but callbacks still fire, so this is not suppression. Synchronous layout and accessibility reads cannot truly defer because callers expect immediate values. A future atomic implementation must either block external entry before mutation or serve a versioned pre-commit snapshot, never a partial response; after commit it must invalidate and release consistently. Accessibility custom action exposure can be filtered by version, but this is not real AT/user invocation evidence.
