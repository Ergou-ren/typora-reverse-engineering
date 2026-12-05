# Helper runtime lookup implementation prerequisites audit (phase189)

Scope: audit/design freeze only. No runtime lookup/inquiry, production integration, activation, observer-closure claim, or AT-support claim. `productionCallSites=0`; conditional GO remains suspended.

## Verdict

**No-go for implementation right now.** Metadata carrier/encoding exists, but there is not yet a concrete implemented/validated helper accessibility-client read path that can traverse the hierarchy and read that metadata independently. The exact implementation slice below is frozen as the next prerequisite.

## Checklist

| prerequisite | current state | verdict |
|---|---|---|
| metadata carrier | proxy exposes hashed run identity/epoch through fixture accessibility identifier; leakage/negative cases machine-tested | satisfied |
| capability corroboration | registry/transport validate single-use token and epoch fixture-side | partial; not yet correlated by helper after hierarchy read |
| permission/discovery | helper process captures trust state and dry-run discovery remains inquiry-free | partial |
| hierarchy path | fixed path designed and disposable assembly exists | partial; external lookup not implemented |
| helper accessibility-client read path | no implemented path that uses accessibility client APIs to traverse/read metadata | **missing/blocking** |
| provenance | fixture API/runtime/unknown categories exist; direct calls not mislabeled | satisfied as policy |
| negative controls | fixture-level wrong/outside/stale/forged/direct/unknown covered | partial; no real runtime bypass control |
| teardown invalidation | controlled teardown invalidates proxy metadata | satisfied fixture-side |

## Frozen minimum implementation slice

1. Extend helper mode with a non-inquiry **lookup-only** path that receives run id hash expectation/epoch/capability through launch transport.
2. Use macOS accessibility client APIs to locate only the disposable application/window/host/proxy hierarchy; no value/text inquiry and no actions.
3. Read only probe marker/runHash/epoch metadata needed for target matching.
4. Return structured machine output containing permission state, lookup result, target hash classification, epoch match, provenance evidence, error codes, and `inquiryCount=0`.
5. Parent consumes single-use capability only after helper output proves independent process identity and correct metadata corroboration.
6. Negative controls must include wrong target, outside host, wrong epoch, stale teardown, forged metadata, direct fixture call, bypass proxy, and unknown provenance.

## Stop conditions

Stop/hard-fail if accessibility permission is missing or indistinguishable in a way that prevents execution classification; helper cannot independently traverse hierarchy; metadata read becomes a value/content inquiry; lookup requires direct object references; capability leaks into public metadata; provenance is unknown; wrong/stale/forged target is accepted; or lookup evidence would be extrapolated to inquiry routing/AT/observer closure.

## Evidence boundary

Even if lookup later succeeds, it only proves helper-triggered target location. It does not prove inquiry routing, AT receipt, observer closure, production readiness, activation readiness, or atomic behavior.
