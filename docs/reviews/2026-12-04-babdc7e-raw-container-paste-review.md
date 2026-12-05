# Review: Markdown paste hardening phase 4 (`babdc7e`)

Date: 2026-12-04
Reviewer session: `devin-b42ceb200bac42c2a56ea226a1101c49`
Development session: `devin-271b198ca8bc471491da2f8f37cfaa56`
Reviewed commit: [`babdc7e`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/babdc7e5f98a49c398aab0c86cf3f60455f0599d) — raw-container ownership and delimiter completeness

## Scope

Primary scope is `babdc7e`: container-aware paste classification for fenced code, indented code, and raw HTML; whitespace-varied math delimiter protection; odd-backslash escaped pipes in table grid paste; and containment behavior for selections starting inside fenced code/math/YAML. The open table-selection findings from `b31c596` are not re-reviewed here; they were handed off separately as phase 5.

## Validation performed

On the reviewer's checkout of `main` at `babdc7e`:

- `npm test`: 11 files, 142/142 tests passed.
- `npm run lint`: exit 0; warnings only.
- `npm run build`: exit 0.
- `node scripts/token-transaction-matrix.mjs`: exit 0; 89 snapshots, 16 paste assertions passed.
- Initial `npm run test:editing-feel`: 393/394, with only `ime-committed-heading-block-converts-after-composition` failing while reviewer probes were also using browser automation. Isolated rerun: 394/394 pass, matching the previously observed focus/timing sensitivity of concurrent harnesses.
- `npm run test:editor-desktop`: PASS.

Additional reviewer-driven browser checks used temporary Playwright/Vite harnesses for indented-code ownership and math-shaped paste. Temporary scripts were removed afterward.

## Positive observations

- The two main `b49d9bf` regressions are fixed in reviewer reproduction: math-shaped `$$` lines pasted inside fenced code and `<pre>` remain literal, are not backslash-escaped, and do not become math blocks.
- Whitespace-varied pasted math closers (`  $$`, `$$  `) are protected while preserving their original whitespace. The intentional deviation from the inconclusive Typora probes is documented explicitly.
- Pipe splitting now uses odd-backslash ownership rather than the previous single-character lookbehind, which correctly handles both `\|` and even-backslash cases.
- Raw HTML scanning now gives an already-open raw HTML block precedence over YAML/math/fence interpretation, which is the right ownership direction.
- Selection containment for fenced code is supported by a clear Typora probe and matching clone assertion.

## Findings

### 1. P1 — indented-code ownership is still structurally inconsistent: `$$` lines inside indented code are parsed as math blocks

`rawContainerPasteKindAt` and `enclosingMathBlockAt` now try to recognize indented code (`prototype/src/lib/singleParagraphTokenSpike.ts`, lines 2489–2496 and 2729–2735), and paste classification does avoid escaping inside an established indented-code block. However, the actual document scanner still treats indented `$$` lines as math delimiters. In a reviewer reproduction, this initial document:

```markdown
    code
    $$
    abc
    $$
```

already produced `codeBlocks === 1` and `mathBlocks === 1` simultaneously. After pasting `x\n$$\ny` after `abc`, the source remained indented and unescaped:

```markdown
    code
    $$
    abcx
    $$
    y
    $$
```

but the rendered state reported `codeBlocks === 1` and `mathBlocks === 2`. Thus phase 4 fixed the paste-protection decision for this case but not the underlying ownership invariant: the same lines are simultaneously indented code and display math. This is not merely missing probe coverage; it is an observable parser/render ownership conflict in a raw container that phase 4 explicitly claims to handle.

Suggested fix direction: make indented-code scanning ownership-aware in the main block scanner, not only in paste helper scans; add an editing-feel assertion that math-shaped lines inside established indented code produce `codeBlocks === 1` and `mathBlocks === 0`, then verify paste inside that block remains literal.

### 2. P2 — math-start containment is implemented as Typora-compatible, but the Typora evidence does not establish that behavior

The implementation clamps any selection starting inside display math so replacement stays before the closing delimiter (`prototype/src/lib/singleParagraphTokenSpike.ts`, lines 3261–3262), and the clone assertion expects output inside the math block. The checked-in Typora probe tells a different story: `evidence/phase4-paste-probes.json` lines 39–44 records `math-start-caret` as:

```markdown
$$
abc
$$
after# Paste

para **bold**

- one
- twoZ
```

That output places the paste after `after`, outside the math block, not inside it. The follow-up up-arrow probe output is empty and therefore does not resolve the conflict. The keyboard/search probe may be unreliable because rendered math text is difficult to target, but that means the correct conclusion is “inconclusive”, not “evidence-backed containment”. The current docs and completion claim overstate the evidence.

This behavior may still be a reasonable intentional product invariant — preserving the containing raw block is defensible — but it should be labeled as an intentional deviation or unresolved probe area unless a reliable Typora probe demonstrates containment. At minimum, the docs should stop describing math containment as evidence-backed Typora behavior.

### 3. P3 — HTML raw-block regression coverage is implementation-pinned, not Typora-pinned

The completion notes already acknowledge that the Typora keyboard probe did not reliably focus HTML text; `evidence/phase4-paste-probes.json` lines 17–21 shows unchanged source rather than a useful paste result. The clone regression test is valuable, but it is currently pinned by reviewer reproduction plus desired behavior rather than Typora evidence. Since Typora compatibility is the baseline, this should either get a reliable probe using source-mode/caret placement or remain explicitly marked as a clone invariant rather than Typora-derived behavior.

## Recommended follow-up ordering

1. Fix indented-code ownership in the main scanner and add paste/render assertions for math-shaped lines inside indented code.
2. Re-probe math-start selection crossing out of display math with a more reliable caret/selection method; until then label containment as a clone invariant/intentional deviation rather than Typora evidence.
3. Re-probe HTML paste targeting if feasible, or explicitly classify the HTML regression as clone-invariant coverage.
4. Keep the already assigned phase 5 table-selection work independent; none of these findings block it.

## Overall assessment

`babdc7e` fixes the two highest-value phase 2 review regressions: math-shaped lines inside fenced code/HTML no longer get escaped or reinterpreted, and whitespace math closers are protected without whitespace loss. The escaped-pipe scanner is also a real correctness improvement. The remaining weakness is ownership consistency: indented code is recognized by paste helpers but not by the main parser, and the math containment claim is stronger than the collected Typora evidence supports. The commit is still a useful step forward, but the raw-container milestone should not be considered complete until indented-code ownership and evidence labeling are corrected.
