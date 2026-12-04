# Core editing-feel compatibility matrix

Date: 2026-12-04
Status: first automated baseline

## Purpose

This matrix turns the R04/R05/R06 Typora evidence into executable browser regressions for the token-authoritative editor. It measures the actual Markdown-module hybrid editor rather than the standalone token spike fixture.

Run:

```bash
npm run test:editing-feel
```

Machine-readable output: `evidence/editing-feel-matrix.json`.

## First baseline

Current baseline: **97/97 pass**. The first corrected 14-case baseline was 11/14 before bracket/paren auto-pairing was implemented.

Passing coverage:

1. ATX heading remains literal while typing and converts on Enter.
2. Bullet and quote prefixes transform immediately.
3. Strong and link inline constructs transform continuously.
4. Local caret expansion reveals inline delimiter atoms; broad selection suppresses expansion.
5. Adjacent simple typing is grouped into one undo unit in the tested sequence.
6. Paste is one undo unit.
7. Hybrid→source→hybrid mode switching alone does not create an undo step.

Initially failing cases now covered:

| Case | Implemented behavior |
|---|---|
| `open-bracket-autopairs` | typing `[` inserts `[]` and places the caret inside in appropriate non-raw-text contexts |
| `open-paren-autopairs` | typing `(` inserts `()` and places the caret inside in appropriate non-raw-text contexts |
| `source-edit-undoable-after-returning-hybrid` | the current matrix passes this case; broader alternating source/hybrid undo sequences still need dedicated coverage |

Closing `]`/`)` overtype an existing auto-inserted closer instead of duplicating it, so typed link syntax such as `[x](u)` remains canonical.

## Methodological note

The first draft of the matrix accidentally read source mode before measuring hybrid visual state. Because returning to hybrid correctly reparses canonical Markdown, that measurement order itself transformed headings and contaminated results. The matrix now captures hybrid visual state before entering source mode. This is an important testing rule for hybrid editors: observation through mode switching can mutate the timing-sensitive state being measured.

## Implementation milestone — bracket/paren auto-pairing

The token-authoritative editor now implements the default-profile R04 pairing behavior for square brackets and parentheses in non-raw-text contexts. Typing an opener inserts the pair and places the caret inside; typing the matching closer over an existing closer moves past it without duplicating source characters. Raw code/math lines are excluded. The compatibility matrix now passes **54/54** current cases.

Remaining limitation: pairing is intentionally conservative and context-dependent only at block granularity. Selection wrapping and empty-pair deletion now have executable baseline coverage; exact Typora caret/selection restoration after wrapping, pairing before punctuation/word characters, escaped closers, and inline-code-span behavior still need additional probes and matrix rows.

## Implementation milestone — expanded R04/R05/R06 coverage

The matrix now covers 97 executable cases across input transformation timing, auto-pairing, active inline expansion, block-start navigation, YAML/front matter creation, horizontal-rule context, interactive code/math fence creation, hidden-delimiter deletion, typed table creation, irregular-table projection/materialization, backward table navigation, soft line breaks in paragraphs/lists/quotes, structural undo boundaries, deletion caret restoration, emoji/subscript/superscript transformation, undo grouping, paste undo, local source undo, cross-mode undo, and redo surface boundaries.

Implemented fixes driven by the matrix:

1. macOS-style `Cmd+ArrowUp` / `Cmd+ArrowDown` document-boundary navigation is canonical-source aware. At document start in a structured heading/list/quote block, the caret clamps to the first editable content position after the hidden block marker, matching the R05 block-boundary rule.
2. Typing `---` at document start and pressing Enter creates an empty YAML front matter block serialized as `---\n\n---\n\n`.
3. YAML front matter is now a real `yamlBlock` wrapper with editable raw YAML lines and hidden canonical fence metadata, instead of a thematic-break/plain-paragraph approximation.
4. Footnote transformation is measured structurally rather than by active expanded text, avoiding confusion between semantic transformation and R05 active-source expansion.
5. Blank lines inside fenced code, display-math, and YAML raw blocks are editable empty leaf lines, so interactive fence creation can place the caret in the content area instead of inside the closing fence marker.

Remaining known gaps: YAML closing `...` is not yet supported, front matter is only recognized at document start, YAML editing does not yet have schema-specific validation/highlighting, and broader structural undo/caret restoration matrices remain open.

## Implementation milestone — softbreak and structural undo probes

Typora probes in `experiments/run_editing_gap_probes.py` / `evidence/editing-gap-probes.json` established four additional behaviors:

1. `Shift+Enter` in a plain paragraph serializes a single newline (`abc\ndef`), unlike Enter's blank-line paragraph boundary (`abc\n\ndef`).
2. Undoing the Enter that converts `# text` to a heading restores the pre-Enter literal line `# text`, so structural Enter is a separate undo boundary from prior typing.
3. After Enter creates a following paragraph and text is typed there, one undo removes the text first while leaving the created paragraph boundary.
4. After undoing deletion of a trailing character, the caret is restored before the restored character; typing `y` in the probe produced `abcyx`, not `abcxy`.

The clone now implements these behaviors. Trailing single newlines have a terminal editable empty leaf position so `Shift+Enter` at document end can receive following text. Structural Enter transactions close the prior typing history group, first input at a line start starts a new group, and deletion transactions seed the pre-deletion selection bookmark at the deletion boundary so undo caret restoration matches the probe.


## Implementation milestone — blank separator probes

Controlled Typora probes in `experiments/run_blank_line_probes.py` / `evidence/blank-line-probes.json` corrected an important modeling assumption: ordinary blank lines outside raw blocks are **not editable empty lines** in the hybrid visual model. From document start, one ArrowDown skips the blank separator and lands in the following paragraph; typing `x` produces `abc\n\nxdef`, and multiple preserved blank separators similarly produce `abc\n\n\nxdef`. Backspace at that following-paragraph position removes the blank separation and joins the paragraphs. Enter at that position inserts an additional paragraph boundary while preserving the surrounding blank-separated structure.

The clone already follows this separator model because ordinary blank lines remain canonical suffix data rather than visible editable blocks. The matrix now locks the behavior with four cases: single/multi blank ArrowDown typing, Backspace paragraph joining, Enter boundary insertion, and exact preservation of multiple blank separators. Current matrix baseline: **49/49 pass**.

