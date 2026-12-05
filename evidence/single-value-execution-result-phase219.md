# Final unified artifact validation result (phase219)

## Verdict

**Unified artifact validation pass for the narrow controlled scenario.** Exactly one approved runtime-facing `value` request reached the validated disposable target exactly once. All required artifact labels were present in one hash-chained bundle, target-side provenance was machine-attributed as `runtime-caller`, actual-run `singleValue=pass` comparator output was present, negative controls were isolated/post-teardown and uncontaminated, and teardown/capability consumption/stale invalidation were captured. No repeat execution was performed.

## Machine preflight

- approvedCommit: `765afba98eccb9f8cd616653fe7bdb8e52a27600`
- approvedRunbookHash: `b1703945a4f12f2`
- approvalToken: `104beada3a8ed0c3`
- currentHead at execution: `6686d2bd7e7e7185ff521c299089d9caf818169c`
- implementation diff count: `0`
- dry-run export readiness: pass
- required labels preflight: pass
- negative isolation ordering preflight: pass

## Raw execution output

```
orchestration=executed inquiries=1 artifactBundle=bundleArtifact=2|label=manifest|payload=head=6686d2bd7e7e7185ff521c299089d9caf818169c_approvedCommit=765afba98eccb9f8cd616653fe7bdb8e52a27600_diff=0|payloadHash=a65551e2bf49c84a|chain=3ad8f27715e42f3e;bundleArtifact=2|label=lookup|payload=lookup=found_pid=83487_trusted=true_targetHashMatch=true_epochMatch=true_targetMatches=1_bindingHash=de41e53e47b639ff_provenance=independent-helper_error=none_inquiryCount=0_requestedAttributes=AXChildren/AXIdentifier_valueAttributeRequests=0_valueInquiry=not-performed_actions=not-performed_evidence=helper-instrumented-self-report|payloadHash=c4816b60bd15342c|chain=35d2ce18f8824459;bundleArtifact=2|label=positive|payload=positive=performed_error=none_responseHash=ff4ddc48cc2d2b8f_inquiryCount=1_valueAttributeRequests=1_evidence=cross-process-corroboration|payloadHash=74e32ab9bf67365c|chain=eadafb87ec958de1;bundleArtifact=2|label=targetEvents|payload=probeEvent=1_seq=1_scenario=fixture-instrumentation_provenance=runtime-caller_entry=children_thread=main_epoch=1_transitionState=preparing_reentrant=false_result=empty_valueHash=904fefb3d01cb2ae_directRef=false_platformOwned=false_notes=runtime-ax-stack;probeEvent=1_seq=2_scenario=fixture-instrumentation_provenance=runtime-caller_entry=children_thread=main_epoch=1_transitionState=preparing_reentrant=false_result=empty_valueHash=904fefb3d01cb2ae_directRef=false_platformOwned=false_notes=runtime-ax-stack;probeEvent=1_seq=3_scenario=fixture-instrumentation_provenance=runtime-caller_entry=value_thread=main_epoch=1_transitionState=preparing_reentrant=false_result=value_valueHash=7ce4fd9430e80cea_directRef=false_platformOwned=false_notes=runtime-ax-stack|payloadHash=aa4967d37d9ae860|chain=f156c0830adf70e;bundleArtifact=2|label=cache|payload=cacheArtifact=1_seq=1_epoch=1_transitionState=preparing_kind=write_valueHash=3db41b2a3cab4806;cacheArtifact=1_seq=2_epoch=1_transitionState=preparing_kind=read_valueHash=3db41b2a3cab4806;cacheArtifact=1_seq=3_epoch=1_transitionState=committed_kind=commit_valueHash=3c0d17bad169557b;cacheArtifact=1_seq=4_epoch=1_transitionState=committed_kind=invalidate_valueHash=3c0d17bad169557b/artifactHash=448559f49b249988|payloadHash=8c651a594eb1700e|chain=b822aeae8b502e94;bundleArtifact=2|label=async|payload=asyncArtifact=1_seq=1_epoch=1_transitionState=preparing_kind=callback_thread=main_reentrant=false_critical=true;asyncArtifact=1_seq=2_epoch=1_transitionState=committed_kind=commit_thread=main_reentrant=false_critical=true/artifactHash=7dd9b32e91d156ca|payloadHash=6a29f1fea2f3891c|chain=34abb627f74f531d;bundleArtifact=2|label=comparators|payload=cache=pass;async=pass;singleValue=pass;evidence=cross-process-corroboration+fixture-comparator|payloadHash=fc4de04c391e9568|chain=d6e504b7fba067f1;bundleArtifact=2|label=teardown|payload=cursorBefore=0_cursorAfter=1_stale=true_consumed=true|payloadHash=5902f7b500a87c0|chain=663ad9c1e4839619;bundleArtifact=2|label=negativeControls|payload=row=runtime-unsupported-action_output=negative=performed/error=none/unsupportedResult=nil/actionError=0/unsupportedAttributeRequests=1/actionAttempts=1/valueAttributeRequests=0/inquiryCount=0/evidence=runtime-facing-negative_runtimeFacing=true_runtimeProvenance=true_failClosed=true_mutation=false_partialVisible=false_pass=true;row=runtime-negative-matrix_wrongEpoch=true_duplicate=true_stale=true_pass=true;row=runtime-outside-bypass_outsideHost=true_hierarchyBypass=true_outsideOutput=negative=blocked/error=wrong-target-or-epoch/targetMatches=1/unsupportedAttributeRequests=0/actionAttempts=0/inquiryCount=0_bypassOutput=negative=blocked/error=hierarchy-bypass/targetMatches=1/unsupportedAttributeRequests=0/actionAttempts=0/inquiryCount=0_pass=true;row=fixture-insufficient-negative-controls_unknown=true_direct=true_mixedHardFail=true_directObjectRefs=platform-inexpressible-cross-process_runtimeCoverage=runtime-for-outside-bypass-fixture-for-mixed_pass=true_productionCallSites=0|payloadHash=98fc9deedefa79a9|chain=be795e9be88a519b|bundleHash=8bba5a5abb8f202f bundleHash=9a41d292143c5b41 pass=true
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
| target event provenance | pass (`runtime-caller` for children/value) |
| target event evidence | pass; redacted and exactly one value entry |
| canonical text leak | pass (hashes/redacted payloads only) |
| cache artifact/comparator | pass |
| async artifact/comparator | pass |
| singleValue actual-run comparator | pass (`singleValue=pass`) |
| negative controls isolation/validity | pass; no duplicate contamination |
| capability consumption | pass |
| teardown/stale invalidation | pass |
| unknown provenance/ordering/duplicate/stale/wrong epoch/mixed/unsupported mutation/missing invalidation/helper-target inconsistency/missing artifact/canonical leak/extra inquiry | no violation observed |
| unified artifact package | pass for this narrow controlled scenario |

## Artifact hashes

- inner bundleHash: `8bba5a5abb8f202f`
- final printed bundleHash: `9a41d292143c5b41`
- lookup payloadHash: `c4816b60bd15342c`
- positive payloadHash: `74e32ab9bf67365c`
- targetEvents payloadHash: `aa4967d37d9ae860`
- comparators payloadHash: `fc4de04c391e9568`
- negativeControls payloadHash: `98fc9deedefa79a9`

## Interpretation and limits

This closes the narrow one-value/one-target/one-run controlled harness artifact chain. It does not establish production architecture correctness and must not be extrapolated. The evidence class remains **cross-process corroboration plus fixture comparator evidence only**. It does not prove OS-level mediation, real AppKit cache/async behavior, AT receipt, observer closure, production readiness, activation readiness, or atomic behavior. Conditional GO remains suspended; production integration/activation remain no-go. The inquiry loop is now closed.
