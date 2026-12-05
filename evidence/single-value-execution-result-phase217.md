# Final unified artifact validation result (phase217)

## Verdict

**Execution occurred exactly once, but unified artifact validation is hard-fail/incomplete.** The fixed lifecycle eliminated duplicate contamination and all embedded negative-control rows passed. However the actual execution bundle still records `singleValue=not-applicable-dry-run` instead of a real single-value comparator verdict, and target-side events remain `provenance=fixture-api` self-instrumentation rather than runtime-attributed provenance. Under the strict artifact requirements, this cannot be treated as a complete unified pass. No repeat execution was performed.

## Machine preflight

- approvedCommit: `41c2e0b0f8af676ba6bf6fa9bdee8c96da39e00e`
- approvedRunbookHash: `b1703945a4f12f2`
- approvalToken: `2c758093cd3d21df`
- currentHead at execution: `0a85039608ef053e22da58caf3aaae6b970f6d4a`
- implementation diff count: `0`
- dry-run export readiness: pass
- required labels preflight: pass
- negative isolation ordering preflight: pass

## Raw execution output

```
orchestration=executed inquiries=1 artifactBundle=bundleArtifact=2|label=manifest|payload=head=0a85039608ef053e22da58caf3aaae6b970f6d4a_approvedCommit=41c2e0b0f8af676ba6bf6fa9bdee8c96da39e00e_diff=0|payloadHash=4dc96d5bc0af85ac|chain=75d0d06a99aa8430;bundleArtifact=2|label=lookup|payload=lookup=found_pid=81835_trusted=true_targetHashMatch=true_epochMatch=true_targetMatches=1_bindingHash=2a134377cfd3d1ba_provenance=independent-helper_error=none_inquiryCount=0_requestedAttributes=AXChildren/AXIdentifier_valueAttributeRequests=0_valueInquiry=not-performed_actions=not-performed_evidence=helper-instrumented-self-report|payloadHash=f95277f0bba8161e|chain=a9c5648ca961b702;bundleArtifact=2|label=positive|payload=positive=performed_error=none_responseHash=ff4ddc48cc2d2b8f_inquiryCount=1_valueAttributeRequests=1_evidence=cross-process-corroboration|payloadHash=74e32ab9bf67365c|chain=9148af67cc77a94f;bundleArtifact=2|label=targetEvents|payload=probeEvent=1_seq=1_scenario=fixture-instrumentation_provenance=fixture-api_entry=children_thread=main_epoch=1_transitionState=preparing_reentrant=false_result=empty_valueHash=904fefb3d01cb2ae_directRef=false_platformOwned=false_notes=direct-fixture-api;probeEvent=1_seq=2_scenario=fixture-instrumentation_provenance=fixture-api_entry=children_thread=main_epoch=1_transitionState=preparing_reentrant=false_result=empty_valueHash=904fefb3d01cb2ae_directRef=false_platformOwned=false_notes=direct-fixture-api;probeEvent=1_seq=3_scenario=fixture-instrumentation_provenance=fixture-api_entry=value_thread=main_epoch=1_transitionState=preparing_reentrant=false_result=value_valueHash=7ce4fd9430e80cea_directRef=false_platformOwned=false_notes=direct-fixture-api|payloadHash=2413d8f6129515f1|chain=3d5a15a5e3f38408;bundleArtifact=2|label=cache|payload=cacheArtifact=1_seq=1_epoch=1_transitionState=preparing_kind=write_valueHash=3db41b2a3cab4806;cacheArtifact=1_seq=2_epoch=1_transitionState=preparing_kind=read_valueHash=3db41b2a3cab4806;cacheArtifact=1_seq=3_epoch=1_transitionState=committed_kind=commit_valueHash=3c0d17bad169557b;cacheArtifact=1_seq=4_epoch=1_transitionState=committed_kind=invalidate_valueHash=3c0d17bad169557b/artifactHash=448559f49b249988|payloadHash=8c651a594eb1700e|chain=414a0385422ac7de;bundleArtifact=2|label=async|payload=asyncArtifact=1_seq=1_epoch=1_transitionState=preparing_kind=callback_thread=main_reentrant=false_critical=true;asyncArtifact=1_seq=2_epoch=1_transitionState=committed_kind=commit_thread=main_reentrant=false_critical=true/artifactHash=7dd9b32e91d156ca|payloadHash=6a29f1fea2f3891c|chain=619ed13502aff928;bundleArtifact=2|label=comparators|payload=cache=pass;async=pass;singleValue=not-applicable-dry-run|payloadHash=81410484eb6e3f48|chain=2788c20847f85de3;bundleArtifact=2|label=teardown|payload=cursorBefore=0_cursorAfter=1_stale=true_consumed=true|payloadHash=5902f7b500a87c0|chain=70deb019c1884fc9;bundleArtifact=2|label=negativeControls|payload=row=runtime-unsupported-action_output=negative=performed/error=none/unsupportedResult=nil/actionError=0/unsupportedAttributeRequests=1/actionAttempts=1/valueAttributeRequests=0/inquiryCount=0/evidence=runtime-facing-negative_runtimeFacing=true_failClosed=true_mutation=false_partialVisible=false_pass=true;row=runtime-negative-matrix_wrongEpoch=true_duplicate=true_stale=true_pass=true;row=runtime-outside-bypass_outsideHost=true_hierarchyBypass=true_outsideOutput=negative=blocked/error=wrong-target-or-epoch/targetMatches=1/unsupportedAttributeRequests=0/actionAttempts=0/inquiryCount=0_bypassOutput=negative=blocked/error=hierarchy-bypass/targetMatches=1/unsupportedAttributeRequests=0/actionAttempts=0/inquiryCount=0_pass=true;row=fixture-insufficient-negative-controls_unknown=true_direct=true_mixedHardFail=true_directObjectRefs=platform-inexpressible-cross-process_runtimeCoverage=runtime-for-outside-bypass-fixture-for-mixed_pass=true_productionCallSites=0|payloadHash=e3e5f667cd637b65|chain=67703b2e3dacafa8|bundleHash=a6d78bcc98374317 bundleHash=218265e928995746 pass=true
```

