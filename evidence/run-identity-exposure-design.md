# Externally discoverable run identity encoding/exposure design (phase187)

Scope: design only. No runtime lookup/inquiry, production integration, activation, observer-closure claim, or AT-support claim. `productionCallSites=0`; conditional GO remains suspended.

## Exposure goal

A future helper must be able to distinguish the intended disposable proxy target from wrong/stale/forged targets through accessibility-visible metadata, without exposing canonical text, storage/layout/container references, facade internals, or reusable authority.

## Metadata classification

| field | exposure rule | rationale |
|---|---|---|
| probe marker | public constant such as fixture probe marker | needed to avoid production/wrong-target matches |
| run id hash | deterministic hash/redacted identifier, not raw secret authority | stable target matching without revealing unnecessary identity material |
| epoch | public integer or hash-derived epoch token depending on probe needs | ordering/staleness check; epoch itself is not sensitive |
| capability | never exposed as usable token through accessibility metadata; only helper receives it through controlled launch transport | prevents bypass/replay through public hierarchy |
| capability match result | helper-side validation result only; target does not validate or expose authority | avoids oracle behavior |
| hierarchy role/path hints | static host/proxy metadata only | controlled lookup; no direct refs |
| canonical text/content | never exposed as identity metadata; normal value inquiries remain separately controlled | prevents sensitive text leakage |
| object pointers/storage/layout/container/facade internals | never exposed | direct-reference violation |
| teardown state | teardown removes/hides identity metadata or marks it invalid | stale identity must not resolve |

## Encoding rules

1. Identity metadata is a small pipe-safe token set, not serialized document content.
2. `runIdentityHash` uses deterministic non-reversible hashing over run id plus probe marker; raw run id is not required in public metadata.
3. Epoch may be integer if needed for ordering; otherwise use epoch hash. It must be updated consistently with facade epoch ownership.
4. Capability is never embedded in accessibility metadata.
5. Metadata is immutable for a probe lifetime and disappears/invalidates at teardown.
6. Any mismatch, malformed metadata, duplicated target, or unknown provenance hard-fails.

## Acceptance and negative controls

| case | required result |
|---|---|
| correct disposable host/proxy metadata | candidate only; still not resolution or inquiry proof |
| wrong target/run hash | reject violation |
| outside host/proxy hierarchy | reject violation |
| stale post-teardown metadata | invalid/reject |
| forged identity token | reject violation |
| raw capability found in exposed metadata | hard fail/leak violation |
| direct object reference or canonical text in metadata | hard fail/leak violation |
| unknown provenance | hard fail |

## Evidence boundary

Identity discovery success, once implemented, would only show externally visible metadata can distinguish a candidate target. It would not prove target resolution through a real helper, inquiry routing, AT inquiry/receipt, observer closure, production safety, activation readiness, or atomic behavior.

## Remaining lookup blockers

- runtime-facing helper target lookup implementation;
- decision and implementation of exact accessibility metadata carrier;
- externally visible run identity encoding implementation;
- cache/invalidation comparator;
- async ordering comparator;
- real runtime bypass negative control.
