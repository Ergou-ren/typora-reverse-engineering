# Isolated-instance real commit execution matrix (phase116)

Machine evidence from custom probe scenario `isolated-real-commit-matrix`. DEBUG-only spike; production call sites remain 0 and production behavior unchanged.

## Matrix

- `mode=success isolatedInstance=true productionCallSites=0 transitionReal=true unchangedOnFailure=true tokenTransition=true mediatedDuringMutation=true callbacks=1 callbackEvidence=state=precommit-active beforeCoherent=true directUTF16=11 layoutCallbacks=1 releaseCoherent=true partialProviderRead=false observerSuppression=false atSupport=unproven rollback=destroy-isolated-instance
`
- `mode=reject isolatedInstance=true productionCallSites=0 transitionReal=true unchangedOnFailure=true tokenTransition=true mediatedDuringMutation=true callbacks=0 callbackEvidence=none layoutCallbacks=0 releaseCoherent=true partialProviderRead=false observerSuppression=false atSupport=unproven rollback=destroy-isolated-instance
`
- `mode=failure isolatedInstance=true productionCallSites=0 transitionReal=true unchangedOnFailure=true tokenTransition=true mediatedDuringMutation=true callbacks=0 callbackEvidence=none layoutCallbacks=0 releaseCoherent=true partialProviderRead=false observerSuppression=false atSupport=unproven rollback=destroy-isolated-instance
`

## Interpretation

The success row performs a real storage/attribution transition inside a newly created isolated surface/document. The storage callback fires during mutation, but provider-mediated reads return the coherent pre-commit snapshot (`beforeCoherent=true`); layout callback firing is also recorded. Reject/failure rows perform no partial commit and release the unchanged before snapshot. Rollback is destruction of the isolated instance. This does not prove global observer suppression, accessibility-client behavior, or production parity.
