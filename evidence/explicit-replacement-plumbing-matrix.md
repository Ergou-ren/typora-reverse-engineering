# Explicit replacement transaction plumbing matrix (phase106)

Machine evidence from custom probe scenario `explicit-replacement-plumbing-matrix`. Paste, non-composition insertText, and IME commit paths now construct parallel explicit replacement transaction objects while production execution remains ordinary/external. IME cancel constructs no transaction and performs no mutation.

## Object contract

Each object records operation flavor, input provenance, replacement byte metadata, visual UTF-8 range, literal/structural planner statuses, lease presence/status, input-boundary state, validation decision, and execution mode. Paste flavor and input provenance never imply structural intent. A valid lease plus positive structural planner validation can only reach `structural-ready-unimplemented`; stale/invalid leases and unsafe boundaries fail closed.

## Matrix

- `paste-real-object=custom-explicit-replacement-object flavor=paste-canonical-markdown provenance=unknown-real-input/0 replacementBytes=0 visualUTF8=0..4 literal=1 structural=-107 leasePresent=false leaseStatus=none boundary=idle-ready validation=literal-fallback execution=ordinary-external`
- `insert-real-object=custom-explicit-replacement-object flavor=insert-text provenance=nstextinputclient-untrusted/0 replacementBytes=0 visualUTF8=5..5 literal=-102 structural=-102 leasePresent=false leaseStatus=none boundary=idle-ready validation=fail-closed execution=ordinary-external`
- `ime-commit-object=custom-explicit-replacement-object flavor=ime-commit provenance=nstextinputclient-untrusted/0 replacementBytes=0 visualUTF8=5..5 literal=-102 structural=-102 leasePresent=false leaseStatus=none boundary=blocked-pending-composition validation=fail-closed-boundary execution=ordinary-external`
- `ime-cancel transactionCountDelta=0 object=none-required`
- `valid-lease-object=custom-explicit-replacement-object flavor=probe-structural provenance=programmatic-probe/4 replacementBytes=1 visualUTF8=2..7 literal=1 structural=1 leasePresent=true leaseStatus=1 boundary=idle-ready validation=structural-ready-unimplemented execution=ordinary-external`
- `stale-lease-object=custom-explicit-replacement-object flavor=probe-structural provenance=programmatic-probe/4 replacementBytes=1 visualUTF8=2..7 literal=1 structural=-107 leasePresent=true leaseStatus=-112 boundary=idle-ready validation=fail-closed-invalid-lease execution=ordinary-external leaseStatus=-112`
- `contract pasteFlavorDoesNotImplyStructural=yes productionExecution=ordinary-only projectionCommit=-115`

## Production-no-change evidence

Real paste selects `literal-fallback` and executes through the existing ordinary path. Non-composition insertText with a collapsed/untrusted range fails closed in the explicit object but still uses ordinary production editing. IME commit constructs a parallel object while composition boundary is blocked, but the production commit path is unchanged. IME cancel has zero transaction delta. Valid structural lease is never executed as structural replacement because execution remains `ordinary-external`; stale lease `-112` rejects.