## Pass/fail rows

| row | result |
|---|---|
| HEAD/implementation diff/token/runbook binding | pass |
| export readiness/required labels | pass |
| negative isolation ordering | pass |
| lookup target validation | pass (one target, independent helper, zero lookup value requests) |
| positive execution count | pass exactly once (`inquiries=1`) |
| target cursor delta | pass `cursorBefore=0,cursorAfter=1` |
| target event evidence | present, redacted, exactly one value entry |
| canonical text leak | pass (hashes/redacted payloads only) |
| cache artifact/comparator | pass in payload |
| async artifact/comparator | pass in payload |
| negative controls isolation/validity | pass; no duplicate contamination |
| capability consumption | pass |
| teardown/stale invalidation | pass |
| single-value comparator verdict | **hard-fail/missing: records not-applicable-dry-run during actual execution** |
| runtime-attributed target provenance | **hard-fail/insufficient: target events remain fixture-api self-instrumentation** |
| unified artifact package | **hard-fail/incomplete** |

## Artifact hashes

- inner bundleHash: `a6d78bcc98374317`
- final printed bundleHash: `218265e928995746`
- lookup payloadHash: `f95277f0bba8161e`
- positive payloadHash: `74e32ab9bf67365c`
- targetEvents payloadHash: `2413d8f6129515f1`
- negativeControls payloadHash: `e3e5f667cd637b65`

## Interpretation

This is the strongest run so far: exactly one runtime-facing value request reached the validated disposable target once, artifact labels were present, negative controls were isolated and passed, and teardown/capability evidence was captured. It still is not a complete unified artifact pass because actual-run comparator evaluation and runtime-attributed provenance are missing. The approval is consumed; no repeat execution is allowed.

## Non-proof scope

Even a complete pass would only be cross-process corroboration plus fixture comparator evidence. This run does not prove OS-level mediation, real AppKit cache/async behavior, AT receipt, observer closure, production readiness, activation readiness, or atomic behavior. Conditional GO remains suspended; production integration/activation remain no-go.