Remaining unknown: Enter behavior around documents with three or more existing newline separators is nonlinear in Typora probes and should not yet be generalized into a simple “insert two newlines” rule. This edge needs a dedicated paragraph-model probe before further implementation.

## Implementation milestone — softbreak-spanning inline constructs

Inline tokenization now spans adjacent plain softbreak paragraph lines. A construct such as `**abc\ndef**` is tokenized once across the newline, while the newline itself remains represented by the canonical block suffix rather than an inline text character. The opening/closing delimiter atoms stay on their original physical lines, strong marks apply to both visual lines, and exact canonical serialization is preserved. Matrix coverage types the construct interactively through Shift+Enter and verifies source plus rendered strong content. Current matrix baseline: **50/50 pass**.

Current scope: grouping is limited to adjacent plain paragraph lines without leading spaces and excludes setext-heading boundaries. List continuation lines, block quotes, table cells, and raw blocks still use line-local inline tokenization.

## Implementation milestone — hybrid list-structure compatibility cases

The compatibility matrix now also exercises list structural editing in the real Markdown-module hybrid editor rather than only in the standalone token spike: Tab indents a list item, Shift+Tab outdents it, Enter in an ordered list renumbers following items, and Enter on an empty list item exits the list. Current matrix baseline: **61/61 pass**.

Testing note: because `hybridState()` intentionally measures through source mode and then returns to hybrid, it can move browser focus out of the hybrid editor. Multi-step keyboard cases must explicitly refocus the hybrid editor after each matrix measurement; this is a test harness rule, not an application behavior change.

## Implementation milestone — list continuation editing

Typora probes in `evidence/list-continuation-probes.json` show three list-continuation behaviors now implemented in the clone: Enter on an empty indented continuation replaces it with a sibling list item; Backspace on that empty continuation removes the continuation line; Enter in a nested continuation creates the new item at the nearest preceding list-marker indentation rather than always using the owning root item. Current matrix baseline: **61/61 pass**.






## Implementation milestone — fence/table boundary hardening and adjacent HTML breaks

Review-driven hardening now keeps mismatched or information-bearing fence marker lines inside fenced code, prevents paragraph/quote inline constructs from closing across fenced-code boundaries, treats shallow top-level fences as ordered-renumbering boundaries, and refuses table Shift+Enter for cross-cell selections, virtual cells, and pipe-shaped text inside fenced code. Desktop validation uses an ephemeral CDP port written by the launched Electron profile rather than a probe-then-rebind fixed port. Adjacent `<br />` markers are covered as independent hidden constructs and are layout-verified to produce a blank visual line (`deltaY` about two line heights) in both browser matrix and Electron desktop. Current matrix baseline: **97/97 pass**.

## Implementation milestone — HTML break visual rendering

Typora probes in `evidence/html-break-probes.json` confirm that `<br />` in both table cells and plain paragraphs is semantic inline HTML: Copy as HTML Code preserves it as a real `<br />`/`<br>` element inside rendered inline content. The clone now tokenizes `<br>`, `<br/>`, and `<br />` as hidden per-character `htmlBreak` syntax atoms rather than visible literal text. Inactive atoms render a visual line break through the final atom's decoration while preserving one logical cursor position per canonical character; when the caret activates the construct, the source characters expand and the visual break is suppressed. Inline code, math spans, image alt text, and footnote labels are excluded, escaped `\\<br />` is not tokenized, and strong/link constructs can span the break. Matrix and Electron desktop validation measure actual layout Y positions, not just DOM presence. Current matrix baseline: **88/88 pass**.

## Implementation milestone — container softbreak link and boundary hardening

Cross-softbreak link parsing is now explicitly covered in list continuations and nested quotes, including the split-destination form `- [abc / indented ](u) tail`. Review-driven hardening also covers raw-container boundaries: inline tokenization no longer crosses fenced-code boundaries, ordered renumbering tracks fence character/length and stops at top-level fences, mixed two-space continuations renumber following ordered items, table Shift+Enter only applies inside real table cells and replaces active selections, and empty list-quote Backspace behaves consistently with or without a trailing space. Current matrix baseline: **86/86 pass**.

## Implementation milestone — container softbreak inline parsing

Typora probes in `evidence/container-softbreak-probes.json` show that inline strong/link constructs can span softbreak lines inside quotes and list continuations. The clone now groups same-prefix quote lines and list-item continuation lines for inline tokenization while keeping physical newlines in canonical block suffixes. Matrix and unit tests verify exact serialization plus strong marks across `> **abc / > def**` and `- **abc / indented continuation`.

Typora table probing shows Shift+Enter inside a table cell serializes `<br />` rather than a physical newline. The clone now implements that transformation; because the cell remains one canonical table line, inline strong can span the `<br />` marker. Current matrix baseline: **79/79 pass**.

Review hardening in the same stage: ordered-list renumbering now skips fenced-code regions instead of terminating or renumbering literal numeric code lines, nearest-list scanning ignores YAML front matter scalar content, matrix failure exits nonzero, and the desktop runner uses randomized CDP ports plus temporary-profile cleanup. Empty list-quote Backspace after a nonempty quote now follows the Typora-observable continuation model: it deletes the empty quote line and returns the caret to the previous quote text end.

## Implementation milestone — quote boundary and regression hardening

Typora probes in `evidence/quote-boundary-probes.json` cover multiline quote Enter, trailing empty quote lines, quote-in-list continuation, and empty list-quote Enter/Backspace boundaries. The clone now implements those boundary transformations: a nonempty preceding quote line causes empty-quote Enter to continue the quote; an empty quote following an empty separator exits; indented/list quotes preserve list indentation when their marker is removed. Matrix coverage includes multiline quote shape, trailing empty quote continuation, list-quote Enter shape, empty list-quote Enter, and empty list-quote Backspace. Current matrix baseline: **72/72 pass**.

Independent review also exposed five confirmed regressions in the list/quote continuation implementation: ordered continuation double-increment, task continuation checkbox loss, fenced-code list-like text influencing nearest-list lookup, ordered empty-continuation renumber bypass, and empty-quote Enter caret placement. Each now has a matrix regression case. The alleged empty-continuation Backspace content bug was not confirmed as a content mutation once typing was asserted; the missing cursor-position assertion was added instead. Unit coverage also increased from 94 to 98 tests, though high-level Enter/Backspace behavior is still primarily matrix-covered rather than unit-tested.

