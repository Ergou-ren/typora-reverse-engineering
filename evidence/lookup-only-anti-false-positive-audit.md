# Lookup-only evidence quality / anti-false-positive audit (phase191)

Scope: audit only. No runtime value inquiry execution, production integration, activation, observer-closure claim, or AT-support claim. `productionCallSites=0`; conditional GO remains suspended.

## Metadata lookup versus value inquiry

The helper performs real accessibility-client traversal and reads `AXIdentifier` metadata. This is runtime-facing metadata lookup, but it is not a value inquiry because it does not request value/text/selected-text/range attributes and performs no action. Therefore `inquiryCount=0` currently means **value-inquiry count**, not zero accessibility API calls.

However, `inquiryCount=0`, `valueInquiry=not-performed`, and `actions=not-performed` are self-reported helper output. They are consistent with code structure but are not independently measured. This is acceptable only as preliminary lookup evidence, not as strong negative proof.

## Evidence chain audit

| chain element | audit verdict |
|---|---|
| independent helper pid | real distinct process evidence; strong enough for fixture lookup |
| permission/trust state | real `AXIsProcessTrusted()` observation in helper; false remains untrusted-or-denied |
| hierarchy traversal | real accessibility-client traversal occurred and found expected metadata |
| metadata corroboration | exact probe/runHash/epoch match is meaningful candidate-target evidence |
| capability consumption | weak corroboration: capability is transported but helper does not validate/use it as part of lookup; parent consumes it after output. This is not proof that lookup was authorized by capability |
| provenance chain | independent-helper provenance is plausible but still partly self-reported; direct fixture calls remain excluded by harness design |
| teardown/stale/outside controls | fixture-level controls exist, but real runtime negative lookup controls are not yet implemented |
| duplicate target detection | missing; recursive first-match could hide duplicate/stale targets |
| wrong target runtime control | missing as real helper lookup negative case |

## Audit verdict

**Candidate target lookup evidence is conditionally acceptable for fixture purposes**, but not yet strong anti-false-positive evidence. It does not authorize runtime value inquiry execution.

Required strengthening before single-value inquiry design can open:

1. independent instrumentation or instrumentation-backed proof that no value attributes/actions were requested;
2. capability must be cryptographically/semantically tied to helper lookup validation, not merely consumed afterward by parent;
3. duplicate target detection must hard-fail;
4. real runtime negative lookup controls for wrong/stale/forged/outside-host targets;
5. explicit error taxonomy for AX lookup failures rather than collapsed not-found;
6. provenance evidence must distinguish metadata attribute reads from future value inquiries in machine logs.

## Single-value inquiry comparator prerequisites (design only)

Required evidence fields per event:

- independent helper pid and permission state;
- resolved target runHash/epoch/capability validation state;
- exact attribute requested (`value` only), request timestamp/sequence, transition state, facade epoch;
- response valueHash, result class, thread/reentrancy metadata visible to parent fixture logs;
- commit/abort boundary sequence numbers;
- duplicate target count;
- cache/invalidation marker if any;
- provenance classification and error taxonomy.

Required comparator rules:

1. pre-commit active inquiry may only yield complete-before or fail-closed;
2. post-commit inquiry may only yield complete-after;
3. post-abort inquiry may only yield original committed state;
4. mixed/staged leakage, unknown provenance, duplicate target, stale target, wrong epoch, unsupported action, or ordering ambiguity hard-fails;
5. async duplicates are tolerable only when ordering remains unambiguous;
6. self-reported absence is insufficient for negative evidence.

## Boundary

Lookup success still does not prove inquiry routing, AT receipt, observer closure, production readiness, activation readiness, or atomic behavior. Conditional GO remains suspended.
