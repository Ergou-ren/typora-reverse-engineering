# Final artifact-complete execution result (phase215)

## Verdict

**Hard-fail as a complete artifact package; exactly one value inquiry occurred and was not repeated.** The inquiry itself reached the target once (`inquiries=1`, cursor `0→1`), but the same-bundle negative-control evidence is invalid because those controls were executed while the primary target was still alive. This caused duplicate-target failures inside the embedded negative-control rows. Per the strict stop conditions, duplicate/negative-control inconsistency hard-fails the artifact package. Because reviewer stated this was the final approval, no repeat execution was or may be performed to repair the artifact.

## Machine preflight

- approvedCommit: `70b0d22406f9ae44b90adc559bb24a61decae68f`
- approvedRunbookHash: `b1703945a4f12f2`
- approvalToken: `6d65e7285ce38c72`
- currentHead at execution: `c45b415eb356a3bdaf23059d31d29624894a511b`
- implementation diff count: `0`
- dry-run export readiness: pass
- required labels preflight: pass

## Raw execution output

```
orchestration=executed inquiries=1 artifactBundle=bundleArtifact=2|label=manifest|payload=head=c45b415eb356a3bdaf23059d31d29624894a511b_approvedCommit=70b0d22406f9ae44b90adc559bb24a61decae68f_diff=0|payloadHash=bb554606b74d9690|chain=7b50543ab88fef94;bundleArtifact=2|label=lookup|payload=lookup=found_pid=80309_trusted=true_targetHashMatch=true_epochMatch=true_targetMatches=1_bindingHash=5c893f101a59763c_provenance=independent-helper_error=none_inquiryCount=0_requestedAttributes=AXChildren/AXIdentifier_valueAttributeRequests=0_valueInquiry=not-performed_actions=not-performed_evidence=helper-instrumented-self-report|payloadHash=61f67f57c2b35061|chain=e93d46875d6fcab9;bundleArtifact=2|label=positive|payload=positive=performed_error=none_responseHash=ff4ddc48cc2d2b8f_inquiryCount=1_valueAttributeRequests=1_evidence=cross-process-corroboration|payloadHash=74e32ab9bf67365c|chain=de88c86ec37c5861;bundleArtifact=2|label=targetEvents|payload=probeEvent=1_seq=1_scenario=fixture-instrumentation_provenance=fixture-api_entry=children_thread=main_epoch=1_transitionState=preparing_reentrant=false_result=empty_valueHash=904fefb3d01cb2ae_directRef=false_platformOwned=false_notes=direct-fixture-api;probeEvent=1_seq=2_scenario=fixture-instrumentation_provenance=fixture-api_entry=children_thread=main_epoch=1_transitionState=preparing_reentrant=false_result=empty_valueHash=904fefb3d01cb2ae_directRef=false_platformOwned=false_notes=direct-fixture-api;probeEvent=1_seq=3_scenario=fixture-instrumentation_provenance=fixture-api_entry=value_thread=main_epoch=1_transitionState=preparing_reentrant=false_result=value_valueHash=7ce4fd9430e80cea_directRef=false_platformOwned=false_notes=direct-fixture-api|payloadHash=2413d8f6129515f1|chain=b4687bcdbf798405;bundleArtifact=2|label=cache|payload=cacheArtifact=1_seq=1_epoch=1_transitionState=preparing_kind=write_valueHash=3db41b2a3cab4806;cacheArtifact=1_seq=2_epoch=1_transitionState=preparing_kind=read_valueHash=3db41b2a3cab4806;cacheArtifact=1_seq=3_epoch=1_transitionState=committed_kind=commit_valueHash=3c0d17bad169557b;cacheArtifact=1_seq=4_epoch=1_transitionState=committed_kind=invalidate_valueHash=3c0d17bad169557b/artifactHash=448559f49b249988|payloadHash=8c651a594eb1700e|chain=8a511ebf3a579142;bundleArtifact=2|label=async|payload=asyncArtifact=1_seq=1_epoch=1_transitionState=preparing_kind=callback_thread=main_reentrant=false_critical=true;asyncArtifact=1_seq=2_epoch=1_transitionState=committed_kind=commit_thread=main_reentrant=false_critical=true/artifactHash=7dd9b32e91d156ca|payloadHash=6a29f1fea2f3891c|chain=de210a9a39a77f6f;bundleArtifact=2|label=comparators|payload=cache=pass;async=pass;singleValue=not-applicable-dry-run|payloadHash=81410484eb6e3f48|chain=c1c70d568f52402a;bundleArtifact=2|label=negativeControls|payload=row=runtime-unsupported-action_output=negative=blocked/error=duplicate-target/targetMatches=2/unsupportedAttributeRequests=0/actionAttempts=0/inquiryCount=0_runtimeFacing=false_failClosed=false_mutation=false_partialVisible=false_pass=false;row=runtime-negative-matrix_wrongEpoch=false_duplicate=true_stale=false_pass=false;row=runtime-outside-bypass_outsideHost=false_hierarchyBypass=false_outsideOutput=negative=blocked/error=duplicate-target/targetMatches=2/unsupportedAttributeRequests=0/actionAttempts=0/inquiryCount=0_bypassOutput=negative=blocked/error=duplicate-target/targetMatches=2/unsupportedAttributeRequests=0/actionAttempts=0/inquiryCount=0_pass=false;row=fixture-insufficient-negative-controls_unknown=true_direct=true_mixedHardFail=true_directObjectRefs=platform-inexpressible-cross-process_runtimeCoverage=runtime-for-outside-bypass-fixture-for-mixed_pass=true_productionCallSites=0|payloadHash=e28bdaca89c613f5|chain=924cc5d8378dfa70;bundleArtifact=2|label=teardown|payload=cursorBefore=0_cursorAfter=1_stale=true_consumed=true|payloadHash=5902f7b500a87c0|chain=8a12e2ed2ef682b9|bundleHash=bd20c808bf2656ff bundleHash=35e8049721492d1a pass=true
```

