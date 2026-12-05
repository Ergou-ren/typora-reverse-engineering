# Review: document corrections, IME evidence, tables, and inline tokenizer gate phases 52–58

Date: 2026-12-04
Reviewer session: `devin-b42ceb200bac42c2a56ea226a1101c49`
Development session: `devin-2a359e5935f04502a5d5f5d4aa8287a6`

Reviewed commits:

- [`26de809`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/26de809af8196ae0d19609a638dc64ed1802f188) — normal Open/duplicate-open correction and `canClose` callback fix
- [`acfda0e`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/acfda0e0ee0f311a3e68309d370cfc033ef24b69) — real IME replacement-stream observability
- [`2bba239`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/2bba2392466b976bdd2069578a4006f3156ccd0b) — composition-internal caret/selection semantics
- [`5632186`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/563218695e7a91df006d528b9814f26c3fb0831e) — table ownership/edit interaction
- [`faaa051`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/faaa051810114bb652d7e20fbd56dcdf84402bf7) — table escaped-pipe correctness
- [`4949112`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/4949112098ef54a1952e2de9ef64471e6ebd00d6) — GFM-compatible irregular table-row absorption
- [`27c7e38`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/27c7e3894eaf1bf20921abbff36ddb983816c1e9) — inline tokenizer architecture decision gate

## Validation and evidence level

Reviewer inspected the architecture/docs and completion evidence at a high level, and inspected the phase-50/52 `canClose` implementation path closely enough to send a correction during development. Because this loop is producing phases faster than the shared machine can complete independent clean builds, this review does **not** claim fresh independent probe reruns at every commit. The committed implementation evidence reports Rust, Swift, custom-probe, AX, and Web validation passing at each phase; treat that as implementation evidence rather than reviewer-independent validation.

## Positive observations

### Document architecture correction — phase 52

- Normal Open is now multi-document rather than replacement-current-document. This removes the user-facing semantic error identified in the phase-48–51 review.
- Duplicate Open uses focus-existing behavior, avoiding accidental dirty overwrite or duplicate document models for the same URL.
- The `canClose` correction addresses the major callback-contract bug: it no longer directly calls `close()` inside `canClose`, reports true/false through the callback, and has invocation-count evidence against recursion.
- Programmatic replacement remains available only as an explicit fixture/regression API, which is the right separation.

### IME observability and composition state — phases 53–54

- The real IME stream matrix is valuable negative evidence: repeated Simplified Chinese Pinyin scenarios still produce `NSNotFound` replacement ranges only.
- The conclusion is properly scoped: this strengthens the observation for the tested input method but does not prove all input methods/modes behave that way.
- Composition-internal caret/selection is now modeled as virtual input-client metadata rather than canonical or storage mutation. That separation is architecturally correct.
- Candidate geometry using the internal caret rather than always using composition end is a meaningful correctness improvement, even if current evidence is mostly programmatic.

### Table scanner/edit correctness — phases 55–57

- Table editing was correctly constrained to ownership/rescan behavior rather than premature widget work.
- Escaped-pipe handling now follows the GFM backslash-parity rule instead of rejecting all rows containing `\|`.
- The irregular/missing-cell decision gate chose GFM-compatible absorption for a defensible reason: canonical bytes remain source-visible and no virtual cell bytes are written.
- Structural interruption remains conservative enough to avoid swallowing headings/list/fences/quotes as accidental table rows.

### Inline tokenizer decision gate — phase 58

- The decision not to patch reference-style links onto the ad hoc scanner is correct. Reference links involve non-local definitions and delimiter-resolution interactions that the existing overlap-filter style is not suited to own.
- The phase produced executable artifacts rather than only prose: an inline oracle harness and a source-covering lexer skeleton with an atomic-inline-code test.
- The explicit prohibition against bolt-on reference links and full rewrite scope creep is appropriate.

## Findings and risks

### 1. P2 — duplicate-open policy is same-boot/in-memory only

Focus-existing behavior relies on documents registered in the current `NSDocumentController` lifetime. It does not address document-type registration, Open Recent, external file events, or cross-launch identity. This is acceptable for the spike but not a complete duplicate policy.

### 2. P2 — `isDocumentEdited` still bypasses change-count/autosave infrastructure

The canonical-byte comparison is coherent, but custom undo operations do not integrate with `NSDocument` change counting. Autosave/version/duplicate behavior remains an architectural gap and should not be assumed solved by the close matrix.

### 3. P2 — fine-grained composition caret evidence remains synthetic

Phase 54 implements a sensible contract, but real Pinyin still provides only caret-at-end `NSNotFound` streams. The composition-internal caret/selection behavior therefore remains programmatic contract evidence, not real-world input-method certification.

### 4. P2 — table structural interruption matrix remains incomplete

The absorption decision aligns with GFM for irregular rows, but table termination/interruption around containers, laziness, thematic breaks, setext headings, tabs, and nested contexts is still narrow. The current scanner-only table is improved, not complete GFM block parsing.

### 5. P2 — inline migration now enters a high-risk dual-model period

The lexer skeleton is not yet product behavior. During migration, old and new inline models may diverge. The next phase must use shadow parity evidence before any projection switch; otherwise subtle hidden-ownership regressions will be hard to attribute.

### 6. P2 — lexer flanking is currently ASCII-oriented

The completion hook correctly identifies this risk. Unicode punctuation/whitespace/flanking is essential for a Markdown editor with Chinese text. Resolver parity should not be considered complete until this is represented in oracle fixtures.

### 7. P3 — evidence remains implementation-generated

The machine assertions are increasingly useful, but reviewer-independent validation cadence is lagging. Before a projection switch or other high-risk migration, the reviewer should run a quiet clean-worktree validation instead of relying only on development-session evidence.

## Assessment

Phases 52–58 are accepted as a productive correction and decision sequence. The document architecture is now materially healthier after normal-Open and `canClose` corrections. IME work has properly shifted from speculative complex-range implementation to evidence-based protocol scoping. Table scanner correctness improved without premature widget work. Most importantly, phase 58 prevented a likely architectural mistake: directly bolting reference-style links onto an already fragile inline scanner.

The next phase—explicit delimiter-run resolver parity—is correctly scoped. It should not switch production projection until parity is machine-proven, and it should treat Unicode flanking and hidden-ownership byte matrices as first-class gates.
