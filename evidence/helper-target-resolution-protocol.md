# Helper-triggered target resolution protocol design (phase184)

Scope: protocol design only. No inquiry execution, production integration, activation, observer-closure claim, or AT-support claim. `productionCallSites=0`; conditional GO remains suspended.

## Resolution goal

Allow an independent helper process to resolve the disposable accessibility proxy target without receiving a direct object reference from fixture code. Resolution is only target-location evidence; it is not inquiry routing evidence.

## Protocol objects

| field | rule |
|---|---|
| probe run id | random per-run identifier, immutable for one disposable assembly lifetime |
| target capability | opaque, single-use resolution capability emitted by parent harness; never a storage/layout/facade reference |
| window identity | disposable window identifier/token created only for probe; production windows excluded |
| hierarchy path | fixed path: application → disposable window → host view → exactly-one proxy child |
| epoch | facade/probe epoch captured at assembly creation; resolution must report same epoch |
| lifetime state | `active`, `torn-down`; post-teardown resolution must fail |
| permission state | trusted / untrusted-or-denied / unknown as observed by helper |

## Resolution flow

1. Parent creates disposable assembly and records run id, hierarchy path, epoch, and opaque capability.
2. Parent launches helper without passing proxy/storage/layout object references.
3. Helper independently captures permission/trust state.
4. Helper resolves the application/window/hierarchy path using runtime-facing mechanisms once implemented.
5. Helper compares resolved target metadata to run id/capability/epoch and returns only classification/hash, never content.
6. Parent teardown invalidates capability and hierarchy; any later resolution must fail closed.

Current helper implementation stops before step 4; no runtime resolution has been proven.

## Anti-false-positive rules

- Direct fixture method invocation or direct object comparison is `fixture-api`, never helper/runtime resolution.
- A helper that receives the proxy object pointer/reference directly is invalid.
- Unresolvable provenance is `unknown` and hard-fail.
- Resolution success must be corroborated by independent process identity, capability/epoch match, and hierarchy path evidence.
- API invocation success is not inquiry routing success.

## Negative-control protocol

| negative case | required outcome |
|---|---|
| wrong target/capability mismatch | violation/hard fail |
| outside-host target | violation/hard fail |
| wrong hierarchy path | violation/hard fail |
| stale post-teardown capability/path | invalid/hard fail |
| bypass proxy to real underlying object | direct/bypass violation |
| direct storage/layout/container access | direct violation |
| unknown provenance | hard fail |
| mixed transition state in any subsequent probe | hard fail |

## Evidence limits

Even correct future resolution would not prove inquiry routing, AT inquiry/receipt, observer closure, production readiness, activation readiness, or atomic behavior. It only removes one false-positive source in trigger provenance.

## Current blockers

- no runtime-facing helper target lookup implementation;
- no opaque capability exchange format;
- no externally resolvable stable probe run identity;
- no cache/invalidation or async ordering comparator;
- no real bypass negative control;
- permission false remains untrusted-or-denied, not a precisely distinguished denial.
