# Review: shadow snapshot/input/intent/accessibility hardening, phases 82–94

Reviewed commits: `5209d2a` through `cb65edf` (phases 82–94).
Review date: 2026-12-05.

## Scope

This review covers the shadow-only hardening series after the structural transaction FFI work:

- atomic snapshot lease/version prototype (`5209d2a`);
- rendering parity audit (`cac5b9a`);
- gesture/mode provenance decision and FFI (`3d27f1a`, `e0ea207`);
- resolver oracle audit and corrections (`472aac1`, `5041923`, `56d285e`);
- paste/IME integration audit and metadata wiring (`374325d`, `4d981bb`);
- structural intent design, lease FFI, entry probes, and accessibility real-action gate (`0a9669f`, `4f06f39`, `ff01c15`, `cb65edf`).

The review treats the committed evidence and independently inspectable code as migration-harness evidence only. It does not treat any of this as production activation readiness.

## Overall verdict

The direction remains sound and the shadow-only discipline is intact. This series substantially clarifies activation prerequisites that were previously vague:

1. snapshot coherence now has a concrete lease/version failure model;
2. rendering mismatch is now proven rather than assumed;
3. exact-range provenance is no longer silently reinterpreted as structural intent;
4. the resolver's representative crossing rows are properly nested trees rather than unsupported non-tree syntax;
5. paste/IME and accessibility evidence boundaries are explicit;
6. structural intent now has a one-shot lease model with machine-enforced invalidation.

No production activation regression is apparent from the hooks or evidence files reviewed. The series correctly keeps production editing behavior unchanged while building migration evidence in parallel.

However, activation remains **no-go**. The remaining blockers are not cosmetic: real accessibility user invocation evidence is missing, production rendering semantics mismatch is proven, real input paths do not execute explicit structural replacement transactions, mixed nested containers still lack tree-frame planning, and resolver coverage is still narrow.

## Phase-by-phase findings

### Phase 82 — atomic shadow snapshot lease prototype (`5209d2a`)

Evidence reviewed: `evidence/shadow-snapshot-lease-matrix.md`.

The lease contract is a useful step beyond non-atomic parallel arrays. The strongest evidence is that all four query families become stale together after mutation:

- projection spans;
- inline construct envelopes;
- segmented ranges;
- detailed selection union.

Delete, replace, paste, undo, and redo each invalidate the lease with `-110`; pre-mutation queries remain consistent. This is the correct fail-closed shape for mutation-sensitive visual state.

Important caveat: this is a raw borrowing prototype, not a production resource abstraction. The contract still depends on clients releasing exactly once and never using released pointers. That is acceptable for shadow migration evidence but must not be treated as memory-safe production FFI design.

Verdict: accepted as a prototype. Production activation still needs a type/resource design that prevents or detects use-after-release more strongly.

### Phase 83 — rendering parity audit (`cac5b9a`)

Evidence reviewed: `evidence/shadow-rendering-parity-audit.md`.

This is one of the most important commits in the series because it converts a suspected blocker into concrete machine evidence. The quote/container-crossing rows show the exact semantic mismatch:

- shadow idle text hides `**` delimiters;
- production surface/storage/accessibility still expose `**`.

For example, the quote row compares shadow `> a\n> b` against surface/storage/accessibility `> **a\n> b**`. That is a real production/shadow semantic mismatch, not a byte-encoding issue.

The audit also correctly identifies false-positive equality in expanded state: expanded bytes match only because production never hid the delimiters in the first place. This distinction is critical; textual equality alone must never be used as an activation gate.

Verdict: accepted. The audit is honest and correctly blocks activation.

### Phase 84–85 — provenance decision and intent FFI (`3d27f1a`, `e0ea207`)

Evidence reviewed: `evidence/gesture-mode-provenance-matrix.md` and `evidence/provenance-intent-ffi-matrix.md`.

The source-dependent decision is correct. Exact construct-content ownership must not be inferred merely because the byte range coincides with the visible content range. The branch evidence is useful:

- literal intent maps `**a**` visual `0..1` to canonical `(2,3)` without hidden delimiter ownership;
- explicit intent produces structural ownership/membership;
- default/unknown intent fails closed `-108`;
- paste remains an operation flavor and does not imply structural intent.

The key design gain is separation between provenance metadata and authorization-like intent. Mouse/keyboard/accessibility provenance can describe where the selection came from, but must not itself grant structural ownership.

Verdict: accepted. The remaining problem is wiring trustworthy provenance and intent from real input paths, not the branch taxonomy itself.

### Phases 86–88 — resolver oracle audit and crossing interpretation (`472aac1`, `5041923`, `56d285e`)

Evidence reviewed: `evidence/resolver-oracle-gap-matrix.md`.

The most important positive result is methodological: phase 87 avoided a false fix. The phase 86 report initially treated `**foo*` and intraword underscore rows as resolver bugs, but phase 87 corrected the oracle and showed implementation already matched CommonMark semantics. The regression now locks exact ranges:

- `**foo*` is literal leading `*` plus emphasis residual;
- `_foo_bar_` and `__foo_bar__` can legally pair their outer delimiters despite intraword characters.

Phase 88 resolves another important misunderstanding. Visually crossing delimiter runs such as `*foo **bar* baz**` are not actually non-tree crossing constructs in the CommonMark reference output; micromark produces properly nested emphasis trees. The simplified resolver matches exact open/close byte ranges on the representative rows. Therefore priority-role projection plus inline sidecar can represent these rows because delimiter bytes remain uniquely owned and content overlap is nested membership.

