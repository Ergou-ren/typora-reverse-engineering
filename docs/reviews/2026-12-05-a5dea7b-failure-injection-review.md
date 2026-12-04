# Review: full-chain failure injection, phase 140

Reviewed commit: `a5dea7b` (`Inject transition preparation failures`).
Review date: 2026-12-05.

Evidence inspected directly: `evidence/full-chain-failure-injection-matrix.md`.

## Verdict

Phase 140 closes the final explicitly identified high-severity phase 137 gap at controlled-harness level: failures are now injected after transaction preparation artifacts are computed rather than merely representing non-execution paths.

The matrix supports atomic rejection for injected storage, attribution, mapping, and notification failures across LF/CRLF/Unicode rows. However, this is still controlled-harness evidence and needs the promised independent re-audit before any conditional GO can be restored.

## What improved

Each injected row reports:

- `injectedPrepared=true`;
- `atomicReject=true`;
- no transition execution;
- no epoch advance;
- no visual mutation;
- no notifications;
- no partial or stale-mixed mediated state.

This is materially stronger than phase 136/138/139 reject rows because the failure occurs after preparation, so it exercises the abort path rather than simply never starting.

## Remaining concerns

The evidence remains compressed. Fields such as `partial=false` and `coherent=true` are important, but the matrix does not expose detailed before/after snapshots for every injected side-effect family. An independent re-audit should verify whether these booleans are independently measured or still partly harness-authored.

The injected failure families cover storage, attribution, mapping, and notifications. They do not yet cover every possible external side effect: document lifecycle racing, display-loop interleaving, focus churn, real IME clients, or real AT clients. Those remain production/activation blockers.

## Decision impact

Phase 140 completes the minimum high-severity fix list from phase 137 in principle. It does **not** by itself restore conditional GO. The next step must be an independent re-audit of the combined phase 138–140 evidence, checking whether the machine evidence is genuinely independent and sufficiently exact.

Production integration and activation remain no-go.

## Recommendation

Proceed with phase 141 re-audit. If the re-audit restores conditional GO, it must still be limited to narrow controlled-harness transition evidence; it must not be read as approval for production integration or activation.
