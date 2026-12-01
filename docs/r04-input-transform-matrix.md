# Typora R04 — Markdown input-time transformation matrix

Date: 2026-12-01  
Target: Typora macOS 1.14.16 (build 7791)  
Method: REA-led controlled keyboard-input probes, screenshots, saved-source comparison, and bounded static evidence.

Clean-room boundary: this document describes externally visible editing behavior for independent implementation. It does not copy Typora implementation, assets, or proprietary text.

## 1. Evidence artifacts

- Probe runners: `experiments/run_r04_input_transform.py`, `experiments/run_r04_focused.py`, `experiments/run_r04_settings_pass.py`, `experiments/run_r04_extra_pass.py`
- Raw machine-readable results: `evidence/r04-input-transform-results.json`, `evidence/r04-focused-results.json`, `evidence/r04-strictfalse2-results.json`, `evidence/r04-featureson-results.json`, `evidence/r04-extra-results.json`
- Selected compressed visual evidence: `evidence/r04-selected-screenshots/`
- Static evidence index: `docs/r04-static-evidence-index.md`
- Original feature profile: `evidence/r04-original-preferences.txt`
- Feature-enabled profile: `evidence/r04-featureson-preferences.txt`

## 2. Experiment validity notes

1. Saved Markdown alone usually cannot prove transformation, because valid syntax serializes back to the same text. Screenshots are therefore the primary evidence for visual/structural transformation.
2. The first broad pass had two environment confounds: the trial activation dialog reappeared after an app restart, and macOS spelling completion sometimes appeared over text. Those cases were repeated or cross-checked in later passes. The authoritative heading/list/pairing comparison is `strictfalse2`; feature-dependent inline evidence is `featureson`.
3. Probes type characters one at a time. Paste behavior is intentionally out of scope.
4. The original profile had `strict_mode=true` and `enable_inline_math=false`; other optional inline feature keys were absent, meaning bundle defaults applied. In the feature-enabled pass, inline math, highlight, subscript, superscript, and extended symbol pairing were explicitly enabled.
5. After probing, preferences were restored to the original profile.

## 3. Executive conclusions

1. **Heading input is unusual:** typing `# text` in hybrid mode remains literal while the paragraph is being edited, even with a trailing space and after waiting. Pressing Enter completes/reparses the block and converts it into a heading. Evidence: `R04RT-01` to `R04RT-04`.
2. **List and quote prefix transformations happen immediately in the same block.** `- `, `* `, `+ `, `1. `, `> `, and `- [ ] ` produce structured list/quote UI before Enter. Evidence: `R04RT-05` to `R04RT-10`.
3. **Complete inline delimiters transform continuously.** Bold, italic, code, link, strike, nested emphasis, autolinks, emoji shortcode, and footnote references can transform without leaving the paragraph. Evidence: `R04RT-20` to `R04RT-32`.
4. **Optional inline constructs are feature-gated.** In the original profile, highlight/math/subscript/superscript remained literal. With their preferences enabled, all four transformed visually while retaining Markdown source serialization. Evidence: `R04RT-33` to `R04RT-36`.
5. **Multiline raw Markdown cannot always be typed naively.** Pressing Enter creates structured blocks, so setext heading underlines do not combine with the preceding paragraph. A pipe row followed by Enter already becomes a table before the Markdown separator row can be typed normally. Evidence: `R04RT-12` to `R04RT-15`.
6. **`---` is context-dependent.** At document start it opens YAML front matter; after a blank separation it becomes a horizontal rule. In the tested structured editing sequence it did not become a setext H2 underline. Evidence: `R04RT-11` to `R04RT-14`.
7. **Auto-pairing is settings- and context-dependent.** In the default profile, `[` produced `[]` and `(` produced `()`, while `*`, `$`, backtick, `~`, and `=` did not pair. In the feature-enabled profile, `$` produced `$$`; other extended symbols still did not pair in the empty-document single-character probe. Evidence: `R04RT-40` to `R04RT-44`, `R04ST-14` to `R04ST-16`.

## 4. Block-level input matrix

