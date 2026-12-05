# Controlled runtime inquiry probe execution prerequisites audit (phase177)

Scope: audit only. No runtime inquiry loop execution, production integration, activation, observer-closure claim, or AT-support claim. `productionCallSites=0`; conditional GO remains suspended.

## Audit verdict

**No: controlled runtime inquiry probe execution is not yet justified.** The object graph exists and the logging schema exists, but they are not yet connected into an execution harness that can distinguish real runtime inquiry provenance from direct fixture/API invocation.

## Prerequisite audit

| prerequisite | current state | verdict |
|---|---|---|
| object graph ownership | host/proxy graph exists; shim-only reference inventory and teardown invalidation machine-tested | satisfied for controlled construction |
| logging schema/parser/redaction | exact schema fixture encoder/parser exists; malformed rows rejected; provenance categories exist | satisfied as fixture utility |
| logging instrumentation | host/proxy accessibility entry points do not emit schema events during controlled access | **missing** |
| runtime inquiry trigger | no external/runtime-facing trigger harness exists; current calls are direct fixture API invocations | **missing** |
| provenance separation | schema can label provenance, but execution cannot yet prove whether an invocation came from AppKit runtime versus test code | **missing / false-positive risk** |
| negative runtime control | no real-view/direct-path control exists to demonstrate bypass would be detected | **missing** |
| thread/reentrancy capture | schema fields exist but object entry points do not measure thread/reentrancy | **missing** |
| caching/invalidation observation | planned but no execution mechanism or event capture exists | **missing** |
| teardown ownership | controlled teardown invalidation is machine-tested | satisfied for object graph |
| stop conditions | hard-fail conditions are documented | satisfied as policy, not yet executable evidence |

## API invocation versus real runtime inquiry false-positive control

Before execution, every event must carry evidence of trigger source. Direct test invocation of `proxy.accessibilityValue()` is `fixture-api` even if it exercises the same method; it is not `runtime-caller`. A row may be labeled runtime-facing only when triggered through an independently controlled accessibility/runtime client path and corroborated by ordering/context evidence. If source cannot be established, provenance must be `unknown` and the probe hard-fails. API invocation success must never be presented as runtime inquiry success.

## Exact prerequisites before any execution slice

1. Instrument host/proxy accessibility entry points with schema logging.
2. Add a disposable host window/view hierarchy assembly harness with explicit teardown.
3. Add an independent controlled inquiry trigger path separate from direct method calls.
4. Add a negative control path that would expose direct real-view/platform bypass if routing fails.
5. Capture thread, reentrancy depth/flag, epoch/transition state, and unsupported entry classification at every entry point.
6. Predefine exact expected sequences and tolerances for asynchronous/duplicate inquiries; nondeterminism affecting correctness remains hard-fail.
7. Validate teardown by post-teardown attempted inquiry and stale-path failure.
8. Record platform-owned behavior separately; never convert it into adapter-control evidence.

## Stop conditions

Execution must stop/hard-fail if provenance is unknown, runtime inquiries bypass the proxy, direct references appear, mixed state becomes visible, unsupported actions mutate state, ordering/reentrancy is nondeterministic in correctness-relevant ways, teardown leaves live stale reads, or evidence would require inferring AT receipt/observer closure from controlled API invocation.

## Recommended next slice

Implement probe instrumentation and negative-control harness design first, still without executing a real runtime inquiry loop. Only after that can review decide whether a tightly scoped runtime-facing execution probe is justified.