This narrows, but does not eliminate, resolver risk. Broader delimiter algorithm coverage remains inadequate and pathological behavior must stay fail-closed or documented.

Verdict: accepted with bounded confidence. Representative rows are correct; broader oracle coverage remains an activation prerequisite.

### Phases 89–90 — paste/IME integration audit and real-input metadata wiring (`374325d`, `4d981bb`)

Evidence reviewed: `evidence/input-integration-audit-matrix.md` as described in the completion hooks.

These commits correctly separate ordinary production input behavior from shadow transaction metadata. The evidence shows that paste and non-composition `insertText` still use ordinary visual replacement, while IME commit uses a direct single replacement and cancel is mutation-free. No regression is apparent.

The crucial negative evidence is also clear: real paste/IME paths do not yet execute explicit segmented replacement transactions, and most cannot provide trustworthy structural intent. Keyboard command-V can expose keyboard provenance, but menu/unknown paste and `NSTextInputClient` paths remain unknown or untrusted.

The decision not to infer structural intent from paste flavor is correct. A paste operation may carry bytes and a source, but neither implies permission to own hidden delimiters.

Verdict: accepted. This is good evidence plumbing, but it is not yet transaction integration.

### Phase 91–93 — structural intent design, lease FFI, and entry probes (`0a9669f`, `4f06f39`, `ff01c15`)

Evidence reviewed: `evidence/structural-intent-design-matrix.md`, `evidence/structural-intent-lease-ffi-matrix.md`, and `evidence/structural-entry-acquisition-matrix.md` as described in the completion hooks.

The one-shot selection lease design is appropriate for the narrow vertical slice. Rejecting persistent mode is correct: latent structural mode would create high accidental hidden-delimiter deletion risk, especially around paste and IME.

The lease invariants are the strongest part of this series:

- binding to exact selection and document state;
- invalidation on selection movement;
- invalidation on document edit, undo, or redo;
- one-shot consumption;
- repeated consume fails with `-111`;
- stale/mismatched lease fails with `-112`;
- collapsed or unknown entry cannot acquire a lease.

Keyboard and accessibility harness entries can acquire and consume real opaque FFI leases in probe paths. Ordinary mouse selection, keyboard movement, paste, and IME cannot accidentally acquire structural leases. This prevents silent structural reinterpretation.

Verdict: accepted as shadow integration. These are not yet user-facing production actions.

### Phase 94 — accessibility real-action gate (`cb65edf`)

Evidence reviewed: `evidence/accessibility-real-action-gate.md` as described in the completion hook.

This phase makes the accessibility boundary explicit. `NSAccessibilityCustomAction` can be exposed, and direct handler invocation can acquire/consume a lease. But direct invocation is not evidence of an assistive-technology or user invocation. No public AppKit API was found for synthesizing that invocation in automation.

That conclusion is credible and important. The project must not claim accessibility readiness merely because a handler can be invoked internally.

Verdict: accepted. Real accessibility activation evidence remains a hard blocker and likely requires manual or AT-driven validation.

## Cross-cutting assessment

### Correctness and safety

The strongest pattern in this series is conservative fail-closed behavior:

- stale snapshots fail `-110`;
- unknown/default intent fails `-108`;
- consumed/stale leases fail `-111`/`-112`;
- paste flavor cannot imply structural intent;
- inaccessible user evidence is not forged;
- production input behavior remains unchanged when metadata is incomplete.

This is the correct migration posture.

### Evidence quality

Evidence quality improved substantially. The matrix files distinguish:

- real blockers;
- harness artifacts;
- false-positive equality;
- expected rendering behavior;
- boundary artifacts requiring an oracle;
- actual user-path evidence versus internal handler invocation.

That distinction is essential and should be preserved in future reviews.

### Remaining architectural risk

The major unresolved risk is now concentrated in the boundary between shadow machinery and real production rendering/input:

1. shadow knows the hidden delimiters but production renderer/accessibility does not;
2. real input paths can carry some provenance metadata but do not execute structural transactions;
3. accessibility actions can exist but real assistive invocation is unverified;
4. snapshot and intent leases are correct prototypes but raw FFI resource safety is not production-grade;
5. resolver coverage is narrow even though representative rows now look correct.

This means the project has moved from “unclear whether the architecture can work” to “clear evidence about exactly which integration layers are missing.” That is progress.

## Activation blockers after phase 94

Activation remains no-go until at least these are resolved or deliberately scoped out with documented deviations:

1. production/shadow hidden-syntax rendering parity for container-crossing constructs;
2. hit-testing/caret/accessibility parity under hidden/expanded states;
3. explicit structural replacement transaction execution from real paste/IME/input paths;
4. real accessibility user invocation verification;
5. production-safe snapshot/resource abstraction;
6. broader resolver oracle coverage or fail-closed documented deviations;
7. mixed nested container scanner/tree-frame identity and block/tree edit planning;
8. decision on the exact narrow activation vertical slice.

## Independent verification note

The review inspected committed matrices and completion evidence for phases 82–94. The shared repository/network was intermittently slow during this review pass; where local test execution could not complete promptly, this review does not count the development session's test claims as independent verification. The evidence conclusions above are therefore architectural and evidence-quality conclusions, not a claim that every binary artifact was rebuilt in this session.

## Recommendation

Continue with phase 95 exactly as assigned: diagnose the crossline hidden delimiter production/shadow rendering mismatch before attempting activation. Do not start mixed container tree planning or production activation in parallel. The next most valuable review target after phase 95 will be whether the mismatch root cause lies in construct discovery, projection emission, surface renderer consumption, or accessibility inheritance.
