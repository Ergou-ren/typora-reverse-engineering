# Single-value inquiry immutable runbook / artifact capture design (phase203)

Design only. No inquiry execution, production integration, activation, observer-closure claim, or AT-support claim. `productionCallSites=0`; conditional GO remains suspended.

## Execution gate

Execution is **reviewer-approval gated**. No positive value inquiry may run until review session explicitly returns an approval record in this format:

```json
{
  "approval": "single-value-inquiry-v1",
  "approvedBy": "review-session",
  "approvalId": "opaque-id",
  "approvedCommit": "full-sha",
  "approvedRunbookHash": "hex",
  "scope": "one-value-attribute-one-disposable-target",
  "expiresAfterRun": true
}
```

Any missing/expired/wrong-commit/wrong-runbook-hash approval hard-fails before execution. Approval does not restore conditional GO and does not authorize production integration/activation.

## Exact runbook

1. Record immutable pre-run manifest: commit SHA, runbook hash, approval record, runID, opaque capability transport hash, epoch, parent pid, helper command, schema version, artifact destination.
2. Create disposable facade/host/proxy with metadata-only run identity; verify no canonical text/direct object reference/raw capability appears in metadata.
3. Launch independent helper in lookup-only mode; capture stdout/stderr/exit status, pid, permission state, requested attributes, AX error taxonomy, targetMatches, runHash/epoch/bindingHash, and helper artifact hash.
4. Validate lookup hard gates: exactly one target, canonical runtime-host hierarchy, correct runHash/epoch/binding, no duplicate, no stale, no outside/bypass, zero value attribute requests, zero actions.
5. Consume single-use capability only after lookup validation; capture registry transition evidence.
6. Snapshot target immutable log cursor, cache artifact hash/events, async artifact hash/events before inquiry.
7. Execute exactly one `value` attribute request through independent helper if and only if approval is valid. No action and no additional attribute may be requested.
8. Capture helper response class/hash, AX error taxonomy, sequence/timestamp diagnostics, and client-side artifact hash. Raw canonical text must not be stored.
9. Capture target immutable log cursor/events after response, cache artifact/events, async artifact/events, mutation/no-partial-visible-state flags, thread/reentrancy fields, provenance and error taxonomy.
10. Run single-value comparator, cache comparator, async comparator, provenance classifier, duplicate/stale/wrong-epoch/outside/bypass negative controls.
11. Teardown target; verify stale invalid/no rediscovery/no resurrection and capture teardown artifact.
12. Write final immutable artifact bundle and bundle hash; verdict is pass, hard-fail, or insufficient-evidence.

## Artifact bundle schema

```json
{
  "schema": "single-value-inquiry-artifact-v1",
  "manifest": {"commitSha":"hex","runbookHash":"hex","approvalHash":"hex","runHash":"hex","epoch":0},
  "helper": {"pid":0,"stdoutHash":"hex","stderrHash":"hex","exitStatus":0,"permissionState":"trusted|untrusted-or-denied|unknown","requestedAttributes":[],"axErrorTaxonomy":"none","valueAttributeRequests":0,"actionAttempts":0},
  "target": {"logCursorBefore":0,"logCursorAfter":0,"eventHashes":[],"cacheArtifactHash":"hex","asyncArtifactHash":"hex","mutation":false,"partialVisibleState":false},
  "negativeControls": {"wrongEpoch":"pass|hard-fail|not-run","duplicate":"pass|hard-fail|not-run","stale":"pass|hard-fail|not-run","outsideHost":"pass|hard-fail|not-run","hierarchyBypass":"pass|hard-fail|not-run","unsupported":"pass|hard-fail|not-run"},
  "comparators": {"singleValue":"pass|hard-fail|insufficient-evidence","cache":"pass|hard-fail","async":"pass|hard-fail"},
  "teardown": {"invalid":true,"rediscoveryBlocked":true,"artifactHash":"hex"},
  "evidenceClass": "cross-process-corroboration+fixture-comparator",
  "notEvidence": ["os-level-proof","at-receipt","observer-closure","production-readiness","activation-readiness"],
  "verdict": "pass|hard-fail|insufficient-evidence"
}
```

## Success/failure/abort conditions

Pass requires every hard gate above, coherent `(seq,epoch,transitionState)` ordering, correct pre/post state class, post-commit-only visibility, cache invalidation, unambiguous async ordering, fail-closed negatives, and complete artifact hashes/cursors.

Hard-fail on unknown provenance, helper/target inconsistency, missing artifact/hash/cursor, duplicate target, wrong/stale epoch, outside host, hierarchy bypass, mixed visible state, ordering ambiguity, reentrancy or wrong thread, mutation/action, additional attribute request, missing invalidation, inconsistent duplicates, unsupported behavior, teardown resurrection, or any production call site.

Abort before inquiry on invalid approval, untrusted/unknown permission, corrupt transport, lookup failure, artifact write failure, or comparator harness inconsistency. Abort after inquiry still requires teardown evidence.

## Evidence class

A passing artifact would be **cross-process corroboration plus fixture comparator evidence only**. It is not OS-level proof, does not prove real AppKit cache/async behavior, AT receipt, observer closure, production readiness, activation readiness, or atomic behavior.
