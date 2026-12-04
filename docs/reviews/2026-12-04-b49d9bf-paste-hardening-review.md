# Review: Markdown paste hardening phase 2 (`b49d9bf`)

Date: 2026-12-04
Reviewer session: `devin-b42ceb200bac42c2a56ea226a1101c49`
Development session: `devin-271b198ca8bc471491da2f8f37cfaa56`
Reviewed commit: [`b49d9bf`](https://github.com/Ergou-ren/typora-reverse-engineering/commit/b49d9bf) — `Harden Markdown paste in raw containers and tables`

## Scope

Primary scope is `b49d9bf`: raw-container paste protection, Markdown-table grid paste, and the new paste assertions. Complex cross-block selection paste and noncanonical pipe-table paste are explicitly out of scope here because they are the next assigned phase.

## Validation performed

On the reviewer's checkout of `main` at `b49d9bf`:

- `npm test`: 11 files, 142/142 tests passed.
- `npm run lint`: exit 0; warnings only.
- `npm run build`: exit 0.
- `node scripts/token-transaction-matrix.mjs`: exit 0; 80 snapshots, 7 paste assertions passed.
- `npm run test:editor-desktop`: PASS.
- `npm run test:editing-feel`: 363/363 pass on an isolated rerun.

Test-reliability note: running the editing-feel matrix concurrently with the Electron desktop harness produced three IME-related failures (`ime-committed-bracket-stays-literal`, `ime-committed-list-block-converts-after-composition`, `ime-committed-quote-block-converts-after-composition`). The isolated rerun passed 363/363, so this is not counted as a product failure, but the browser harnesses may be timing- or focus-sensitive when run in parallel.

Additional reviewer-driven browser checks used temporary Playwright/Vite harnesses for edge cases not covered by the checked-in matrix. Temporary scripts were removed afterward and the working tree was clean.

## Positive observations

- The claimed quoted-fence and nested-list-fence cases are implemented and covered: pasted closing fences expand the enclosing fence while preserving quote/list prefixes.
- The common raw-container cases match the collected Typora evidence: exact `$$` in math is escaped, YAML `---` is protected, and the YAML `...` deviation is explicitly documented rather than hidden.
- Pure Markdown table paste now implements the probed first-row distribution behavior, including selected-cell replacement, empty cells, no row/column expansion, caret placement, undo, and preservation of unaffected table whitespace.
- The seven promoted token-transaction assertions are meaningful behavioral assertions over serialized source and token counts; they are much stronger evidence than the old snapshot-only output.
- The documentation is unusually clear about intentional deviations, especially YAML `...` and compact table spacing.

## Findings

### 1. P1 — math/YAML raw-container detection is not container-aware and corrupts literal code/HTML content

`rawContainerPasteKindAt` (`prototype/src/lib/singleParagraphTokenSpike.ts`, around line 2476) scans only YAML and math state. It does not track fenced code, indented code, or HTML raw blocks. As a result, math-shaped lines inside another literal container are misclassified as opening a real math block, and pasted `$$` is incorrectly escaped.

Reviewer reproduction inside fenced code:

Initial Markdown:

~~~markdown
```
$$
abc
$$
```
~~~

Caret after `abc`; paste:

~~~text
x
$$
y
~~~

Actual result:

~~~markdown
```
$$
abcx
\$$
y
$$
```
~~~

The pasted `$$` should remain literal because the caret is inside fenced code. The hybrid output still had one code block and zero math blocks, so this is not a math-block correctness issue; it is unwanted mutation of literal code content.

The same root cause reproduces inside HTML raw blocks. For initial `<pre>\n$$\nabc\n$$\n</pre>`, the same paste produced:

```html
<pre>
$$
abcx
\$$
y
$$
</pre>
```

Suggested fix direction: make raw-container classification use the same container-aware scanner/ownership rules as the rest of the editor, or at minimum track fenced/indented-code and HTML raw blocks before recognizing math/YAML delimiters. Add regression cases for math-shaped text inside fenced code and HTML blocks.

### 2. P2 — whitespace-varied math closing delimiters still split the math block

`protectRawContainerPasteText` protects only lines exactly equal to `$$` (`line === '$$'`), while the editor's own math-block scanner recognizes `/^\s*\$\$\s*$/` as a math fence. Therefore pasted lines with leading or trailing whitespace remain unprotected and close the current math block.

Reviewer reproduction:

Initial Markdown:

```markdown
$$
abc
$$
```

Caret after `abc`; paste either of these whitespace variants:

```text
x
  $$
y
```

or:

```text
x
$$  
y
```

Actual result in both cases was structurally split content with `mathBlocks === 2`; for the leading-whitespace case the source was:

```markdown
$$
abcx
  $$
y
$$
```

This was already mentioned as a non-exhaustive delimiter risk, but the reproduction shows it is not merely missing Typora evidence: it is internally inconsistent with the clone's own math-fence recognition. Add Typora probes for whitespace variants, then either protect every form the clone recognizes as a closing math fence or narrow the clone's fence recognition intentionally.

### 3. P3 — escaped-pipe table cells need explicit probes before the grid logic can be trusted

Markdown table grid distribution uses `splitPipeRowCells`, which splits on every `|` and is not escape-aware, while other table code such as `tableCellRanges` explicitly ignores escaped pipes. That ownership inconsistency makes pasted cells containing `\|` fragile.

A reviewer spot check pasting `| a \| b | y |\n| - | - |\n| u | v |` into a wide existing table did not produce a simple visible corruption; the resulting source was semantically plausible (`cc a \| b` in the first cell, `y` in the next). However, the transformation path depends on later table normalization rather than a clearly owned escape-aware parse, and there is no Typora probe or regression assertion pinning the behavior.

This should be included in the already assigned noncanonical/table paste probe work or in a follow-up table-cell escaping milestone: probe Typora for escaped pipes in pasted table cells, then make cell splitting/parsing escape-aware at the owning boundary.

## Recommended follow-up ordering

The development session has already been assigned phase 3 (complex selections and noncanonical pipe-table paste) so it would not remain idle. When phase 3 reports completion, send these review findings with the next task. Recommended ordering at that point:

1. Fix finding 1 before expanding paste scope further, because it violates literal raw-block semantics inside existing containers.
2. Probe and fix whitespace-varied math closing delimiters.
3. Continue the already assigned complex-selection/noncanonical-table work.
4. Add escaped-pipe table-cell probes and assertions.

## Overall assessment

`b49d9bf` is a substantial improvement and its main advertised happy paths are well tested. It should not be treated as complete raw-container paste hardening, though: the new math/YAML classifier currently leaks across container boundaries, and math delimiter protection is narrower than the clone's own math-fence recognizer.
