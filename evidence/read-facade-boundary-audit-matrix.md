# FixtureReadFacade boundary audit (phase162)

Audit only; no production integration or platform expansion. Conditional GO remains suspended.

| question | finding | verdict |
|---|---|---|
| Is active read selection still test-side conditional? | No direct `active ? before : storage` conditional remains in the disposable slice; accessibility/hit/layout values are obtained through `readFacade` methods | pass for fixture semantics |
| Is facade a protocol/adapter boundary? | `FixtureReadFacade` is a private concrete fixture class instantiated directly by the adapter, not an injectable protocol boundary | partial only |
| Ownership | facade owns snapshot state and read decisions inside the fixture, but ownership is structural/local rather than enforceable across real caller types | partial |
| Replaceability | no protocol or dependency injection seam allows substituting a real AppKit-backed read implementation without editing adapter internals | blocker for adapter-boundary claim |
| Real AppKit caller interception | no accessibility object, layout observer, or platform caller currently enters through this facade | blocker |
| Direct-path bypass | within current probe there is no helper bypassing facade for before/after/fail-closed; storage itself remains private to adapter, but this is not a whole-platform proof | narrow pass only |
| Notification/layout callbacks | still outside read facade closure | blocker |

## Decision

`FixtureReadFacade` is **fixture semantics, not yet a real adapter boundary**. Do not claim observer closure. A disposable accessibility/layout read shim can be considered only after these exact prerequisites are met:

1. extract a `VersionedReadFacade` protocol with explicit accessibility/layout/hit read methods and snapshot state ownership;
2. inject that protocol into the storage/transition adapter rather than constructing a private concrete implementation internally;
3. create a shim object whose only read implementation delegates to the protocol; direct storage/layout references must not be stored;
4. machine-audit call dispatch so shim calls are facade calls and unowned/direct reads are violations;
5. keep layout callback ownership explicitly open until separately proven.

Until then, connecting even a disposable shim would repeat wrapper-retrofit risk rather than establish architecture.