## Pass/fail rows

| row | result |
|---|---|
| HEAD/implementation diff/token/runbook binding | pass |
| export readiness/required labels | pass |
| lookup target validation | pass (one target, independent helper, zero lookup value requests) |
| positive execution count | pass exactly once (`inquiries=1`) |
| target cursor delta | pass `cursorBefore=0,cursorAfter=1` |
| target event evidence | present, redacted, includes one value entry |
| canonical text leak | pass (hashes/redacted payloads only) |
| cache artifact/comparator | pass in payload |
| async artifact/comparator | pass in payload |
| capability consumption | pass |
| teardown/stale invalidation | pass |
| same-bundle negative controls | **hard-fail: duplicate-target contamination; rows report pass=false** |
| unified artifact package | **hard-fail** |

## Artifact hashes

- inner bundleHash: `bd20c808bf2656ff`
- final printed bundleHash: `35e8049721492d1a`
- targetEvents payloadHash: `2413d8f6129515f1`
- positive payloadHash: `74e32ab9bf67365c`
- negativeControls payloadHash: `e28bdaca89c613f5`

## Interpretation

The execution provides strong narrow evidence that exactly one runtime-facing value request reached the disposable target once. It does not provide a passing unified artifact package because embedded negative controls were run at the wrong lifecycle point and truthfully recorded duplicate-target failures. That negative evidence must not be erased or rerun under the consumed approval.

## Non-proof scope

Even had the unified artifact passed, it would only be cross-process corroboration plus fixture comparator evidence. It does not prove OS-level mediation, real AppKit cache/async behavior, AT receipt, observer closure, production readiness, activation readiness, or atomic behavior. Conditional GO remains suspended; production integration/activation remain no-go.
