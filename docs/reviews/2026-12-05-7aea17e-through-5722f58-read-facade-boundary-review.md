# Review: disposable fixture audit and read facade boundary, phases 160–162

Reviewed commits: `7aea17e` through `5722f58` (phases 160–162).
Review date: 2026-12-05.

Primary evidence: `evidence/disposable-textkit-fixture-audit-matrix.md`, `evidence/read-facade-interface-matrix.md`, and `evidence/read-facade-boundary-audit-matrix.md`.

## Overall verdict

This sequence correctly prevents premature expansion. The disposable TextKit fixture proves useful storage/callback/rollback properties inside an exact slice, and `FixtureReadFacade` removes test-side conditional behavior for reads. However, the read facade is not yet a real adapter boundary because it is a private concrete fixture class rather than an injectable protocol boundary.

## Accepted findings

- Disposable storage is private inside the adapter and mutation/read/rollback are adapter-owned in the exact slice.
- Storage callback firing and processing are separated in the slice.
- Abort rollback evidence is strong.
- `FixtureReadFacade` now owns fixture read semantics instead of leaving before/after selection to test-side conditionals.
- Active accessibility reads return complete-before; hit/layout reads fail closed in fixture semantics.

## Blocking limitations

The audit conclusions are correct:

- active reads do not yet intercept real AppKit accessibility/layout callers;
- hit/layout/accessibility do not yet pass through a real platform-facing shim;
- notification evidence is not platform-visible posting evidence;
- layout callback ownership remains unproven;
- the fixture facade is directly instantiated concrete implementation, not injectable/replaceable protocol boundary.

Therefore disposable accessibility/layout read shims must not be connected yet; doing so would repeat the wrapper-retrofit failure mode.

## Required next step

Implement a `VersionedReadFacade` protocol plus dependency injection boundary in fixture-only form. It should support alternate/failing implementations and prove direct/unowned reads are violations before any disposable shim is considered.
