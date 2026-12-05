# Review: Markdown paste hardening phase 6 (`a08f3ab`)

Date: 2026-12-04
Reviewer session: `devin-b42ceb200bac42c2a56ea226a1101c49`
Development session: `devin-2a359e5935f04502a5d5f5d4aa8287a6`
Reviewed commit: [`a08f3ab`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/a08f3ab4569690a26fe729c512d6a0e217e94005) — raw-container ownership/evidence correctness

## Scope

Primary scope is the phase 4 review follow-up: indented-code ownership in the main scanner, correction of math-start containment evidence labeling, and improved HTML raw-block paste evidence. Table-selection work is reviewed separately.

## Validation performed

- `npm test` on the descendant review checkout: 11 files, 142/142 tests passed.
- `npm run lint`: exit 0; warnings only.
- `npm run build`: exit 0.
- Reviewer parser inspection used a temporary Vitest probe against `spikeDocumentFromMarkdown`; the temporary test was deleted afterward.
- Browser-matrix validation at this exact commit was not independently meaningful in the reviewer environment because the pre-phase-8 harness repeatedly timed out during startup. Harness reliability is reviewed separately in phase 8.

## Positive observations

- The original P1 reproduction is fixed at the parser level. For:
  ```markdown
      code
      $$
      abc
      $$
  ```
  reviewer inspection now shows one `codeBlock` containing `code`, `$$`, `abc`, `$$`, with no `mathBlock` nodes. Canonical serialization round-trips byte-for-byte.
- Math-shaped indented lines inside fenced code remain ordinary fenced-code lines; indented lines inside raw HTML remain `html-line` even when blank lines occur inside the HTML block in the reviewer probe.
- Evidence labeling is substantially improved. Math-start containment is no longer presented as Typora-backed; it is explicitly a clone invariant because MathJax selection probes serialize internal artifacts. HTML literal ownership now has real accessibility-probe evidence, while exact intra-HTML caret placement is correctly called unresolved.
- The docs now distinguish parser correctness, Typora-backed behavior, clone invariants, and unresolved probe areas much more clearly than phase 4 did.

## Findings

### 1. P3 — indented-code blocks containing blank lines are still split into separate code blocks

Reviewer parser inspection of:

```markdown
    code

    $$
    abc
    $$
```

produced two separate `codeBlock` roots: one for `code` and one for the later indented lines. Canonical source round-trips, and this is not a regression introduced by phase 6, but it is still a block-structure fidelity limitation in the same ownership area. Common Markdown indented-code semantics allow blank lines inside an indented-code block when following lines remain indented.

This does not undo the phase 6 fix for the reviewed math-ownership conflict, but it should be tracked before broader complex-block editing is considered complete.

### 2. P3 — math-start behavior remains a correctly labeled invariant, not compatibility evidence

Phase 6 fixes the documentation/evidence-labeling problem from the phase 4 review. It does not — and currently cannot — establish actual Typora cross-boundary math-selection semantics because rendered MathJax selection produces internal MathML/whitespace artifacts. This is acceptable as an explicit clone invariant, but it should remain on the unresolved-compatibility list rather than be treated as a completed Typora alignment item.

### 3. P3 — HTML probe proves literal ownership but not precise caret behavior

The new HTML probe shows pasted `x\n$$\ny` remains inside `<pre>` without escaping or math reinterpretation. However, the output places the paste near the end of visible pre content rather than proving precise caret placement after `abc`. The completion notes are honest about this limitation. HTML ownership can now be treated as evidence-backed; intra-HTML caret geometry should remain unresolved.

## Recommended follow-up ordering

1. Preserve the current scanner-authoritative indented-code ownership invariant.
2. Track blank-line-containing indented-code block splitting as a separate complex-block fidelity issue.
3. Do not upgrade math-start containment from clone invariant to Typora compatibility unless a non-MathJax or otherwise reliable probe establishes it.
4. Treat HTML literal ownership as resolved, but precise caret placement as unresolved.

## Overall assessment

`a08f3ab` successfully closes the most important phase 4 review findings. The parser no longer simultaneously treats math-shaped lines inside established indented code as display math, and the evidence language is now honest about what Typora probes do and do not prove. No new P1/P2 issue was found in this scoped review. The remaining items are narrower fidelity/evidence limitations rather than blockers for the paste-hardening loop.
