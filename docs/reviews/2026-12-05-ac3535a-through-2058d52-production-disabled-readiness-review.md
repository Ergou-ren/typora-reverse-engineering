# Review: production-disabled readiness narrowing, phases 131–134

Reviewed commits: `ac3535a` through `2058d52` (phases 131–134).
Review date: 2026-12-05.

## Scope

Covers focus/callback narrowing (`ac3535a`), document lifecycle narrowing (`4eb8066`), display invalidation narrowing (`6fd1a9b`), and accessibility notification narrowing (`2058d52`).

Evidence inspected directly:

- `evidence/focus-callback-narrowing-matrix.md`
- `evidence/document-lifecycle-narrowing-matrix.md`
- `evidence/display-invalidation-narrowing-matrix.md`
- `evidence/notification-narrowing-matrix.md`

## Overall verdict

This series completes the first controlled-harness readiness ladder. The reported final state—`harnessReady=true`, `productionDisabledReady=true`, `activationReady=false`—is semantically acceptable only because the evidence files repeatedly bound the meaning of `productionDisabledReady` to controlled harness readiness for a disabled spike.

This is not production integration readiness and certainly not activation readiness. The evidence remains controlled, harness-scoped, and API-observed rather than real user/AT evidence.

## Phase 131 — focus/storage/layout callback narrowing (`ac3535a`)

The evidence supports removing these rows from productionDisabledBlocking within the controlled harness:

- focus boundary is serialized in the controlled harness;
- callback processing is version-deferred and coherent;
- no partial or stale-mixed state is observed.

The most important caveat is preserved: callback firing remains unavoidable and suppression is not claimed. Real user focus churn also remains an activation concern.

Verdict: accepted for controlled-harness readiness only.

## Phase 132 — document lifecycle narrowing (`4eb8066`)

Open/save/revert/close are treated as serialize-or-block, and interleaving is blocked before preparation. Revision, epoch, and canonical bytes remain coherent across success/reject/failure.

The evidence is useful because it addresses a real production integration dimension missing from isolated spikes. However, real menu/user close-revert flow remains an evidence gap and must remain activation-blocking until verified.

Verdict: accepted for controlled-harness readiness only.

## Phase 133 — display invalidation narrowing (`6fd1a9b`)

The matrix shows a correct ordering: no invalidation during preparation, invalidation only after complete after state, then display. Reject/failure rows emit no misleading redraw and no partial/stale-mixed state.

The controlled async display-loop residual is acceptable for this harness, but it is not proof of production display-loop safety under uncontrolled resizing, focus changes, or multiple windows.

Verdict: accepted for controlled-harness readiness only.

## Phase 134 — accessibility notification narrowing (`2058d52`)

The post-commit-only ordering is correct: value changed then focused UI element changed after complete state, with consistent tokens. Reject/failure rows emit zero posts and no misleading notification.

The evidence file is appropriately explicit that posting observability is not real AT receipt. This distinction is essential and must remain part of every future readiness claim.

Verdict: accepted for controlled-harness readiness only.

## Assessment of `productionDisabledReady=true`

The label is potentially misleading if read without context. The evidence defines it narrowly: controlled harness readiness for a disabled spike. It does **not** mean:

- production integration is implemented;
- release builds can contain the path;
- real user input timing is safe;
- real AT clients were tested;
- rendering parity is proven;
- structural replacement transactions execute in real input paths;
- rollback is production-safe;
- activation is approved.

The next gate must therefore be extremely explicit about what a controlled transition spike may and may not prove.

## Remaining blockers

- real projection transition execution in the controlled harness;
- rendering parity after real transition;
- input transaction execution under controlled real input;
- rollback behavior;
- real AT/user evidence;
- production integration caller mediation beyond harness;
- mixed/tree exclusions;
- final activation go/no-go.

## Recommendation

Proceed with phase 135 final go/no-go gate. A conditional GO is reasonable only for a controlled-harness projection transition spike with exact input/failure/rollback boundaries. It must not be interpreted as production integration or activation readiness.