Desktop validation: `npm run test:editor-desktop` launches the real Electron app through a unique temporary profile and verifies list Tab/Shift+Tab, empty/nested list continuation Enter, quote Enter/exit/start-Backspace, nested quote Enter, multiline quote Enter, and list-quote Enter. Known limitation: caret placement inside a trailing-whitespace empty list-quote line remains uncertain in real desktop interaction; browser matrix covers the canonical transformation, but desktop clicking did not reliably place the caret in that invisible empty line.

## Implementation milestone — quote and nested-quote compatibility

Typora probes in `evidence/quote-behavior-probes.json` show quote Enter creates an empty quote separator line plus a new quote content line (`> abc` → `> abc\n>\n> `), empty quote Enter exits the quote, quote-start Backspace removes the marker, and nested quote prefixes repeat through Enter. The clone now implements these behaviors and recognizes consecutive `>` markers as structural quote prefix. Current matrix baseline: **61/61 pass**.

## Implementation milestone — raw-format boundaries, history grouping, and inline-code shortcut

Review-driven hardening now treats quoted fence marker lines as raw even on their opening line, recognizes simple `pre/script/style/textarea` raw HTML lines inside quote containers, prevents fenced HTML-shaped text from poisoning later paragraph formatting, accepts one-space soft continuations for cross-line formatting, rejects selections crossing fenced code, and keeps indented `****` templates editable instead of projecting them as thematic breaks. Formatting transactions now close the following typing history group and redo restores the formatted selection rather than jumping to the document end.

