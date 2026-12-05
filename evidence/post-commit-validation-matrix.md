# Post-commit validation and notification coverage matrix (phase117)

Machine evidence from custom probe scenario `post-commit-validation-matrix`. DEBUG-only isolated-instance spike; production call sites remain 0.

## Matrix

- `row=lf mode=success storageOK=true utf16=11 attributionStrongRuns=1 accessibilityOK=true selected=0,0 line0=0,11 layoutOK=true height=16 caretW=2 hit=0 tokenOK=true storageCallbacks=1 layoutCallbacks=1 explicitInvalidations=3 missingNotifications=accessibility-posting-unverified,caret-notification-unverified,hit-testing-invalidation-custom-only productionCallSites=0 atSupport=unproven partialCommit=false
`
- `row=lf mode=reject storageOK=true utf16=10 attributionStrongRuns=1 accessibilityOK=true selected=0,0 line0=0,10 layoutOK=true height=16 caretW=2 hit=0 tokenOK=true storageCallbacks=0 layoutCallbacks=0 explicitInvalidations=0 missingNotifications=accessibility-posting-unverified,caret-notification-unverified,hit-testing-invalidation-custom-only productionCallSites=0 atSupport=unproven partialCommit=false
`
- `row=lf mode=failure storageOK=true utf16=10 attributionStrongRuns=1 accessibilityOK=true selected=0,0 line0=0,10 layoutOK=true height=16 caretW=2 hit=0 tokenOK=true storageCallbacks=0 layoutCallbacks=0 explicitInvalidations=0 missingNotifications=accessibility-posting-unverified,caret-notification-unverified,hit-testing-invalidation-custom-only productionCallSites=0 atSupport=unproven partialCommit=false
`
- `row=crlf mode=success storageOK=true utf16=17 attributionStrongRuns=1 accessibilityOK=true selected=0,0 line0=0,13 layoutOK=true height=32 caretW=2 hit=0 tokenOK=true storageCallbacks=1 layoutCallbacks=1 explicitInvalidations=3 missingNotifications=accessibility-posting-unverified,caret-notification-unverified,hit-testing-invalidation-custom-only productionCallSites=0 atSupport=unproven partialCommit=false
`
- `row=crlf mode=reject storageOK=true utf16=16 attributionStrongRuns=1 accessibilityOK=true selected=0,0 line0=0,12 layoutOK=true height=32 caretW=2 hit=0 tokenOK=true storageCallbacks=0 layoutCallbacks=0 explicitInvalidations=0 missingNotifications=accessibility-posting-unverified,caret-notification-unverified,hit-testing-invalidation-custom-only productionCallSites=0 atSupport=unproven partialCommit=false
`
- `row=crlf mode=failure storageOK=true utf16=16 attributionStrongRuns=1 accessibilityOK=true selected=0,0 line0=0,12 layoutOK=true height=32 caretW=2 hit=0 tokenOK=true storageCallbacks=0 layoutCallbacks=0 explicitInvalidations=0 missingNotifications=accessibility-posting-unverified,caret-notification-unverified,hit-testing-invalidation-custom-only productionCallSites=0 atSupport=unproven partialCommit=false
`
- `row=unicode mode=success storageOK=true utf16=11 attributionStrongRuns=1 accessibilityOK=true selected=0,0 line0=0,11 layoutOK=true height=16 caretW=2 hit=0 tokenOK=true storageCallbacks=1 layoutCallbacks=1 explicitInvalidations=3 missingNotifications=accessibility-posting-unverified,caret-notification-unverified,hit-testing-invalidation-custom-only productionCallSites=0 atSupport=unproven partialCommit=false
`
- `row=unicode mode=reject storageOK=true utf16=10 attributionStrongRuns=1 accessibilityOK=true selected=0,0 line0=0,10 layoutOK=true height=16 caretW=2 hit=0 tokenOK=true storageCallbacks=0 layoutCallbacks=0 explicitInvalidations=0 missingNotifications=accessibility-posting-unverified,caret-notification-unverified,hit-testing-invalidation-custom-only productionCallSites=0 atSupport=unproven partialCommit=false
`
- `row=unicode mode=failure storageOK=true utf16=10 attributionStrongRuns=1 accessibilityOK=true selected=0,0 line0=0,10 layoutOK=true height=16 caretW=2 hit=0 tokenOK=true storageCallbacks=0 layoutCallbacks=0 explicitInvalidations=0 missingNotifications=accessibility-posting-unverified,caret-notification-unverified,hit-testing-invalidation-custom-only productionCallSites=0 atSupport=unproven partialCommit=false
`

## Interpretation

Success rows mutate real storage/attribution in an isolated instance and remain coherent across storage text, attribution, accessibility reads, layout geometry, caret/hit-testing, and version token transition. Reject/failure rows do not mutate and therefore produce no callbacks or invalidations. Storage/layout callbacks are observable. Explicit custom invalidation hooks exist for caret geometry, hit-testing, accessibility, and layout. Gaps: accessibility notification posting is unverified, caret notifications are unverified, and hit-testing invalidation remains custom-only. This isolated evidence is not production activation evidence and does not prove real AT/user support.
