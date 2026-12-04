# Review: phases 74–77 activation audit and structural deletion (`71d0e76` through `a04596a`)

Date: 2026-12-05
Reviewer session: `devin-b42ceb200bac42c2a56ea226a1101c49`
Reviewed commits: `71d0e76`, `1932b81`, `5fead9e`, `a04596a`

## Verdict

These phases correctly slowed down instead of treating byte-exact inverse as proof of editing correctness. The activation readiness audit is appropriately conservative, the container deletion route comparison exposes a real structural semantics problem, and the decision to use a narrow block-aware structural-edit prototype is directionally correct.

Production activation remains correctly blocked. The structural deletion implementation is still a narrow shadow harness, not a general editing model.

## Independent verification

I independently ran Rust tests in isolated worktrees:

- `1932b81`: spec corpus 93 passed
- `5fead9e`: spec corpus 93 passed
- results: pass

I also inspected the readiness audit, structural route matrix, UndoManager integration evidence, and generalization decision artifacts.

## What improved

1. **Activation is explicitly no-go.** `docs/explicit-shadow-activation-readiness.md` separates harness correctness from production readiness instead of conflating them.
2. **The container deletion problem is now structurally understood.** The matrix shows that the old residual `> > ` changes quote depth after newline removal, so byte inverse alone was misleading.
3. **Block-aware structural editing is the right prototype direction.** It scopes deletion to an owning container rather than accidentally expanding byte ranges.
4. **Undo integration exists in shadow form.** Structural deletion is now packaged with ordered inverse transactions and canonical-backed selection snapshots in the custom-surface probe.
5. **Generalization is restrained.** Phase 77 correctly refuses byte-range expansion for mixed nested containers and multi-paragraph payloads.

## Findings

### P1 — Exact-range gesture/mode provenance remains unresolved

The most important remaining editing-semantics blocker is still the inability to distinguish “user selected exactly the logical construct content” from “user literally selected those visible bytes.” This cannot be solved by structural deletion machinery. It needs product behavior evidence or a mode/provenance contract before activation.

### P1 — Shadow rendering/hit-testing mismatch is still not solved

The undo probes prove canonical byte restoration, not that the user-visible surface selection, geometry, accessibility, or hit-testing matches the shadow projection coordinates. This remains a hard activation blocker because editing correctness depends on the same coordinates the user actually sees.

### P2 — Selection restoration evidence is uneven across structural rows

The quote row has a strong assertion: deletion falls back to a legal collapsed caret and undo restores the pre-edit forward selection `4,5,forward`. However, several nested/list/lazy/CRLF/Unicode rows report undo selection `0,0,none`. That may be an artifact of fixture setup rather than a product bug, but the evidence is weaker than the completion summary implies. Before activation, every row should state whether fallback `0,0,none` is expected or whether canonical pre-edit endpoints should have been restorable.

### P2 — Mixed-container fail-closed rows do not exercise the structural planner

The mixed quote/list and list/quote rows return status `0` because the scanner does not produce an inline construct at all. That is safe, but it is not evidence that the structural planner rejects those cases for the right reason. These rows should be labeled “no construct produced” rather than treated as structural-planner fail-closed coverage.

### P2 — Structural deletion is still narrow by design

The current block-aware route only works when the construct spans the deepest same-kind container leaf payload exactly. Trailing sibling text, partial selections, mixed nested containers, replacement/paste, and multi-paragraph payloads are unresolved. This is correctly documented; it just means the feature cannot yet be treated as a general structural editor.

### P3 — The exact single-line trailing-sibling extension needs tight boundary evidence

Phase 77's only proposed extension is reasonable, but it must prove that selecting exactly the construct content does not accidentally own trailing whitespace or sibling bytes. The one-visual-byte-beyond ownership expansion issue is exactly the kind of boundary bug that byte-inverse tests will not catch semantically.

## Positive observations

- The documented-deviation route was rejected for quote continuations using parse-depth evidence, not taste.
- `preserve newline` remains a useful conservative fallback.
- Cross-line partial deletion is correctly identified as dangerous even when byte inverse works.
- Capacity/error behavior remains fail-closed.
- Production behavior remains unchanged throughout.

## Activation impact

The activation no-go decision remains correct. The minimum viable activation slice should probably become even narrower than the full shadow grammar: root-level paragraphs first, with containers and cross-line deletion left shadow-only until structural/tree editing is designed.

## Recommended next step

Continue phase 78 as assigned: implement the cross-line partial structural-intersection guard and the trailing-sibling exact-boundary oracle in shadow-only form. Do not begin mixed-container tree planning yet.
