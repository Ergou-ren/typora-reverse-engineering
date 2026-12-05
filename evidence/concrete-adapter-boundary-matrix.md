# Concrete adapter boundary matrix (phase221)

Controlled-harness concrete wrappers now wrap `CoreDocument`/FFI snapshot and intent raw leases, plus equivalent controlled input/undo/lifecycle seams. They remain non-production protocol fixtures and do not activate or replace the production adapter.

Machine rows pass for:

- successful acquire/validate/consume of snapshot/intent/input seam;
- one-shot intent consumption and consumed-repeat hard-fail;
- stale snapshot/input after controlled edit, with pending IME cancel-never-auto-commit;
- undo/redo mutation propagation making pre-mutation intent leases stale;
- explicit epoch advance stale hard-fail;
- unknown snapshot/intent/input hard-fail;
- release exactly once, double-release prevention, unknown-release rejection;
- teardown fail-closed acquisition/validation;
- facade-only boundary ownership: no storage, layout, or container internals.

`productionCallSites=0`; production behavior unchanged. This skeleton does not prove production adapter correctness, real AppKit accessibility/cache/observer behavior, AT receipt, activation readiness, or atomic behavior.