Typora probes in `evidence/inline-code-shortcut-probes.json` show that selecting plain text and pressing Ctrl+` serializes `` `abc` ``, while repeating the shortcut inside the inline-code core unwraps it. The clone implements the same selected-text toggle and chooses a backtick delimiter longer than any backtick run inside the selection. Current matrix baseline is recorded by `evidence/editing-feel-matrix.json`; see the stage summary for exact command results.

Remaining scope: HTML raw handling is limited to simple `pre/script/style/textarea` containers rather than a full HTML block parser, inline-code shortcut behavior for empty selections is not yet implemented, and complex partial selections across nested inline-code delimiter boundaries are not split intelligently.

## Implementation milestone — clipboard race hardening and strikethrough shortcut

Review-driven hardening now prevents an unresolved Mod+K clipboard read from overwriting source-mode edits, treats only actual emphasis delimiter atoms as Mod+I unwrap candidates, leaves fully emphasized literal-text selections unchanged instead of deleting literal underscore characters, detects inline-code spans across soft line endings, and parses balanced parentheses inside inline link destinations such as `[abc](https://example.com/a(b))`.

Typora accessibility/menu probes in `evidence/strike-shortcut-probes.json` show Format > Strike uses Ctrl+Shift+`; selecting plain text produces `~~abc~~`, and selecting the core of existing strikethrough returns `abc`. The clone implements that toggle for nonempty selections. Browser matrix baseline: **165/165 pass**.

Remaining scope: strikethrough empty-selection templates are not implemented, partial unwrapping inside an already emphasized range is still a no-op rather than a split-range toggle, and link destinations with titles are not yet fully modeled for inline links.

## Implementation milestone — raw editing boundaries, formatting history, and strike template

Review-driven hardening now keeps Enter inside quoted HTML lines within the same quote container, restores the original content range after inline-code unwrapping, inserts boundary spaces when the selected inline-code content is itself a backtick, routes Mod+Y through the same formatting-aware redo path as Mod+Shift+Z, and prevents raw-context Mod+K from bubbling into the workspace command palette. Formatting redo selection records are now tracked as an ordered undo/redo event sequence rather than searched by final document text alone.

Typora probing also confirms that an empty strikethrough shortcut selection becomes a fillable template: typing `x` after Ctrl+Shift+` serializes `~~x~~`. The clone implements that template. Because canonical Markdown cannot distinguish the transient four-tilde template from a valid four-tilde fence marker, only the exact document state produced by the shortcut is treated as a transient editable template; other `~~~~` lines still use the normal fence path. Matrix baseline after that stage was **171/171 pass**.

## Implementation milestone — delimiter identity, transient templates, and inline-code templates

Review-driven hardening now captures the Mod+K selection at key-press time before awaiting the clipboard, distinguishes direct emphasis delimiter constructs from inherited outer formatting, unwraps emphasis across simple softbreak paragraphs, prevents fenced backticks from pairing with ordinary paragraph text outside the fence, and merges separate strikethrough constructs across a continuous selection instead of corrupting their delimiters. Typora probing in `evidence/strike-multi-shortcut-probes.json` shows that selecting across `~~one~~ and ~~two~~` produces the merged form `~~one and two~~`.

Typora probing in `evidence/inline-code-empty-shortcut-probes.json` also shows that Ctrl+` on an empty selection creates a two-backtick template and typing `x` produces `` `x` ``. The clone implements that template. Legal four-tilde fences remain fenced code unless the exact `~~~~` document state was just generated as the transient strikethrough template. Current matrix baseline: **178/178 pass**.

Remaining scope: partial formatting operations that would require splitting an outer emphasis range are still safe no-ops, and complex partial selections overlapping only part of a strikethrough construct do not yet split or merge that construct.

## Implementation milestone — transient fence parsing and underline shortcut

Review-driven hardening now keeps `~~~~` lines inside backtick fences literal, accepts four tildes as the closer of a fence opened with three tildes, and treats only editor-registered transient empty `~~~~` templates as strike templates in block splitting, raw-container scanning, leaf projection, and inline-opaque scanning. This prevents content following a fresh strike template from becoming raw while preserving legal four-tilde fenced code. Inline-code unwrapping now accounts for the boundary spaces inserted around content that is itself a backtick, so `` `` ` `` `` toggles back to `` ` `` instead of wrapping another layer.

Typora probing in `evidence/underline-shortcut-probes.json` shows that Cmd/Ctrl+U wraps selected text as `<u>abc</u>`, toggles existing underline back to `abc`, and typing into the empty-selection template produces `<u>x</u>`. The clone now tokenizes `<u>...</u>` as hidden syntax atoms with nested inline parsing, renders underline through a dedicated mark, and implements the same shortcut behavior while excluding raw text contexts. Current matrix baseline: **186/186 pass**.

## Implementation milestone — delimiter merging, transient fence offsets, and clear formatting

Review-driven hardening now merges separate emphasis constructs across a continuous selection without cross-pairing their delimiters, while preserving nested interior emphasis that does not touch the selection boundary. Emphasis delimiter detection also works inside heading leaf blocks rather than only plain paragraphs. Strikethrough merging escapes a leading literal tilde when necessary so the result cannot be reinterpreted as a tilde fence, and empty inline-code template insertion is suppressed when adjacent backticks would create a fence.

Transient strikethrough-template recognition is now keyed by canonical line start offsets through block splitting, raw-container scanning, and leaf projection. This keeps an existing `~~~~` fenced code block intact when a fresh empty template is inserted on a later blank line, and stale template offsets are pruned once the line no longer matches the empty template. Desktop validation also establishes that the previously reported leading-newline loss was a Playwright `insertText` harness artifact: pressing Enter as a user in source mode preserves `\nafter` when returning to hybrid mode.

Typora probes in `evidence/clear-format-shortcut-probes.json` show that Cmd/Ctrl+\\ removes strong/emphasis, underline, inline-code, and link formatting while leaving plain text, math, and highlight syntax unchanged. The clone implements that clear-formatting operation for fully contained inline constructs and refuses unsafe partial-construct clearing rather than corrupting delimiters. Current matrix baseline: **194/194 pass**.

## Implementation milestone — transient-template invalidation and strong-toggle parity

Transient strikethrough template offsets are now remapped across single-range canonical edits, so inserting text or paragraph structure before an unfilled `~~~~` template keeps the shifted template editable instead of turning it into a fence. Edits overlapping the template start invalidate that registration, and undo/redo entry points clear stale registrations; later legal fences at the same location are therefore not misclassified.

Typora probes in `evidence/strong-underscore-shortcut-probes.json` show that Mod/Ctrl+B unwraps `__abc__` to `abc`, and a second invocation rewraps it using the canonical asterisk form `**abc**`. The clone now validates actual strong delimiter constructs for both `**` and `__`, restores the unwrapped content selection correctly, and applies the same selection restoration fix to emphasis and strikethrough toggles. Current matrix baseline: **198/198 pass**.

## Implementation milestone — nested clear-formatting safety and inline link titles

Review-driven hardening now restricts clear-formatting delimiter removal to syntax units directly owned by the clearable construct. Nested image destinations and alt text, escapes, highlight markers, footnote references, and emoji syntax inside a removed strong/emphasis span are preserved instead of being treated as inherited syntax and deleted. Strikethrough merging escapes unescaped literal tildes at either boundary of the merged content, and emphasis merging keeps leading/trailing whitespace outside the newly inserted delimiter pair.

Typora probes in `evidence/link-title-probes.json` show that edit-save round-trips preserve inline link titles written with double quotes, single quotes, or parentheses. The clone now parses those optional title suffixes while extracting the actual link destination, renders the label as a link, and preserves the complete canonical source. Current matrix baseline: **204/204 pass**.

## Implementation milestone — transient-template input mapping and image titles

Review-driven hardening now remaps transient strikethrough template offsets for ordinary fast-path text input as well as full canonical rebuilds, invalidates a registration when an edit or paste replaces the template start, and only clears registrations when undo/redo actually restores a transaction. Inline token analysis is scoped to individual table cells where appropriate, so literal backticks in neighboring cells cannot pair across cell boundaries and corrupt strong toggles.

Typora probes in `evidence/image-title-probes.json` show that edit-save round-trips preserve image titles written with double quotes, single quotes, or parentheses. The clone now scans image destination/title suffixes with balanced parentheses and quoted-title awareness while retaining the existing Typora-compatible raw-space destination behavior; all three title forms render as images and round-trip their canonical source. Current matrix baseline: **211/211 pass**.

## Implementation milestone — delimiter ownership, malformed-link rejection, and structured titles

Review-driven hardening now tracks the direct owner construct for delimiter atoms after nested construct IDs are reordered. Clear formatting therefore removes strong closing delimiters nested inside superscript ownership, strikethrough merging escapes complete leading/trailing literal tilde runs rather than only the final character, and Mod+I normalizes selections that include boundary whitespace before deciding whether to unwrap or merge emphasis. Inline link scanning now rejects a destination when whitespace arrives while balanced-parenthesis depth is still open, so malformed input such as `[x](a(b "tip")` remains visible literal text instead of becoming a hidden partial link.

Inline link and image titles are now exposed as structured mark metadata in addition to canonical-source preservation. Parsed title text is applied to the rendered link/image element for browser-native tooltip behavior while the source form, delimiters, and escapes continue to round-trip unchanged. Current matrix baseline: **215/215 pass**.

## Implementation milestone — table-boundary scoping, angle image destinations, and autopair context

Review-driven hardening now scopes table-cell inline tokenization only when the caret is inside a structurally valid table. A single pipe-shaped line without a header separator, such as `| **a | b** |`, remains a plain inline paragraph, so strong delimiters spanning the pipe can be toggled instead of being duplicated as separate cell-local fragments. Image destination scanning now treats parentheses inside an angle-bracketed destination as destination text, so `![logo](<a(b.png> "title")` renders as an image with structured title metadata rather than a malformed link.

Typora probes in `evidence/autopair-context-probes.json` show that typed `[`/`(` auto-pair before closing `]` or `)` and at document end, but not before a word or comma. The clone now follows that context rule instead of treating ordinary punctuation such as a comma as an autopair trigger. Current matrix baseline: **225/225 pass**.

## Implementation milestone — precise strike escaping and YAML dot closing

Review-driven hardening now escapes each unescaped trailing tilde independently when merging strikethrough, so content ending in `\~~` cannot combine with the inserted closing delimiter and close the construct early. Already escaped tildes are preserved instead of blindly re-escaping the complete run.

Typora HTML-copy probes in `evidence/yaml-closing-probes.json` show that both `---` and `...` close YAML front matter: following `**body**` is copied as `<strong>body</strong>` rather than remaining inside front matter. The clone now recognizes `...` as a closing YAML fence while preserving its exact marker in canonical source. Current matrix baseline: **227/227 pass**.

## Implementation milestone — autopair punctuation and inline-code contexts

Typora probes in `evidence/autopair-punctuation-probes.json` confirm that `[`/`(` do not auto-pair before `.`, `;`, `:`, `!`, or `?`, matching the clone's context rule. Typora probes in `evidence/autopair-inline-code-probes.json` also show that typing `[` inside inline-code content does not auto-pair, while typing at the end boundary before the closing backtick still produces `[]`; the clone now distinguishes inline-code content from its delimiter boundary. Current matrix baseline: **239/239 pass**.

## Implementation milestone — YAML scanner parity, UTF-16-safe strike escaping, and inline-math autopair

YAML `...` closing is now recognized consistently across HTML-block scanning, raw-container scanning, indented-code/fence scanning, list-prefix scanning, and leaf projection, so front matter cannot swallow the rest of the document in editing operations. Strikethrough trailing-tilde escaping now operates by UTF-16 string indexes rather than code-point arrays, preserving emoji before boundary tildes. Typora probes in `evidence/autopair-inline-math-probes.json` show inline math has the same autopair suppression/boundary behavior as inline code; the clone covers both. Current matrix baseline: **243/243 pass**.

## Implementation milestone — opaque-inline closing character input

Typing `]` or `)` inside inline-code/math content no longer invokes the normal autopair overtype rule, so an existing literal closing bracket is not swallowed. Current matrix baseline: **245/245 pass**.

## Implementation milestone — autopair selection preservation

Typora probes in `evidence/autopair-selection-probes.json` show that wrapping a selection with `[` or `(` keeps the wrapped content selected: typing `x` immediately afterward replaces it, producing `[x]` or `(x)`. The clone now restores that selection instead of collapsing the caret after the wrapped content. Current matrix baseline: **247/247 pass**.

## Implementation milestone — escaped closer overtype evidence

Precise Typora caret probes in `evidence/autopair-escaped-closer-precise-probes.json` show that typing `]` or `)` immediately before an escaped literal closer still overtypes that closer rather than duplicating it. The clone already matched this behavior; executable matrix and desktop coverage now pin it down. Current matrix baseline: **249/249 pass**.

## Implementation milestone — heading level shortcuts

Typora probes in `evidence/heading-shortcut-probes.json` show that Cmd+1/2 converts the current plain paragraph to the corresponding ATX heading, changes an existing heading level, and repeating the same level is idempotent rather than toggling it off. The clone now implements Mod/Ctrl+1–6 for ordinary top-level paragraph/heading lines while excluding raw blocks and other structural blocks. Current matrix baseline: **253/253 pass**.

## Implementation milestone — inline HTML entities

Typora HTML-copy probes in `evidence/entity-probes.json` show that named, decimal, and hexadecimal entities in ordinary inline text render with entity semantics while canonical Markdown source is preserved: `&amp;`, `&copy;`, `&#169;`, and `&#x1F600;` are not treated as plain literal ampersand text. Invalid entities, backslash-escaped entities, and entities inside inline code remain literal. The clone now tokenizes valid entities as canonical inline constructs, renders their decoded glyph while inactive, preserves exact source text, and excludes invalid/escaped/code-span forms. Typora HTML-copy probes in `evidence/entity-destination-probes.json` also show that entities inside inline/reference link destinations and titles remain literal rather than being decoded into URL or title metadata; executable coverage now pins that boundary as well. Current matrix baseline: **259/259 pass**.

## Implementation milestone — setext headings and raw-block heading shortcut safety

Typora probes in `evidence/setext-probes.json` show that a paragraph immediately followed by `===` or `---` is a level-one/two setext heading, while a blank line before `---` makes it a thematic break. Only the immediately preceding line joins the heading: in `abc\ndef\n===`, `abc` remains a paragraph and `def` becomes the heading. Typing Enter before the underline creates a separate paragraph rather than a setext boundary. Additional probes in `evidence/setext-indent-probes.json` and `evidence/setext-length-probes.json` show that underline indentation up to three spaces and trailing spaces are accepted, four-space indentation is literal, and Typora requires at least two underline characters.

The clone now follows those parsing boundaries. Heading shortcuts are also raw-block safe: Mod/Ctrl+1–6 no longer mutates YAML or math block contents. On a setext heading, Mod/Ctrl+1/2 changes or preserves the underline level (`===` ↔ `---`) instead of leaving a stray underline, while Mod/Ctrl+3–6 converts the text line to the corresponding ATX heading and removes the underline, matching `evidence/setext-probes.json` and `evidence/setext-shortcut-extra-probes.json`. Current matrix baseline: **274/274 pass**.

## Implementation milestone — active entity source editing and reference links

Entity constructs now reveal their full canonical body while active: entering `&copy;` exposes the editable entity name rather than only `&` and `;` around the decoded glyph. Inactive entities still render their decoded character through the entity token presentation.

Typora probes in `evidence/reference-link-probes.json`, `evidence/reference-link-boundary-probes.json`, `evidence/reference-link-editing-probes.json`, `evidence/reference-link-raw-probes.json`, and `evidence/reference-link-html-probe.json` show that full reference links `[x][id]` and collapsed references `[x][]` resolve case/whitespace-normalized labels, shortcut references `[x]` remain literal, and reference-style images remain literal. Definition lines are visible editable lines, use the first duplicate definition, do not consume multiline titles, and are ignored inside fenced code, YAML, math, and supported raw HTML blocks. The clone now scans definitions, resolves reference links with titles, renders definition lines as canonical editable source, and preserves exact Markdown through round trips. Current matrix baseline: **294/294 pass**.

## Implementation milestone — IME composition safety and list-nested setext guard

Typora dynamic probes in `evidence/ime-probes.json` show real Pinyin preedit as visible phonetic text (`ni hao`), normal committed text (`你好`), post-commit caret ordering (`你好x`), whole-composition undo behavior, stable composition inside an existing autopair (`[ni hao]` → `[你好]`), and no autopairing for Chinese punctuation (`（`, `【`, `「` and their closers remain single characters). Static behavioral evidence in `evidence/ime-static-analysis.json` shows that Typora suppresses normal editing behavior while composition is active, then reparses/brushes the focused block and records an undo snapshot after composition end.

The clone now follows that contract: ordinary canonical typing and autopair handlers return to native composition handling while `view.composing` is active, inline retokenization is suspended during preedit, and a post-composition refresh reparses only when inline or block structure actually differs. Artificial composition matrix coverage pins suppression and post-commit conversion for list, heading, quote, inline structure, table cells, brackets, and Chinese punctuation. This stage also fixes the reviewed list-continuation boundary: indented setext-looking lines in `- item\n  abc\n  ===` remain inside the list instead of becoming a top-level heading, and heading shortcuts leave their canonical source unchanged. Current matrix baseline: **314/314 pass**.

## Implementation milestone — live reference definitions and Typora autolink boundaries

Review-driven hardening now treats visible reference-definition lines as token-affecting input even when their characters are ordinary text. Completing `[id]: /url` after an unresolved `[x][id]` therefore reparses the document immediately and resolves the reference without requiring an unrelated structural edit.

Typora HTML-copy probes reproduced by `experiments/run_autolink_probes.py` in `evidence/autolink-probes.json`, `evidence/autolink-boundary-probes.json`, `evidence/autolink-more-probes.json`, and `evidence/autolink-extra-probes.json` show that bare `http(s)` URLs, `www.` hosts, and email addresses autolink, while `ftp:` does not. Bare `www` links gain an `http://` destination prefix and bare emails gain `mailto:`. Typora accepts uppercase schemes/hosts, links even a one-character URL host, requires a dotted host after `www.`, requires at least a two-letter email TLD, terminates email matching before `/` or query punctuation, strips trailing ASCII punctuation and quotes, trims unmatched outer closing brackets/parentheses/braces, preserves balanced or unclosed parentheses inside URLs, and stops bare URL scanning before non-ASCII text. The clone now implements those boundaries and continuously recognizes typed bare URLs/emails. Current matrix baseline: **338/338 pass**.

## Implementation milestone — structured Markdown paste across block contexts

Typora probes in `evidence/markdown-paste-probes.json`, `evidence/markdown-paste-context-probes.json`, `evidence/markdown-paste-focused-probes.json`, `evidence/markdown-paste-table-probes.json`, `evidence/markdown-paste-list-kind-probes.json`, and `evidence/markdown-paste-list-fragment-probes.json` show that pasting a multi-block plain-text Markdown document parses as Markdown in an empty document or paragraph, adapts block structure inside lists and quotes, merges a pasted list fragment into sibling list items, uses `<br/>` for multiline text inside table cells, keeps pasted Markdown literal inside fenced code, expands an outer fence when the pasted text contains a conflicting closing fence, places the caret inside the final pasted code block's content, and treats the paste as one undo unit. Supplemental table-position and pure-table paste probes are retained in `evidence/markdown-paste-table-list-extra-probes.json`, `evidence/markdown-paste-table-position-probes.json`, and `evidence/markdown-paste-table-row-probes.json`; their full grid-distribution semantics remain a known limitation. Probes are reproducible with `experiments/run_markdown_paste_probes.py` and `experiments/run_markdown_paste_context_probes.py`.

The clone now normalizes trailing newlines outside raw blocks, prefixes subsequent pasted lines inside blockquotes, opens a sibling list item and indents continuation blocks for multiline list pastes, inserts list fragments as sibling items, converts table-cell newlines to `<br/>` while preserving the first-line-only behavior observed when the pasted document contains a Markdown table, expands conflicting outer code fences, and restores the paste caret before a final closing fence. This stage also fixes list-continuation inline reconstruction so strong/link syntax in indented continuation paragraphs is not lost when the document is reserialized. Matrix baseline at that milestone: **348/348 pass**.

## Implementation milestone — Markdown paste hardening, phase 2

Typora probes in `evidence/raw-container-paste-probes.json` show that pasted closing fences inside quoted and nested-list fenced code expand the enclosing fence to four backticks; pasted `$$` inside display math is escaped as `\$$`; pasted `---` inside YAML front matter is protected with a leading zero-width space. The same probes show Typora does **not** protect a pasted `...` YAML terminator. The clone implements the confirmed fence/math/YAML `---` behavior and intentionally deviates for YAML `...` by protecting it too, preserving the raw-container invariant instead of reproducing Typora's ambiguous split-source outcome. Probes are reproducible with `experiments/run_raw_container_paste_probes.py`.

Typora probes in `evidence/table-grid-paste-probes.json` show that a clipboard consisting of a pipe table distributes only the table header row into the existing table: the first cell is inserted at the caret with a separating space in a nonempty cell, following cells replace available cells in the current row, additional pasted rows are ignored rather than expanding rows, and overflow columns are ignored rather than expanding columns. The paste caret lands in the last pasted cell and the operation is one undo unit. Selection probes in `evidence/table-grid-selection-probes.json` also confirm that replacing a selected cell distributes the pasted row from that cell without row or column expansion. The clone implements those behaviors. It deliberately does not copy Typora's padded/aligned table whitespace rewriting: rewritten target rows keep the clone's compact canonical table spacing while unaffected table lines are preserved, consistent with source preservation. Probes are reproducible with `experiments/run_table_grid_paste_probes.py` and `experiments/run_table_grid_selection_probes.py`.

The token transaction matrix now promotes key paste snapshots to behavioral assertions, so `node scripts/token-transaction-matrix.mjs` is pass/fail evidence for those cases rather than only diagnostic snapshots. Current matrix baseline: **385/385 pass**.

## Implementation milestone — Markdown paste hardening, phase 3

Typora probes in `evidence/complex-selection-paste-probes.json`, `evidence/yaml-selection-paste-probes.json`, and `evidence/cross-table-cell-paste-probes.json` cover paste replacement of inline selections, cross-paragraph selections, selections crossing list/quote/fence/math/YAML boundaries, table-cell selections, cross-table-cell selections, cross-table-boundary selections, and whole-document selections, including caret and single undo. The clone implements these behaviors at canonical-source range granularity. For selections beginning in a table and crossing cell or table boundaries, it preserves a rectangular table skeleton, keeps unselected prefixes/suffixes, converts pasted newlines to `<br/>`, preserves a final newline consumed by a true selection, preserves the YAML closing delimiter when a selection crosses out of YAML, and keeps the caret after the pasted cell content; whitespace is compact rather than Typora's padded form.

Typora probes in `evidence/noncanonical-table-paste-probes.json` show that pipe-table-like clipboards have inconsistent behavior. The clone implements the high-confidence subset for pure clipboards whose lines all have leading/trailing pipes: nonstandard separator rows, inconsistent column counts, and header/separator-only clipboards distribute the first row without row/column expansion. Clipboards with missing leading or trailing pipes remain unresolved because Typora's plain-grid merge behavior is inconsistent; the clone preserves those lines literally in the cell instead of guessing. A clipboard containing a pipe table followed by ordinary Markdown is intentionally **not** truncated as Typora does; it is preserved as escaped `<br/>` cell content to avoid silent data loss. Current matrix baseline: **385/385 pass**.

## Implementation milestone — Markdown paste hardening, phase 4

Raw-container paste classification is now container-aware: fenced code, indented code, and HTML raw blocks are checked before math/YAML ownership, so math-shaped lines inside those literal containers are not escaped or reinterpreted. Math pasted-closing protection covers whitespace variants recognized by the clone (`  $$` and `$$  `) by escaping the delimiter while preserving its surrounding whitespace. Typora probes confirm that it does not escape those whitespace forms, but the keyboard probes could not establish whether Typora treats them as structural closers; because the clone parser does, protecting them is an intentional conservative deviation.

Escaped pipes in pasted table rows are split with odd-backslash ownership, so `\|` remains inside the owning cell rather than becoming a grid boundary. A pure table paste also clears remaining target-row cells after the pasted row width, matching the escaped-pipe probe's wide-table behavior. The clone intentionally preserves whitespace after an escaped pipe (`\| b`); Typora's probe serializes the same cell as `\|b`, a spacing loss we do not copy. Missing leading/trailing-pipe plain-grid paste remains intentionally unimplemented because Typora's behavior is inconsistent.

Phase 4 probes are in `evidence/phase4-paste-probes.json` and `evidence/phase4-math-start-probe.json`, reproducible with `experiments/run_phase4_paste_probes.py` and `experiments/run_phase4_math_start_probe.py`. The fenced-code math-shaped probe is clear; the HTML keyboard probe was inconclusive because Typora did not reliably focus the HTML text target, so the HTML regression is pinned from the independent review reproduction instead. Selections starting inside fenced code, math, or YAML and crossing out of the raw container preserve the closing delimiter and following content; the clone implements high-confidence containment behavior for fenced code, while math containment is retained as a clone invariant because rendered-math probes remain unreliable; YAML already had scoped preservation. Current matrix baseline: **394/394 pass**.

## Implementation milestone — Markdown paste hardening, phase 5

Typora 1.14.18 probes in `evidence/phase5-table-selection-paste-probes.json`, reproducible with `experiments/run_phase5_table_selection_paste_probes.py`, use accessibility static-text geometry plus click/Shift-click range selection rather than the earlier unreliable keyboard endpoint guesses. The high-confidence range probes show that a selection starting in one table and ending in a second table clears the selected visible cell content in both tables while preserving both table objects, their separator rows, the endpoint suffix, and a blank-line table boundary; a separating paragraph in the selected range is removed. Outside → table paste inserts the pasted text at the outside selection start, preserves the table object, clears selected leading visible cells, and keeps the endpoint suffix. In all three range cases the Typora undo probe restored the original source in one undo operation.

Whole-table probing needs method-specific interpretation. Reverse Shift-click selection across the visible table contents leaves a table skeleton with the paste in the first cell rather than replacing the table object. Command+A inside a table is not whole-document evidence because Typora table focus can select only cell content, and the no-click keyboard probes in the JSON remain inconsistent. The clone therefore implements programmatic/keyboard whole-document selection as an intentional product invariant: when the editor selection is the whole document (`AllSelection`), paste replaces the entire canonical document even if it is table-only or table-leading. This intentionally differs from Typora's visible-range table-skeleton outcome, but is consistent with the clone's paragraph-document Select All semantics and avoids hidden-syntax-dependent partial replacement.

The clone implements the probed structure-preserving cross-table and outside → table behavior with compact canonical formatting for rows actually rewritten by the paste. Unrelated table rows are now preserved byte-for-byte, including cell padding; only rows intersecting the edited selection are reformatted. Current matrix baseline: **406/406 pass**.


## Implementation milestone — Markdown paste hardening, phase 6

Indented-code ownership is now scanner-authoritative: established indented code rows are reserved before display-math delimiter recognition in the main block scanner, and leaf rendering gives active math/fence ownership precedence. Math-shaped `$$` rows inside established indented code therefore produce `codeBlocks === 1` and `mathBlocks === 0`; pasting additional `$$` lines inside that code block remains literal and preserves indentation.

Phase 6 probes are in `evidence/phase6-raw-container-probes.json`, reproducible with `experiments/run_phase6_raw_container_probes.py`. The math caret probe reliably shows that an accessibility click after the typeset `abc` glyph run focuses inside Typora's math block (`abcQ`). The cross-boundary math-selection probe remains unreliable: selection through typeset MathJax serializes internal MathML/whitespace artifacts, and although undo restores the source, the output cannot establish Typora containment semantics. The clone's math-start containment is therefore explicitly a clone invariant, not evidence-backed Typora behavior.

The HTML accessibility probe now does focus inside the `<pre>` raw block and shows pasted `x\n$$\ny` remains literal inside the HTML container without escaping or math reinterpretation. Its exact caret landed near the end of the visible pre content rather than after `abc`, so it is evidence for raw-container literal ownership, not for precise intra-HTML caret placement. Current matrix baseline: **408/408 pass**.


## Implementation milestone — Markdown paste hardening, phase 7

Typora 1.14.18 probes in `evidence/phase7-table-boundary-paste-probes.json`, reproducible with `experiments/run_phase7_table_boundary_paste_probes.py`, cover table → outside suffix boundaries and cross-table endpoint variants. The probes establish that a non-empty mid-paragraph suffix after a table selection is preserved as a separate block rather than glued to the final table row; consuming the paragraph leaves blank-line separation; and a following block suffix likewise remains separate. Endpoint probes in a second table preserve endpoint cell suffixes: header mid-cell preserves the header suffix without clearing later rows, full-cell endpoints clear the endpoint cell, and data-row mid-cell endpoints preserve the mid-cell suffix.

The clone implements the probed safe boundary invariant: when table selection paste ends outside the table, a non-empty suffix beginning mid-line is preceded by a blank line, and single-newline suffixes are expanded to blank-line block separation. This prevents irregular table-row syntax and silent structural corruption. Compact canonical formatting remains an intentional deviation from Typora's padded skeleton output; unrelated rows remain byte-for-byte preserved. Current matrix baseline: **418/418 pass**.


## Test harness note — cold Vite/browser startup

Browser harnesses use `prototype/scripts/browser-harness-utils.mjs` for first navigation: `domcontentloaded` with an explicit 60s navigation budget, then a finite 60s wait for an app-owned ready selector. This avoids treating cold Vite dependency optimization as a networkidle failure without hiding product errors. Sequential harnesses reuse Vite's dependency cache; the first cold run may still be slower, but later runs should not reoptimize unchanged dependencies. The Electron desktop harness uses the same finite ready budget for initial hybrid editor availability. Electron debugging startup has a finite 30s budget and, on timeout, reports exit state plus profile-directory diagnostics because macOS/Electron can fail with an empty log; this is independent of dependency optimization, so a warm `node_modules/.vite/deps` cache is not treated as proof of app readiness.

## Implementation milestone — complex block fidelity, phase 9

Typora 1.14.18 probes in `evidence/phase9-indented-code-probes.json`, reproducible with `experiments/run_phase9_indented_code_probes.py`, show that `    code` and `    more` separated by one blank line render inside the same accessibility code-block container, while a following unindented paragraph uses a different container. Pasting `x\n$$\ny` after `more` keeps the pasted math-shaped lines literal inside the same indented code block. Typora serializes the edited internal blank line as four spaces (`    `); the clone intentionally preserves the original blank-line bytes instead of copying that whitespace normalization, because canonical source preservation is the stronger clone invariant.

The clone parser previously treated a suffix longer than exactly `\n` as a hard code-block boundary for both fenced and indented code. That is appropriate for separate fence blocks but not for indented chunks: `    code\n\n    $$` was therefore split into independent code-block roots even though canonical text round-tripped. The grouping logic now recognizes structurally indented `code-line` leaves and keeps consecutive blank-line-separated chunks in one `codeBlock`; unindented blocks still exit, and fence/math/HTML ownership remains unchanged. Math-shaped `$$` lines inside the continuation stay literal (`codeBlocks === 1`, `mathBlocks === 0`), canonical source round-trips byte-for-byte, and paste in the continuation is one undo unit. Current matrix baseline: **421/421 pass**.


## Implementation milestone — whitespace-only blank separator scanner fidelity, phase 11

CommonMark treats lines containing only spaces or tabs as blank lines even when they contain fewer or more than four columns. The reproducible parser probe `prototype/scripts/whitespace-blank-probe.mjs` writes `evidence/whitespace-blank-probe.json` and compares the clone with a `remark-parse` reference across 13 ownership cases. In the reference probes, `    code\n   \n    more`, `    code\n    \n    more`, and the tab-only variant form one indented `code` value, while `para\n   \nnext` forms two paragraphs rather than a whitespace text node. Because the clone invariant is canonical byte-for-byte preservation, it keeps the user's exact spaces/tabs instead of normalizing the blank separator as Typora's serialization may.

The scanner previously folded only truly empty blank lines into the preceding suffix. Whitespace-only lines therefore survived as independent line blocks, became paragraph-like leaves, and split `    code` / `    more` into separate structures. Outside raw containers, whitespace-only line bytes are now folded into the preceding block boundary suffix (`\n   \n`, `\n    \n`, or `\n\t\n`) without dropping or normalizing bytes. Blank-boundary detection recognizes that whitespace-containing suffix as a real blank line, so blank-line-separated indented chunks form one `codeBlock`; ordinary paragraphs remain two blocks; and math-shaped continuation lines stay literal inside indented code.

Raw-container ownership is intentionally different: whitespace-only lines inside fenced code, display math, YAML front matter, or supported raw HTML remain literal content lines rather than inter-block separators. Indented whitespace-only continuation lines inside an active list likewise remain list-owned editable continuation rows rather than being folded away. A whitespace-only blank line after a table or quote separates the surrounding structure without becoming a table row or false text block; after a list it may remain list-owned when its indentation makes it a valid continuation, while the following unindented block still exits the list. Four-or-more-space whitespace-only lines outside list ownership are treated as blank continuation bytes in this context, not as visible/editable indented text rows; internal blank bytes remain structurally implicit in the editor, matching the existing phase-9 blank-line limitation. Current editing-feel matrix baseline: **426/426 pass**.

## Implementation milestone — IME composition correctness, phase 10

Chromium's CDP `Input.insertText` handler is implemented as an IME commit (`ImeCommitText`), and a fixed-count plain-`contenteditable` control in `evidence/ime-composition-probe.json` commits an active `[` composition correctly five out of five times with `insertCompositionText` followed by `compositionend`. The editor probe instruments DOM composition/input events, ProseMirror transactions, canonical source, clean/non-clean documents, inline structure, Chinese text, and table cells.

The root cause was both harness and product behavior. First, the editing-feel harness measured canonical source by switching hybrid → source → hybrid while a composition was active; hiding or refocusing the editor can end or silently drop the browser-side composition, so the later `Input.insertText` could become ordinary non-composition input depending on focus timing. The diagnostic control in `evidence/ime-composition-probe.json` records that post-switch ordinary-`insertText` path, which previously produced the reviewer-style `[[]` artifact before the product fix. The harness now reads canonical source directly while `view.composing` is true and uses finite composition-state waits instead of fixed sleeps. Second, uninterrupted editor compositions could still lose or partially replace the browser composition after tokenized DOM updates: instrumentation captured a non-composing `beforeinput`/`insertText` with no `compositionend`, and trailing-space preedit such as `# ` could be partially committed as `## ` even though plain `contenteditable` remained stable.

The editor now snapshots canonical source and selection ownership at `compositionstart`, tracks the latest preedit, reconstructs the expected canonical replacement at `compositionend`, and treats a non-composing `insertText` with a still-pending composition snapshot as the composition commit instead of ordinary typing/autopair input. This preserves literal IME-committed brackets, converts block structure once after commit, keeps table ownership intact, and avoids silent duplication without infinite retry. The isolated probe covers `[`, `- `, `# `, `> `, `**a**`, Chinese `nihao` → `你好`, table-cell composition, repeated same-case and forward/reverse-order stress runs, caret follow-up typing, undo grouping, and plain-contenteditable controls: **40/40 pass**. Current editing-feel matrix baseline: **421/421 pass**.