| ID | Typed sequence | Immediate visual behavior | Saved source behavior | Confidence |
|---|---|---|---|---|
| R04RT-01 | `# ` at empty document start | remained literal `#` plus caret; no instant H1 conversion | `# ` | high |
| R04RT-02 | `# text` | remained literal while caret stayed in paragraph | `# text` | high |
| R04RT-03 | `# text ` with trailing space | still literal; trailing space did not trigger conversion | `# text ` | high |
| R04RT-04 | `# text` then Enter | converted to large heading and created following paragraph | `# text\n\n` | high |
| R04RT-05 | `- text` | bullet marker became structured bullet before Enter | `- text` | high |
| R04RT-06 | `* text` | bullet marker became structured bullet before Enter | `* text` | high |
| R04RT-07 | `+ text` | bullet marker became structured bullet before Enter | `+ text` | high |
| R04RT-08 | `1. text` | structured ordered-list marker before Enter | `1. text` | high |
| R04RT-09 | `> text` | quote bar and indented quote content before Enter | `> text` | high |
| R04RT-10 | `- [ ] alpha` | checkbox task item before Enter | `- [ ] alpha` | high |
| R04RT-11 | `---` then Enter at document start | opened YAML front matter editing surface | serialized as empty YAML block `---\n\n---\n\n` | high |
| R04RT-12 | blank-separated `---` then Enter after paragraph | horizontal rule plus following empty paragraph | `intro\n\n---\n\n` | high |
| R04RT-13 | paragraph, Enter, `---`, Enter | horizontal rule; did not combine into setext H2 | `title\n\n---\n\n` | high |
| R04RT-14 | paragraph, Enter, `===`, Enter | did not combine into setext H1; `===` remained a separate serialized block/paragraph rather than transforming the prior paragraph | `title\n\n===\n\n` | medium |
| R04RT-15 | ` ``` ` then Enter then `abc` | interactive code block with language input | closing fence added on save | high |
| R04RT-16 | `$$` then Enter then `x^2` | interactive math block editor and rendered preview | closing `$$` added on save | high |
| R04RT-17 | `| A | B |` Enter `| - | - |` Enter `| x | y |` | first pipe row became a table immediately after Enter; separator text landed inside a table cell; final row remained outside table | malformed mixed serialization | high |
| R04RT-18 | same table shape without leading pipes | did not form a table; later `-` lines behaved as list markers | malformed mixed serialization | high |
| R04RT-19 | `[^1]: note` then Enter | structured footnote definition row/label | `[^1]: note\n\n` | high |
| R04RT-20 | `[id]: https://example.com` then Enter | structured link-reference definition row/label | `[id]: https://example.com\n\n` | high |

### Block-level interpretation

- Prefix container constructs (list/quote/task) are recognized during editing of the current line.
- ATX headings are not recognized as live prefix transformations in the same way. They are converted when Enter causes a block boundary/reparse.
- Special block openers (code fence, math fence, YAML/horizontal rule) use Enter as part of their trigger.
- Table creation from typed pipes occurs too early to permit the conventional multi-line separator-row workflow. A clone should not assume raw multi-line Markdown typing is equivalent to paste/load parsing.

## 5. Inline input matrix

| ID | Typed sequence | Original/default profile | Feature-enabled profile | Confidence |
|---|---|---|---|---|
| R04RT-21 | `**bold** z` | `bold` visually bold, trailing `z` normal | same | high |
| R04RT-22 | `*italic* z` | `italic` visually italic | same | high |
| R04RT-23 | `` `code` z `` | monospace inline code styling | same | high |
| R04RT-24 | `[link](https://example.com) z` | blue link text, URL hidden when inactive | same | high |
| R04RT-25 | `~~strike~~ z` | strikethrough | same | high |
| R04RT-26 | `__bold__ z` | bold | same | high |
| R04RT-27 | `_italic_ z` | italic | same | high |
| R04RT-28 | `**bold *italic*** z` | nested bold+italic rendering | same | high |
| R04RT-29 | `\*notitalic\* z` | escaped delimiters remain literal | same | high |
| R04RT-30 | `https://example.com z` | URL becomes link automatically | same | high |
| R04RT-31 | `:smile: z` | emoji glyph is displayed while source serializes as `:smile:` | same | high |
| R04RT-32 | `text[^1] z` | footnote reference renders as superscript marker even without tested definition | same | high |
| R04RT-33 | `==highlight== z` | literal in original profile | yellow highlight | high |
| R04RT-34 | `$x$ z` | literal in original profile because inline math disabled | math rendering, dollars hidden | high |
| R04RT-35 | `H~2~O z` | literal in original profile | subscript rendering | high |
| R04RT-36 | `X^2^ z` | literal in original profile | superscript rendering | high |
| R04RT-37 | `![alt](img.png) z` with missing image target | small broken-image indicator plus visible Markdown-ish text; full image transformation not proven | not separately tested | medium |

### Inline interpretation

- A complete closing delimiter is generally the trigger for inline restructuring.
- Visual transformation does not remove the Markdown source from the document model; saving serializes the delimiters back.
- Emoji shortcodes are semantic tokens: the user sees an emoji glyph, but the file retains the shortcode.
- Autolink conversion occurs without explicit Markdown delimiters.
- Optional syntax must be modeled as preference-dependent parse features, not fixed grammar.

## 6. Auto-pairing matrix

