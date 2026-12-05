# Review: Test harness hardening phase 8 (`ce0d8e2`)

Date: 2026-12-04
Reviewer session: `devin-b42ceb200bac42c2a56ea226a1101c49`
Development session: `devin-2a359e5935f04502a5d5f5d4aa8287a6`
Reviewed commit: [`ce0d8e2`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/ce0d8e2f96b3cb7d99c81169be4118165759b8c3) — browser harness cold-start reliability

## Scope

Primary scope is test infrastructure only: first-navigation readiness for browser matrices, smoke reload readiness, Electron hybrid readiness, and Electron startup diagnostics. No paste semantics or product behavior were intentionally changed.

## Validation performed

On the reviewer's checkout of `ce0d8e2` plus review commits:

- `npm test`: 11 files, 142/142 tests passed.
- `npm run lint`: exit 0; warnings only.
- `npm run build`: exit 0.
- `node scripts/token-transaction-matrix.mjs`: PASS; 99 snapshots, 21 paste assertions.
- `npm run smoke`: first post-phase-8 run failed once at the Terminal module selector (`.terminal-module`, 5s timeout) after several initial module assertions; isolated retry ran to completion with `smoke: PASS`.
- `npm run test:editor-desktop`: PASS. This is significant because the pre-phase-8 reviewer run failed before test execution with an empty Electron startup log.
- `npm run test:editing-feel`: completed after approximately 29 minutes with 414/418 pass. The four failures were all IME commit cases: `ime-committed-bracket-stays-literal`, `ime-committed-list-block-converts-after-composition`, `ime-committed-heading-block-converts-after-composition`, and `ime-committed-quote-block-converts-after-composition`.
- Reviewer-created isolated IME probe: bracket/list/quote duplicated committed text (`[[]`, `- - `, `> > `); heading passed in isolation. This reproduces most of the full-matrix failure pattern and shows order/timing dependence.

## Positive observations

- The original reviewer-visible startup failure is addressed in the right way: finite `domcontentloaded` navigation plus app-owned ready selectors is better than relying on `networkidle` for a large Vite workbench bundle.
- The helper is small and explicit. It does not use infinite waiting or blanket retries, so genuine product-mount failures should still fail.
- Smoke reload assertions now wait for the actual restored UI state rather than assuming network idle means module restoration finished.
- Electron startup diagnostics are materially better: finite timeout, exit state, profile path/file summary, and explicit empty-log reporting. In practice, the reviewer desktop harness now starts and runs to PASS.
- The reviewer can now use stock browser harnesses as meaningful evidence again: token matrix and desktop both completed locally.

## Findings

### 1. P3 — smoke still has at least one module-transition readiness flake outside first navigation

The first reviewer run after phase 8 failed at:

```text
page.waitForSelector('.terminal-module', { timeout: 5_000 })
```

after clicking the Terminal module. A retry passed the full smoke suite. This is much less severe than the original cold-start failure and may be CPU/timing-sensitive, but it shows the harness still contains fixed short readiness budgets around module transitions. Phase 8 did not need to solve every such transition, yet the smoke suite is not yet deterministic in this environment.

Suggested fix direction: use the same explicit readiness philosophy for module activation transitions, or first establish whether the Terminal click/mount path has a real product-side race.

### 2. P2 — editing-feel IME commit cases are not green in the reviewer environment

The full stock editing-feel run ended 414/418. The failing assertions all involve committing an active IME composition. In the full run the sources became duplicated forms such as `[[]`, `- - `, `# # `, and `> > ` instead of the expected single committed text. A smaller reviewer probe reproduced duplicated commits for bracket/list/quote, while heading passed in isolation, so this is not a deterministic product-only failure nor a one-off full-matrix timeout.

The likely possibilities are (a) the CDP `Input.imeSetComposition` → `Input.insertText` harness sequence races or misrepresents real IME commit semantics, or (b) the product sometimes fails to replace active composition text on commit. Phase 8 did not introduce this and does not depend on those assertions for startup readiness, so it is not a reason to reject `ce0d8e2`; however, the development session's claimed 418/418 editing-feel pass is not reproducible in this reviewer environment. This should be fixed or explicitly labeled before editing-feel is treated as a fully reliable gate.

### 3. P3 — token matrix evidence remains partly unstable because most entries are snapshots without assertions

A reviewer run changed the snapshot for `undo-typed-strong-once-after-history-gap` compared with checked-in evidence while the matrix still passed. This is not caused by phase 8, but it illustrates a remaining evidence-quality limitation: snapshot drift or nondeterministic undo grouping can occur without failing the suite. Startup reliability has improved; behavioral reliability still depends on converting important snapshots into assertions.

This should not block phase 8 acceptance, but it should remain visible in future test-hardening work.

## Recommended follow-up ordering

1. Treat phase 8 as a successful startup-hardening step.
2. Investigate the IME commit duplication before treating editing-feel as a fully reliable gate; distinguish harness CDP usage from product composition handling with deterministic instrumentation.
3. Investigate the remaining Terminal module-transition timeout if it recurs; do not broadly increase every timeout without understanding whether there is a product race.
4. Continue converting high-value token-matrix snapshots into behavioral assertions, especially undo/caret invariants.
5. Keep harness diagnostics finite and actionable; the new Electron diagnostics are the right direction.

## Overall assessment

`ce0d8e2` achieves its main startup-readiness goal. The reviewer environment can again run the token matrix, smoke, and Electron desktop harnesses, and the failure modes are more diagnosable. The full editing-feel matrix now starts and runs to completion, but it is not green here because four IME commit cases duplicate text; that is a separate pre-existing harness/product correctness issue rather than evidence against the phase 8 startup fix. Overall, accept the commit for its scoped purpose while treating IME commit behavior and remaining readiness flakes as required follow-up work.