| ID | Profile | Typed | Saved result | Interpretation | Confidence |
|---|---|---|---|---|---|
| R04RT-40 | default | `[` | `[]` | base bracket pairing active | high |
| R04RT-41 | default | `(` | `()` | base paren pairing active | high |
| R04RT-42 | default | `*` / `$` / `` ` `` / `~` / `=` | same single character | extended symbols did not pair in default profile | high |
| R04RT-43 | extended symbols + inline math enabled | `$` | `$$` | `$` paired when both relevant settings were enabled | high |
| R04RT-44 | extended symbols + all inline features enabled | `*` / `` ` `` / `~` / `=` | same single character | empty-document single-character context suppresses or fails to trigger pairing for these symbols; static evidence shows additional context guards | high for observation, low for general rule |

Static evidence shows base pairing covers brackets/parens/braces/quotes and extended pairing can include `*`, `` ` ``, `~`, `_`, `$`, `^`, `=`, but there are whitespace, escaping, word-boundary, existing-closing-char, and syntax-conflict guards. Therefore R04 does **not** yet provide a complete pairing rule matrix.

## 7. Strict-mode comparison

The original profile had strict mode enabled. A repeat pass with `strict_mode=false` produced the same key heading result: `# text` remained literal before Enter and converted after Enter. Therefore strict mode does not explain the delayed heading conversion in these probes.

Static evidence shows strict mode still affects grammar edge cases:

- ATX heading recognition requires whitespace after `#` in strict mode, while non-strict mode has a looser variant.
- list indentation and task-list recognition have strict-mode branches.

Those edge cases were not fully exercised here.

## 8. Clean-room implementation requirements

1. Implement two related but distinct layers:
   - load/paste/full-document Markdown parser;
   - input-time incremental transformation engine.
2. Do not assume typed input is equivalent to parsing the final Markdown document after every keystroke. Typora's behavior proves block boundaries and editing state matter.
3. Represent inline delimiters as hidden/metadata spans in the structured document, not by deleting source syntax.
4. Trigger inline restructuring when a closing delimiter completes a valid construct, subject to feature flags and escaping.
5. Implement immediate prefix recognition for list/quote/task blocks.
6. Implement delayed/block-boundary conversion for ATX headings if compatibility with observed Typora behavior is desired.
7. Treat Enter as a structural commit operation, not merely insertion of `\n` into raw text.
8. Treat YAML front matter, horizontal rules, setext underlines, and tables as context-sensitive multiline constructs; do not use a single line regex globally.
9. Store emoji as a semantic token or source-preserving construct so display glyph and source shortcode can differ.
10. Implement feature flags for inline math, highlight, subscript, superscript, autolink, emoji, strict mode, and pairing.
11. Implement autopairing as a separate input-editing layer with context guards, not as part of the Markdown parser.
12. Preserve source serialization even when visual structure hides delimiters.

## 9. Open unknowns

| ID | Unknown | Why it matters | Suggested probe |
|---|---|---|---|
| R04U-01 | exact moment/caret rule for heading conversion when clicking away rather than pressing Enter | determines whether trigger is block exit or newline/reparse | type heading then click another block or use arrow navigation |
| R04U-02 | table typing workflow intended by Typora | current evidence shows naive multiline typing fails, but there may be a special gesture | test Tab/Enter inside first table row and typed separator variants |
| R04U-03 | paste versus typed transformation matrix | paste may use full parser rather than incremental input rules | paste complete table/heading/setext samples |
| R04U-04 | complete auto-pair context rules | empty-document probes are insufficient | type pairs before/after words, inside punctuation, next to closers, then backspace |
| R04U-05 | emoji conversion boundary and autocomplete interaction | screenshot shows conversion but autocomplete was not mapped | test partial `:smi`, unknown shortcode, escaped colon |
| R04U-06 | image transformation for existing image files | missing target confounds visual evidence | create local image fixture and type/paste image syntax |
| R04U-07 | autolink boundary rules | punctuation/email/URL variants unknown | test trailing punctuation, bare domain, email, `www.` |
| R04U-08 | strict-mode edge matrix | only heading repetition was compared | compare `#x`, list indentation, task spacing, table recognition |
| R04U-09 | transformation undo granularity | needed to integrate R04 with R06 | undo immediately after each trigger |
| R04U-10 | IME/composition behavior | Chinese/Japanese input may not match ASCII keystroke probes | use IME composition experiments |

## 10. Verdict

R04 is sufficient to shape the P0 editor architecture: the clone needs a structured document model plus input-time transformation rules, not a simple “reparse Markdown after every keystroke” editor. The most important unexpected result is that **Enter is a structural boundary operation**: it changes what typed Markdown means, especially for headings, YAML/horizontal rules, fences, math blocks, and multiline tables.
