# Rust inline tokenizer architecture decision gate

> **已被取代（2026-12-05）**：本文档属于"macOS 原生 + Rust 共享核心"路线，该路线已被 [ADR 0001](adr/0001-desktop-stack-and-product-direction.md) 取代，仅作为历史记录保留。

## Decision

Choose **A: migrate toward a small explicit inline tokenizer/state-machine architecture** before implementing reference-style links in the Rust core.

Do not freeze the current ad hoc scanner and patch reference links directly. Reference links interact with delimiter resolution, inline-code precedence, nested labels, images, reference definitions, case/whitespace normalization, and hidden ownership. Adding them to the current independent scanner passes would multiply ordering and backtracking special cases. The web prototype already had to move to a CommonMark-style delimiter-run pipeline for the same class of correctness problems; repeating a patch-first approach in Rust would create a second, less maintainable inline architecture.

This decision does not authorize a full CommonMark parser rewrite. The migration must remain incremental and parity-gated.

## Current Rust inline audit

| Construct | Current implementation | Ownership behavior | Main fragility |
| --- | --- | --- | --- |
| strong `**` | independent greedy `strong_spans` scan | open/content/close roles hide when idle and expand at caret | no delimiter-run/flanking model; nesting and partial delimiter consumption are heuristic |
| emphasis `_` | independent `emphasis_spans` scan with narrow ASCII intraword checks | same hidden ownership pattern | ordering against strong is positional rather than resolver-based; nested emphasis/strong is not represented generally |
| inline code | independent matching-backtick scan | same hidden ownership pattern; contents literal | precedence is patched by filtering overlaps after the fact |
| direct links | independent bracket/paren scan | label visible; suffix hidden idle; label can contain subset inline constructs | bracket matching, nested labels, destination forms, images, references, and overlap precedence are special cases |
| math | block-level scanner only | delimiters visible as block markers | no inline math tokenizer exists; it must not be conflated with inline delimiter resolution |
| nested combinations | overlap filters plus non-overlapping sorted spans | source-covering projection generally maintained for current subset | no explicit token stream, delimiter stack, or backtracking; outer/inner construct semantics are fragile |

## Why reference links conflict with the current shape

Reference-style links are not just another direct-link destination form:

- `[label][ref]`, `[label][]`, and `[label]` share bracket prefixes but require different resolution outcomes.
- Resolution depends on document-level reference definitions, not only the local inline byte range.
- Missing definitions must leave all bytes literal without false hidden ownership.
- Inline code must suppress link/reference resolution inside code spans.
- Labels may contain emphasis/code and require nested delimiter resolution.
- Images share much of the bracket syntax but have different oracle behavior in the existing product evidence.
- Hidden ownership would span syntax whose destination metadata lives outside the visible label and perhaps on a later definition line. The current ownership mapper assumes locally adjacent delimiter/suffix ownership.

## Executable gate artifacts added in this phase

- `experiments/probe_inline_reference.mjs` generates the reference inline oracle for nested delimiters, code precedence, direct links/images, full/collapsed/shortcut references, missing references, and nested labels.
- `spec/inline-reference-oracle.txt` stores the oracle output.
- `experiments/check_inline_reference_oracle.sh` verifies the committed oracle is reproducible.
- `core/src/lib.rs` now contains `tokenize_inline_lexemes`, an explicit source-covering lexer skeleton. It emits atomic code spans, unresolved delimiter runs with initial open/close eligibility, bracket/paren/image/backslash tokens, and text tokens.
- `core/tests/spec_corpus.rs::inline_tokenizer_skeleton_is_source_covering_and_code_atomic` proves source coverage, token contiguity, atomic inline-code precedence, and delimiter-run metadata.

The lexer is intentionally not wired into projection yet. It is the migration harness, not a shadow product behavior change.

## Migration boundary

Allowed next steps:

1. implement a delimiter-run resolver over the explicit lexeme stream for existing `*`/`_` behavior;
2. prove parity against existing Rust strong/emphasis/code/link spec tests before replacing projection input;
3. integrate direct links/images only after delimiter resolver parity;
4. then add reference-definition scanning and reference-link resolution using the oracle matrix;
5. design hidden ownership for reference suffixes/definitions before exposing them as hidden syntax.

Forbidden until parity exists:

- bolting reference links onto `link_spans` as another ad hoc scan;
- a full CommonMark parser rewrite in one phase;
- changing user-visible projection behavior without byte-exact inverse/edit matrix coverage;
- expanding inline math, footnotes, HTML, entities, or autolinks as side effects.

## Reference-link entry gate

Reference-style links may enter implementation only when all are true:

- the explicit lexer+resolver passes existing inline projection parity tests without overlap-filter special cases;
- nested delimiter oracle cases match or intentional deviations are documented;
- reference definitions have a block/document-level ownership design that does not create a second editable truth;
- missing-definition literals and inline-code suppression are machine-tested;
- canonical hidden ownership and UTF-8/UTF-16 mapping remain byte-exact under edit/undo.

## Remaining risks

- the initial flanking implementation in the lexer skeleton is ASCII-oriented and must be upgraded to Unicode-aware CommonMark flanking before resolver parity;
- link nesting/image/reference precedence has many oracle edge cases beyond the minimal matrix;
- hidden ownership for reference definitions may require a document metadata model rather than purely local span ownership;
- the web prototype has more mature inline behavior, but its architecture is not directly reusable in Rust without careful parity tests.

## Phase 59 resolver migration status

The explicit lexer now has a shadow delimiter resolver:

- inline-code lexemes remain atomic and therefore outrank all delimiter/link bytes inside code spans;
- `*`/`_` delimiter runs carry open/close eligibility and original run lengths;
- closers scan left-to-right and pair with the nearest active compatible opener;
- a pair consumes two delimiter bytes for strong when possible, otherwise one byte for emphasis;
- partial runs are represented by exact open/close byte ranges, and overlapping pairs can represent nesting;
- pair validity includes the CommonMark rule-of-three shape used by the web prototype.

The resolver output is `ResolvedInlinePair`, deliberately separate from the legacy flat non-overlapping `InlineSpan`. This separation matters: nested emphasis/strong cannot faithfully map to the current single-role-per-byte projection model without a projection ownership redesign.

### Shadow parity evidence

`core/src/bin/inline_shadow_report.rs` compares legacy independent scanner tuples with explicit resolver pairs across every nonblank line of every Markdown fixture in `spec/`, plus an adversarial inline matrix. The reproducible report is `evidence/inline-shadow-resolver-report.md`; `experiments/check_inline_shadow_resolver.sh` regenerates and diffs it.

Current result: **102 exact, 4 differs**. All existing spec fixture lines are exact. The four differences are limited to adversarial cases where the resolver is intentionally more structural:

1. `**strong *em* strong**`: resolver represents nested emphasis inside strong; legacy only reports outer strong.
2. `*em **strong** em*`: resolver represents outer emphasis plus inner strong; legacy only reports strong.
3. `**unclosed and **both**`: resolver pairs the later valid strong span; legacy greedily pairs the first opener.
4. `***both***`: resolver represents overlapping emphasis+strong from partial delimiter consumption; legacy reports one flat strong span.

These differences are evidence for the new architecture, but they are not authorized product behavior changes. Projection remains on the legacy scanner in this phase.

### Why projection did not switch

A narrow switch is not yet safe even though existing fixtures are exact:

- the four adversarial differences would change visible hidden syntax ownership and caret expansion;
- overlapping nested pairs cannot be represented by the current one-role-per-byte projection spans;
- link labels currently use a separate recursive segmentation path, so raw tokenizer parity does not yet prove effective projection parity in link contexts;
- Unicode punctuation/flanking is still approximate in Rust because the lexer currently uses byte/ASCII-oriented classification.

### Resolver contract going forward

Before projection migration, the next phase must:

1. define how overlapping inline constructs map to projection roles and hidden ownership;
2. compare effective projection output, not only raw legacy `inline_spans` tuples;
3. upgrade delimiter flanking to Unicode whitespace/punctuation semantics or document a temporary narrower subset;
4. keep atomic inline-code precedence byte-exact;
5. re-run edit/undo/caret hidden ownership matrices before any switch.

Reference-style links remain forbidden until direct-link projection parity and nested inline ownership are solved.

## Phase 60 nested projection ownership contract

The ownership gate chooses **model extension**, not conservative decomposition, as the target architecture. Nested inline content cannot be represented faithfully by the current production model's one `ProjectionRole` per canonical byte. The shadow model therefore keeps source-covering segments while allowing content segments to carry multiple memberships. Delimiter bytes do not need multi-role storage because the resolver consumes exact non-overlapping delimiter byte ranges.

### Ownership semantics

1. Every delimiter byte belongs to exactly one resolved pair. Partial delimiter consumption is represented by exact byte ranges, including split runs such as `***both***`.
2. Content bytes may belong to multiple nested pairs. Membership order is outer-to-inner; innermost membership is the most specific visual classification input for a future renderer.
3. Inline code remains opaque/atomic: delimiter and bracket bytes inside code do not create nested constructs.
4. Idle projection hides all resolved delimiter bytes. Visual reflow is compressed exactly once per source byte range.
5. When the caret enters a nested construct, that construct and all ancestors expand. Descendants do not expand merely because an ancestor is active. This minimizes visual reflow while preserving local editing context. The shadow gate currently preserves the legacy inclusive close-boundary caret test to avoid an unrelated behavior change.
6. A visual selection covering a construct's complete visible content owns that construct's delimiters atomically. If nested descendants are also fully covered, they are owned in the same atomic deletion.
7. A partial selection wholly inside a construct remains clamped to content and owns no delimiters.
8. A selection crossing into or out of a construct without covering its complete visible content is rejected as hidden-syntax ownership crossing.
9. Canonical bytes remain source-covering exactly once in the shadow segment stream; hidden ownership metadata is annotation, not duplicated editable truth.

### Executable evidence

`project_inline_shadow` implements the shadow ownership/projection model for one inline fragment. `shadow_inline_selection_ownership` maps visual selections to canonical ownership under the contract above. `shadow_effective_projection_differences` compares final legacy projection output with shadow output at the visual-text and hidden-canonical-range layer.

`core/src/bin/inline_effective_projection_report.rs` writes `evidence/inline-effective-projection-report.md`, including legacy-vs-shadow canonical ownership results for the same visual full-content selections; `experiments/check_inline_effective_projection.sh` verifies reproducibility. Machine tests cover:

- source-covering canonical/visual contiguity;
- unique delimiter-byte ownership;
- caret inside nested emphasis expanding strong ancestors;
- caret in outer content not expanding nested descendants;
- full outer selection owning outer and covered inner delimiters;
- full inner selection owning only inner delimiters;
- partial inner selection clamping to content;
- crossing hidden ownership rejection;
- exact simple-projection parity and explicit adversarial differences.

### Effective projection matrix result

Simple strong/emphasis/code fragments are exact at the final projection layer. The four phase59 adversarial cases remain intentional differences in idle projection because the nested resolver hides more correct delimiter structure. Some caret-expanded cases are exact because legacy already showed the relevant bytes. The `***both***` matrix now demonstrates the key ownership consequence: the complete visible rendered content is simultaneously the full visible content of emphasis and strong, so deleting it owns both nested delimiter sets atomically.

Projection still did **not** switch. The production FFI/projection role model cannot yet expose multi-membership content, and the shadow matrix is a contract gate rather than authorization for behavior change.

### Remaining prerequisites before resolver projection switch

1. design FFI-safe multi-membership or priority-role projection representation;
2. decide visual style precedence for overlapping strong+emphasis content;
3. verify caret-boundary semantics against Typora evidence before changing the inclusive close-boundary rule;
4. connect the shadow model to document/block segmentation and link labels;
5. rerun byte-exact edit inverse, undo, clipboard, keyboard, accessibility, and custom-surface matrices after any switch;
6. only after direct-link effective parity consider reference definitions/reference links.

## Phase 61 ABI representation decision

Choose **priority role + inline-construct ownership sidecar** as the production-capable ABI representation.

### Alternatives considered

| Option | Verdict | Reason |
| --- | --- | --- |
| bitmask in existing `role` field | rejected | current Swift and tests compare exact role codes; high bits would be a silent breaking semantic change |
| replace spans with parallel overlapping span list | rejected | breaks source-covering projection assumptions and makes every platform consumer diff overlapping ranges |
| priority role + construct sidecar | accepted | preserves `CoreSyntaxSpan` layout and exact legacy role codes while adding explicit ownership/membership metadata |
| parallel separate visual style API | deferred | useful later, but not needed to prove nested ownership ABI |

### ABI contract

- Existing `CoreSyntaxSpan` layout, stable role codes, visibility codes, offsets, and error codes are unchanged.
- `role` remains one priority visual role per source-covering span. For nested content the innermost/most specific construct wins; outer membership is not encoded in the role.
- ABI version is additive version 2 via `typora_core_abi_version()`.
- Version 2 adds `CoreInlineConstruct` plus count/write APIs. Older Swift/platform code can ignore the sidecar without crashing or changing behavior.
- Inline construct family codes: 0 strong, 1 emphasis, 2 inline-code.
- A construct record carries exact canonical open/content/close byte ranges, caret-specific open/content/close visual ranges, and expanded state.
- Overlapping construct content ranges represent nested memberships. Delimiter ranges remain unique and non-overlapping.
- Hidden canonical ownership is derived from construct metadata, not from overloading visual classification roles.

### Implementation/evidence status

Rust now has `InlineConstructMetadata` on `Projection` and `project_inline_shadow_as_projection`, which converts the nested shadow fragment model into priority-role spans plus construct sidecar. The conversion is representation evidence only; document projection still uses the legacy scanner and emits zero sidecar records.

The representation matrix is included in `evidence/inline-effective-projection-report.md`:

- `**strong *em* strong**` keeps strong/emphasis priority content roles split at nested boundaries while sidecar records overlap;
- `***both***` chooses strong as the innermost priority content role while the emphasis construct exists only in sidecar metadata;
- delimiter ranges remain exact and unique.

Swift `CoreDocument` can call the additive count/write sidecar API. Since migration is not active, the current product path returns zero records; the self-test proves this is safe and non-crashing. Existing exact role comparisons therefore remain valid.

### Remaining switch prerequisites

1. implement Unicode-correct delimiter flanking;
2. connect resolver/shadow conversion to document block segmentation and link-label recursive segmentation;
3. define whether Swift uses only priority roles or reads sidecar for nested style composition;
4. prove effective projection parity/intentional differences at document level;
5. verify accessibility, keyboard, clipboard, undo inverse, and hidden ownership matrices after activation;
6. only then consider direct-link migration; reference links remain out of scope.

## Phase 62 Unicode delimiter flanking

The explicit lexer now classifies delimiter-run context by complete UTF-8 scalars, not bytes:

- whitespace uses Rust's Unicode `char::is_whitespace` (`White_Space`);
- punctuation uses the `regex` crate's Unicode `\p{P}` plus `\p{S}` general-category match;
- before/after context is read with `chars().next_back()` / `chars().next()` at ASCII delimiter boundaries, so multi-byte scalars are never split;
- `_` keeps the intraword open/close restrictions; `*` does not;
- resolver rule-of-three behavior is unchanged.

This is narrow CommonMark-compatible flanking for the implemented `*`/`_` subset, not a claim of a complete CommonMark inline parser. The resolver still lacks the full `openers_bottom` optimization and unrelated inline grammar remains out of scope.

### Unicode oracle matrix

`spec/inline-reference-oracle.txt` now includes reference outputs for:

- CJK-adjacent strong `中文**粗体**中文` → strong;
- CJK intraword underscore `中文_强调_中文` → literal;
- CJK star `中文*强调*中文` → emphasis;
- fullwidth quotes around strong/emphasis → both active;
- emoji-adjacent strong active in micromark; emoji-adjacent intraword underscore literal in micromark (but spec-correct complete-scalar P+S classification makes it emphasis; see phase 64 correction);
- combining-mark-adjacent strong active, underscore literal;
- NBSP/em-space after an opening strong run → literal;
- ZWSP after an opening strong run → strong because ZWSP is neither Unicode whitespace nor punctuation;
- CJK triple run `中文***粗体***中文` → nested emphasis containing strong.

The machine test `unicode_delimiter_flanking_matches_reference_oracle_matrix` asserts the shadow resolver outcome for each case. ASCII fixture parity remains exact.

### Legacy diff interpretation

`evidence/inline-shadow-resolver-report.md` now reports **110 exact / 10 differs**. The new Unicode differences are intentional legacy bug fixes or missing-structure evidence, not regressions:

- legacy incorrectly treats CJK/emoji intraword `_` as emphasis or fails equivalent star emphasis because byte/ASCII boundary logic does not understand Unicode scalars;
- legacy incorrectly hides strong delimiters before NBSP/em-space because it has no whitespace flanking;
- legacy flattens CJK triple-run nesting into one strong span;
- some rows remain exact because legacy happened to match the correct result for strong, even though it lacked the correct reason.

Production projection is still unchanged. When visual text differs, legacy ownership results in the effective report are coordinate comparisons only, not semantic equivalence.

## Phase 63 document-aware shadow integration

The explicit resolver now has a document-aware shadow path. It uses the real block scanner's line/marker segmentation and global canonical offsets, then replaces only strong/emphasis/code segmentation with the explicit lexer/resolver. It is still comparator-only; production projection remains legacy.

### Segmentation contract

- canonical offsets are global document UTF-8 byte offsets; fragment-local offsets are translated before raw projection spans are emitted;
- inline code is atomic inside each scanner-provided inline range and suppresses delimiter/link participation inside its bytes;
- inline code and emphasis do not cross line/block boundaries in this shadow slice because the current Rust document scanner still provides line-local inline ranges;
- blank-line hard boundaries remain block boundaries; softbreak-crossing inline constructs are therefore still an activation blocker rather than a silently supported feature;
- fenced/indented/math/YAML/table raw scanner behavior is unchanged.

### Direct-link label integration

Direct-link bracket and destination scanning intentionally remains the existing narrow scanner. The explicit resolver is applied independently to text outside links and recursively to label content inside links. Inline-code precedence uses explicit atomic code pairs when filtering link candidates. This is not a reference-link or image expansion.

The document comparator matrix covers direct links, nested labels, labels containing strong/emphasis/code, unmatched code in labels, links inside inline code, strong delimiters spanning link boundaries, and nested bracket cases. All those matrix rows are exact against legacy final projection.

### Executable comparator

`core/src/bin/inline_document_shadow_report.rs` writes `evidence/inline-document-shadow-report.md`; `experiments/check_inline_document_shadow.sh` verifies reproducibility. It compares final legacy document projection with explicit-shadow document projection at visual text and hidden canonical-range granularity across all Markdown spec fixtures plus link-label and adversarial/Unicode matrices.

Current result: **40 exact / 9 differs**. All spec fixture documents and all direct-link/simple matrix rows are exact. The 9 differences are the already-classified nested/Unicode intentional missing-structure or legacy-bug-fix cases; no new document-segmentation or link-label regression appeared.

Before phase 64, the document shadow projection did not emit inline-construct sidecar records; document-level sidecar metadata was therefore an activation prerequisite.


## Phase 64 Unicode P+S correction and document sidecar shadow

### Unicode punctuation correction

The phase 62 implementation initially used only Unicode general category `P`. That was incomplete for CommonMark delimiter flanking. CommonMark 0.31.2 defines a Unicode punctuation character as a character in the Unicode `P` (punctuation) or `S` (symbol) general categories. The implementation therefore now uses complete-scalar `P+S` classification.

Discriminating oracle cases added to `spec/inline-reference-oracle.txt`:

- `©**!**©` → strong in micromark;
- `$**!**$` → strong in micromark;
- `😀**!**😀` → literal in micromark;
- `x**!**x` → literal control case.

The first two rows confirm that BMP symbol context affects opener eligibility. The emoji row exposes a micromark implementation limitation rather than a spec rule: micromark's `unicodePunctuation` regex is `\p{P}|\p{S}`, but `regexCheck` tests `String.fromCharCode(code)`, so astral symbols represented by UTF-16 surrogate code units are not classified as `S`. Rust classifies complete Unicode scalar values and therefore treats emoji as `S` per the CommonMark definition. Consequently Rust intentionally diverges from micromark for astral-symbol rows such as `😀**!**😀` and `😀_em_😀`, while matching the spec-level definition.

Performance assessment: punctuation classification uses one statically compiled regex and is evaluated only for the boundary scalar on each side of a delimiter run, not every text byte. Because the explicit path is still shadow-only, this is not a production hot-path regression. No unrelated Unicode table optimization was made.

### Expanded-visible delimiter ownership decision

Product-semantics decision for the shadow contract: selecting a construct's full visible content atomically owns its delimiters even when caret expansion has made those delimiters visible. Visibility does not change ownership. This preserves stable delete/copy semantics across caret movement and prevents the same logical content selection from changing meaning merely because syntax is temporarily expanded. A direct selection of only expanded delimiter bytes still maps to exactly those canonical delimiter bytes and does not implicitly expand ownership. The phase 64/65 ownership matrices encode both cases; this contract must be reviewed again before production activation.

### Document-level sidecar representation

`project_document_explicit_shadow` now emits `InlineConstructMetadata` in the same shape as the production-capable ABI:

- canonical offsets are global document UTF-8 byte offsets;
- visual offsets are global visual-text coordinates for the projection's current caret state;
- nested construct content ranges may overlap in the sidecar;
- priority-role spans remain source-covering and non-overlapping;
- delimiter canonical ranges remain unique;
- caret expansion changes visual offsets but not canonical construct ranges;
- legacy production projection still emits zero sidecar records.

The document shadow now includes a document-level ownership mapper. Tests cover:

- nested strong/emphasis full visible-content ownership in idle state;
- inner-only and outer+inner expansion;
- partial content selection without hidden delimiter ownership;
- crossing hidden ownership rejection;
- expanded-state visible delimiter selection as exact canonical delimiter bytes;
- caret movement changing expansion state and visual coordinates without changing canonical ownership;
- inverse byte restoration after deleting owned nested ranges;
- nested strong/emphasis/code constructs inside direct-link labels;
- inverse byte restoration after deleting an owned construct inside a link label.

### Harness evidence boundary

`core/src/bin/inline_document_sidecar_report.rs` serializes explicit document-shadow metadata through the same conversion used for `CoreInlineConstruct` and writes `evidence/inline-document-sidecar-report.md`; `experiments/check_inline_document_sidecar.sh` verifies reproducibility. This is harness evidence that nonzero document shadow records are representation-complete.

It is not production FFI evidence. Existing production FFI count/write APIs still use the legacy document projection and therefore return zero records. No claim is made that nonzero sidecar records pass through the production FFI path.

### Remaining activation blockers

1. softbreak-crossing inline constructs are still unsupported because scanner segmentation remains line-local;
2. direct-link parsing is still split into pre-link/label/post-link fragments, so constructs crossing link boundaries such as `**[label](dest)**` cannot be represented correctly; bracket/link parsing and delimiter resolution must eventually share one token stream or the divergence must be explicit;
3. resolver parity evidence is still primarily legacy/shadow comparator evidence, not a full CommonMark emphasis-algorithm oracle;
4. sidecar nonzero records are harness-only until activation is separately gated;
5. Swift does not consume nonzero sidecar metadata yet;
6. reference links/images remain out of scope.

## Phase 65 unified direct-link/delimiter token-stream shadow

The explicit document shadow no longer resolves pre-link, label, and post-link text as independent inline fragments. One inline range is lexed once into source-order tokens covering text, delimiter runs, atomic inline code, brackets, parentheses, bang, and backslash bytes. The same lexeme stream now feeds both direct-link structural resolution and strong/emphasis/code delimiter resolution.

### Precedence contract

- inline code remains atomic and opaque: bracket/paren/delimiter bytes inside a code span are not structural tokens;
- direct-link bracket/destination matching is token-driven, but intentionally remains the existing narrow direct-link subset;
- emphasis may contain a complete direct link, and a direct-link label may contain complete emphasis/code constructs;
- partially overlapping emphasis/link structures are rejected as non-tree crossings. For example `**before [label**](dest)` and `[**label](dest) after**` remain literal in the reference oracle and emit no shadow emphasis sidecar;
- unmatched brackets/parens do not create link structure, so ordinary delimiter resolution still applies to the literal bytes;
- reference links/images remain out of scope.

This is still a narrow resolver, not a full CommonMark inline parser. In particular, cross-link invalid pairs are filtered after deterministic delimiter resolution rather than through CommonMark's complete delimiter-stack interaction, so pathological delimiter-run reuse across multiple invalid links remains activation-blocking evidence to review later.

### Cross-link oracle matrix

`spec/inline-reference-oracle.txt` now includes micromark reference shapes for:

- `**[label](dest)**` → strong containing link;
- `*[label **bold**](dest)*` → emphasis containing link, with strong inside the label;
- `[label **bold**](dest)` → link containing strong;
- `**before [label](dest) after**` → strong containing text/link/text;
- `**before [label**](dest)` → no emphasis because the construct would partially cross the link boundary;
- `[**label](dest) after**` → no emphasis for the same non-tree crossing reason;
- unmatched bracket/paren rows → strong may still apply to the literal text bytes;
- `[label](**x**)` → link destination bytes are opaque and produce no emphasis sidecar;
- inline-code precedence row → code opaque, second valid strong(link) still active;
- `中文**[标签](dest)**中文` → literal because the closing run is not right-flanking before CJK.

`core/src/bin/inline_unified_link_report.rs` writes the executable unified matrix to `evidence/inline-unified-link-report.md`; `experiments/check_inline_unified_link.sh` verifies reproducibility. Machine tests assert visual projection, sidecar families, canonical ranges, ownership expansion, and inverse byte restoration for cross-link constructs.

### Document comparator impact

The document-aware explicit shadow uses the unified projection for each scanner-provided line-local inline range. Sidecar records continue to carry global canonical byte offsets and caret-state-specific global visual offsets. Priority-role spans remain source-covering and non-overlapping.

`evidence/inline-document-shadow-report.md` now reports **46 exact / 13 differs**. The new cross-link differences are intentional missing-structure/bug-fix differences where legacy fragment splitting left outer delimiters visible even though the reference parse has emphasis containing the complete link. Rows whose emphasis partially crosses a link boundary remain exact against legacy output but are now backed by an explicit no-sidecar oracle assertion rather than accidental fragment splitting.

### Remaining activation blockers after phase 65

1. softbreak-crossing inline constructs remain unsupported because scanner segmentation is line-local;
2. delimiter/link filtering is narrow and not the full CommonMark delimiter-stack algorithm;
3. escapes/entities are still not semantically resolved even though backslash bytes are present in the token stream;
4. nonzero sidecar records remain harness-only; production FFI activation is not connected;
5. Swift does not consume nonzero sidecar metadata yet;
6. reference links/images remain out of scope.

## Phase 66 softbreak-aware inline segmentation shadow

The explicit document shadow now has a narrow paragraph continuation contract. The scanner additively annotates root-level `Paragraph` lines that continue an immediately preceding root paragraph. This metadata does not change legacy scanning or production projection.

### Paragraph inline-range contract

- A contiguous root paragraph continuation group is presented to the unified inline resolver as one canonical byte range.
- Interior softbreak bytes (`\n` or `\r\n`) are part of the inline input so delimiter flanking, inline-code matching, and link-label parsing can cross them.
- The final line ending of the group is not included in inline input; it continues to be emitted by document projection as a `LineEnding` span.
- Interior line-ending bytes are split back out as visible `LineEnding` roles after unified projection, so hidden delimiter ownership cannot swallow them.
- Hardbreak trailing spaces remain ordinary visible inline content; only the newline bytes receive `LineEnding` ownership in this narrow projection model.
- Blank lines and structural block starts terminate groups.
- Container-marked continuation lines (quotes/lists) are not grouped in this slice because their marker bytes make the inline input non-contiguous; they remain line-local and therefore cross-line constructs inside containers stay literal. This is an explicit remaining activation blocker.
- Grouped shadow spans currently use the group-start line's internal block index; this is shadow-only metadata and not production behavior.

### Matrix/evidence

`spec/inline-reference-oracle.txt` now includes micromark reference evidence for softbreak strong, link labels, inline code, Unicode CJK strong, hardbreak strong, and blank-line termination. `core/src/bin/inline_softbreak_report.rs` writes `evidence/inline-softbreak-report.md`; `experiments/check_inline_softbreak.sh` verifies reproducibility.

Covered rows:

- `**a\nb**` → strong across softbreak;
- `[a\nb](dest)` → link label across softbreak;
- `` `a\nb` `` → inline code across softbreak;
- `中文**粗\n体**中文` → Unicode CJK strong across softbreak;
- `**a  \nb**` → strong across hardbreak whitespace/newline;
- `**a\r\nb**` → CRLF newline split as one `LineEnding` range;
- `**a\nb\nc**` → one construct spanning multiple consecutive softbreaks;
- `**a\n\nb**` → blank-line boundary, no cross-paragraph construct;
- `> **a\n> b**` → container continuation remains line-local in this narrow slice.

Document comparator now reports **48 exact / 19 differs**. The additional differences are reference-correct multiline missing-structure fixes: legacy line-local segmentation left delimiters/link/code syntax visible, while explicit shadow now hides the valid construct syntax and emits sidecar records. Blank-boundary and container rows remain exact because they intentionally do not cross.

Ownership/inverse tests cover full visible content selection across a softbreak, canonical hidden delimiter expansion, global visual coordinates, CRLF line-ending roles, and byte-exact inverse restoration.

### Remaining activation blockers after phase 66

1. container paragraph continuation with non-contiguous marker bytes is not grouped;
2. hardbreak semantics are ownership-level only; no distinct hardbreak rendering role exists yet;
3. delimiter/link filtering is still narrow and not the full CommonMark delimiter-stack algorithm;
4. escapes/entities remain unresolved;
5. nonzero sidecar remains harness-only; production FFI activation is not connected;
6. Swift does not consume nonzero sidecar metadata yet;
7. reference links/images remain out of scope.

## Phase 67 container-aware paragraph inline ranges shadow slice

Container continuation lines are now grouped in document-aware explicit shadow mode when adjacent lines carry the same non-empty container chain. The shadow parser builds a logical inline string from contiguous logical pieces: quote/list continuation marker bytes are excluded from resolver input, while interior softbreak bytes are included. Every logical offset is mapped piecewise back to global canonical UTF-8 document offsets for projection spans and sidecar metadata.

Reference-oracle rows confirm that micromark parses strong emphasis across quote continuation (`> **a\n> b**`), nested quote continuation (`> > **a\n> > b**`), list continuation (`- **a\n  b**`), and lazy quote continuation (`> **a\nb**`). A blank quoted line terminates the paragraph even when it still carries a quote marker; the scanner post-pass therefore rejects continuation grouping when either the current or previous marker-stripped content is blank. CRLF continuation is covered by the same matrix.

Projection remains source-covering and production remains unchanged. Marker ranges are emitted independently as visible `BlockMarker` spans and never become hidden inline syntax. Logical newline bytes are split back to visible `LineEnding` roles in global projection output.

Container-crossing constructs expose a representation boundary rather than a completed editing model. The production-shaped sidecar stores canonical envelopes, so a content envelope such as `4..9` can contain an intervening continuation marker. It must not be interpreted as a contiguous editable content range. The compatibility ownership API therefore fail-closes with `CrossesHiddenOwnership` whenever the envelope intersects visible container markers. A shadow-only segmented ownership harness subtracts visible container-marker ranges and returns disjoint canonical edit ranges; the narrow quote matrix yields `[(2, 6), (8, 11)]` for `> **a\n> b**`. Interior softbreak bytes currently remain part of full logical inline-content selection and are deleted with that selection; this is explicit shadow semantics, not an activated product contract. Sequential reverse-order deletion plus inverse transactions restores bytes exactly in machine tests.

Decision gate: before production activation, the inline-construct ownership ABI needs a first-class segmented/multi-range ownership representation and an explicit product decision about whether full container-crossing content deletion preserves or removes interior softbreak bytes. The current single contiguous canonical range API is insufficient for container-crossing constructs. No production projection or FFI behavior was activated.

## Phase 68 segmented inline ownership ABI/model design

Phase 68 promotes the phase67 container hole problem into an explicit shadow/production-candidate ownership model. `InlineConstructMetadata` envelope fields remain useful for resolver identity, caret hit-testing, nesting order, and visual expansion, but they are not sufficient editing ownership when container continuation markers create holes inside a canonical envelope. The shadow model now exposes `SegmentedInlineOwnership` per construct: construct index, family, disjoint canonical ownership ranges, logical content ranges after marker subtraction, container-marker hole ranges, and line-ending ranges. `SegmentedSelectionOwnership` combines those construct memberships with the disjoint canonical ranges owned by a visual selection.

Product-semantics decision for the narrow shadow slice: an exact selection of a construct's full visible logical content atomically owns its hidden delimiters and the interior softbreak bytes, because those newline bytes are part of the logical inline content and are visibly inside the selection. Container continuation markers are different: they are visible structural bytes outside logical inline content, so they are preserved as ownership holes even when visually interleaved with the selected content. Thus deleting the full logical content of `> **a\n> b**` yields the byte-preserving residual `> > ` rather than swallowing `> ` markers. This is an intentional structural-preservation rule, not a claim that all literal multi-line deletions in a future product must preserve structure.

The model distinguishes exact construct-content selection from partial or crossing selection by range semantics. A selection fully inside logical content remains ordinary text ownership. A selection that crosses a construct content boundary remains fail-closed. A literal visible selection that exactly coincides with the construct envelope is currently interpreted as construct-content ownership; distinguishing user intent beyond that exact-range rule requires future gesture/mode provenance and remains a decision gate rather than an implemented behavior.

ABI impact assessment: the existing fixed-layout `CoreInlineConstruct` sidecar can remain unchanged as an envelope/caret metadata record. Segmented ownership is variable-length and cannot be represented safely inside that fixed record. It can be added without breaking ABI v2 as a parallel additive ABI v3 surface: count/write APIs for flattened canonical ownership ranges per construct, plus construct-index/membership records and hole/line-ending classification. Older Swift clients can ignore the new APIs; existing production behavior and production zero-record sidecar behavior remain unchanged. If variable-length embedded arrays were placed in `CoreInlineConstruct` itself, that would be a breaking layout change and is rejected.

Machine evidence covers quote, nested quote, list continuation, lazy quote, CRLF, partial inside-content ownership, and crossing fail-closed behavior. Reverse-order disjoint deletions followed by inverse transactions restore canonical bytes exactly. The implementation is still shadow-only and is not exposed through production FFI.

## Phase 69 additive ABI v3 segmented ownership serialization harness

ABI v3 is implemented as an additive shadow/migration harness without changing production projection or the ABI v2 `CoreInlineConstruct` layout. `typora_core_abi_version()` now returns 3. Clients negotiate with `>= 3`; older clients may ignore the new symbols and continue using ABI v2. The production inline-construct count remains zero, and the existing FFI contract test asserts that behavior.

The v3 record is fixed-size flattened `CoreSegmentedRange { construct_index, kind, canonical_start, canonical_end }`. No variable-length arrays are embedded in `CoreInlineConstruct`. Kind values classify ownership, logical content, container-marker holes, and line endings. Count/write pairs use the same capacity contract as projection/sidecar APIs: insufficient capacity returns `-4` and does not partially write; exact capacity returns the record count. `construct_index` is the resolver/sidecar order within the explicit-shadow representation and preserves construct membership independently of overlapping canonical bytes.

Width/endianness/alignment boundary: these are host-endian, native word-width (`size_t`), naturally aligned in-process C ABI records for the platform adapter. They are not a cross-endian, cross-architecture, persisted, or IPC-stable binary serialization. Any future persisted/IPC format needs explicit fixed-width integers and versioning rather than reusing this memory layout.

Rust roundtrip evidence covers quote, nested quote, list continuation, lazy quote, and CRLF container matrix. Ownership ranges never overlap marker holes; undersized writes return `-4`; exact writes roundtrip the expected ranges. Swift decoding evidence is explicit in the macOS self-test: it decodes `> **a\n> b**` ownership ranges `2..6,8..11` and marker hole `6..8`, while production sidecar remains empty. The rest of the Swift surface ignores the new API without behavioral change.

## Phase 70 unified shadow FFI package and selection-union contract

The migration harness now exposes a unified explicit-shadow snapshot for one caret state: priority-role projection spans, nonzero `CoreInlineConstruct` envelope records, and ABI v3 flattened segmented ranges. These are parallel fixed-size arrays rather than a variable-length struct embedded in existing ABI records. `construct_index` in segmented records indexes the envelope array in resolver order. Canonical offsets are global UTF-8 document bytes; visual offsets in envelopes/spans are caret-state-specific global visual-text coordinates. The nonzero shadow APIs are migration harness surfaces only; production projection and production sidecar count remain unchanged/zero.

Selection-union API contract for the shadow editing model:

- Per-construct segmented records describe ownership capability and classification independent of a particular selection.
- A visual-selection query maps the selection to a union of disjoint canonical ranges plus construct membership indices. Marker holes are subtracted; overlapping construct memberships are preserved separately rather than encoded in bytes.
- Exact full visible logical-content selection owns hidden delimiters and interior softbreak bytes while preserving container markers as holes.
- A selection fully inside logical content is ordinary text ownership and may have no construct membership expansion.
- A selection crossing a construct boundary or otherwise crossing hidden ownership remains fail-closed; invalid visual ranges are invalid-input errors. These cases must not partially edit.
- Disjoint deletion ranges are applied in descending canonical order so lower ranges remain valid. The inverse metadata is an ordered list of per-edit inverse transactions; undo applies those inverses in reverse edit order. `apply_segmented_delete` / `undo_segmented_delete` now encode that ordering in Rust harness form.
- Gesture/mode provenance is still unresolved for activation: an exact-range visual selection is currently interpreted as construct-content ownership, while a future product may need to distinguish that from literal visible selection intent.

Swift decodes envelope and segmented parallel arrays and validates that every segmented `construct_index` is in bounds for the envelope array. The unified matrix covers quote, nested quote, list continuation, lazy quote, CRLF, and Unicode content. Host-endian/native-width/non-persisted ABI limitations remain unchanged; this is not production activation.

## Phase 71 selection-union FFI harness

ABI v3 now includes additive explicit-shadow selection-union count/write APIs. Input is caret state plus visual UTF-8 offsets in that caret state's projection. Output is flattened fixed-size `CoreSegmentedRange` records: kind 5 records are the disjoint canonical union (`construct_index = usize::MAX`), followed by kind 6 membership records carrying the real construct index and canonical construct envelope. This preserves range/membership separation without changing existing fixed ABI structs.

Error contract: invalid visual ranges return `-2`; crossing hidden/construct ownership returns `-5`; output capacity too small returns `-4` before any output record is written; null/invalid arguments return `0`. Internal overlapping ranges are rejected by the segmented deletion harness as invalid edit input. Records remain host-endian/native-width in-process ABI data, not persisted or IPC serialization.

Machine matrix covers quote, nested quote, list continuation, lazy quote, CRLF, Unicode content, idle and expanded caret states, exact full logical-content selection, partial inside-content selection, crossing fail-closed, invalid visual range, capacity-no-partial-write, and inverse byte-exact restore. Full inverse roundtrip uses the FFI-returned disjoint ranges with descending deletion and reverse-order inverse application. Production projection and production sidecar behavior remain unchanged/zero.

The exact construct-content selection vs literal visible selection ambiguity remains an activation blocker. The shadow contract uses exact-range semantics; product activation still needs gesture/mode provenance or an explicit intentional-deviation decision.

## Phase 72 AppKit adapter selection conversion and deletion integration shadow gate

The Swift/AppKit adapter harness now combines visual-coordinate conversion with the selection-union FFI. Shadow projected visual text is exposed only through a migration harness FFI. Adapter conversion treats visual offsets as Unicode scalar boundaries: UTF-8 visual byte offsets roundtrip through UTF-16 for CJK, emoji, combining marks, and CRLF; surrogate-interior UTF-16 offsets are rejected rather than split.

Swift evidence covers idle and expanded caret states, exact full logical-content ownership, partial inside-content ownership, crossing fail-closed `-5`, container marker preservation, phase68 softbreak deletion semantics, Unicode and CRLF container matrix rows. Segmented deletion is applied descending and inverse edits are applied in reverse order; `> **a\n> b**` deletes to `> > ` and restores byte-exactly.

This is not surface activation. Production projection, production sidecar counts, and user-visible custom-surface behavior are unchanged. The adapter harness verifies canonical inverse bytes but does not yet package segmented inverse lists into native `UndoManager` selection snapshot operations. Activation requires that integration plus an explicit selection-restoration fallback contract.

## Phase 73 UndoManager segmented inverse packaging shadow gate

The custom surface shadow probe now packages a disjoint segmented deletion as one native undo group. The operation stores the ordered inverse transaction list plus canonical-backed pre/post selection snapshots. Undo applies the inverse edits in reverse deletion order; each edit's newly returned inverse is collected and reversed again for redo. This preserves the ordering contract for disjoint canonical ranges while keeping the operation a single UndoManager unit.

The probe matrix covers quote, nested quote, list continuation, lazy quote, CRLF, and Unicode full logical-content deletion, plus partial ordinary inside-content deletion. Undo and redo are canonical byte-exact in every row. Container markers remain visible structural holes; interior softbreak deletion follows the phase68 decision. In the quote rows, a forward canonical-backed selection over the content character is restored after undo; partial deletion also restores the pre-edit forward selection. If endpoints cannot be represented after reprojection, the existing fallback remains a legal collapsed caret and is probe-logged.

This remains a shadow integration gate. The deletion ranges come from the explicit-shadow selection union, but production projection and normal user-visible editing paths are unchanged. Typing undo coalescing, responder/menu undo paths, IME probes, document lifecycle probes, and all existing custom probe assertions continue to pass.


## Phase 74 activation readiness decision gate

The consolidated activation audit is in `docs/explicit-shadow-activation-readiness.md`. Its decision is **no-go for production activation**. In particular, the phase68 rule that exact logical-content deletion owns interior softbreak bytes while preserving container markers is provisional harness semantics only: the `> **a\n> b**` full deletion residual `> > ` demonstrates unresolved block-structure semantics and is a hard activation blocker. No new parser behavior was implemented in this audit phase.

## Phase 75 container structural deletion prototype decision

The shadow-only route comparison is in `evidence/inline-structural-deletion-report.md`. Four routes were compared across quote, nested quote, list continuation, lazy quote, CRLF, and Unicode quote rows: documented deviation, preserve newline, delete/rewrite continuation marker, and block-aware structural edit. Byte-exact inverse restoration is necessary but not sufficient; the matrix also compares subsequent parse state and marker semantics.

The provisional prototype decision is **block-aware structural edit**. It uses the deepest scanner container spanning the construct and is deliberately fail-closed unless the construct spans that container leaf payload. In the narrow matrix it collapses full logical-content deletion to one empty structural container item (`> `, `> > `, or `- ` according to the original structure) rather than the structurally misleading `> > ` simple-quote residual. `preserve newline` is the conservative fallback if block-aware structural rewriting cannot yet represent a container safely. The documented-deviation route is rejected for quote continuations because preserving marker bytes while deleting the newline can change quote depth.

This is still not production activation. The decision covers only narrow full-logical-content deletion fixtures and does not settle partial selection, trailing sibling content, nested mixed containers, replacement/paste, or user-visible rendering behavior.

## Phase 76 block-aware structural deletion integration shadow gate

The explicit-shadow FFI now has an additive structural-deletion candidate query using flattened `CoreSegmentedRange` kind 7 records. Input remains caret state plus visual UTF-8 selection; output is the block-aware deletion union. Error `-6` means the narrow structural planner is fail-closed for that selection/container shape; invalid/crossing visual selections retain `-2`/`-5`, and capacity failure remains `-4` before any output write.

The custom surface shadow probe uses this route for exact full logical-content deletion in container-spanning constructs. Partial ordinary deletion remains a non-structural control path, while the structural planner rejects it with `-6`. Trailing sibling content also rejects with `-6`; current mixed quote/list continuation fixtures produce no inline construct at all (`0`) because the scanner already fails closed before structural planning. This is an acceptable narrow integration boundary, not a claim that mixed containers are supported.

Machine integration evidence is in `evidence/appkit-structural-undo-matrix.md`. Full logical deletion now produces structurally coherent residuals (`> `, `> > `, `- `) rather than the provisional phase68 `> > ` simple-quote residual. Undo/redo remain canonical byte-exact through the single native UndoManager operation. The quote probe proves fallback to collapsed legal caret after deletion and canonical-backed forward selection restoration after undo. Production projection and user-visible editing behavior remain unchanged.

## Phase 77 structural deletion generalization decision gate

The generalization decision is in `docs/structural-deletion-generalization.md`, with machine evidence in `evidence/inline-structural-generalization-report.md`. The decision is not to broaden byte-range expansion. Only exact full single-line construct deletion with trailing sibling text is approved as the next narrow ordinary-inline deletion candidate, and only after a boundary oracle. Cross-line partial ownership that intersects line-ending bytes or marker holes must fail closed. Mixed nested quote/list and multi-paragraph payload remain fail-closed pending scanner tree-frame identity and a block/tree-level edit planner.

## Phase 78 cross-line partial guard and trailing sibling boundary oracle

The segmented shadow selection-union model now distinguishes exact full construct-content selection from other selections that intersect structural bytes. A non-exact ownership range overlapping `LineEnding` or `BlockMarker` spans returns `CrossesContainerStructure` and FFI `-6`, preventing misleading line-merge deletions. Exact full construct-content selections remain available so container structural deletion can still plan deliberate softbreak/marker rewriting. Same-line partial ordinary deletion remains unchanged.

Trailing sibling exact-boundary evidence now covers quote, list, root, Unicode, and CRLF rows. Exact full single-line construct deletion owns only `open_start..close_end`, preserving trailing sibling bytes and explicit residual spacing. A selection one visual byte beyond exact content owns exactly one additional selected visible byte (`close_end + 1`) and no further sibling bytes. The custom surface shadow probe dispatches exact single-line trailing/root deletion through ordinary inline deletion while container-crossing full deletion continues through block-aware structural delete. Production projection and behavior remain unchanged.

## Phase 79 replacement/paste structural transaction shadow gate

The replacement transaction ordering is now explicit: forward order is descending canonical disjoint deletion followed by insertion at the lowest deleted canonical offset. Undo order is exact reverse: remove the inserted replacement first, then restore deletion inverses from low to high. Redo reapplies the forward sequence. `SegmentedReplacementTransaction` stores both sequences in the Rust shadow harness.

The custom surface shadow probe packages replacement as one native UndoManager operation using that ordered inverse list plus canonical-backed pre/post selection snapshots. Matrix evidence covers quote/list structural replacement, root trailing single-line replacement, Unicode and CRLF container replacement, partial ordinary replacement, and a paste-flavored replacement harness. Undo/redo are byte-exact; quote replacement restores the pre-edit forward selection after undo and falls back to a legal collapsed post-insertion caret after redo. Cross-line partial replacement remains fail-closed `-6`; mixed nested containers remain no-construct fail-closed. Paste is clipboard-bytes harness semantics, not a new GUI pasteboard path.

The `-6` taxonomy is now explicitly overloaded: it can mean structural planner fail-closed or non-exact structural intersection. This is acceptable for the shadow harness but should be split into additive distinct codes before production activation. Production projection and user-visible behavior remain unchanged.

## Phase 80 selection restoration/fallback dedicated shadow matrix

Selection restoration now has a dedicated machine matrix rather than relying on fixture defaults. Each deletion/replacement/paste row explicitly sets a nonzero visual selection before capture; snapshots canonicalize anchor/active/direction before the edit. Matrix rows cover quote, nested quote, list, lazy quote, CRLF, Unicode, partial ordinary deletion/replacement, and quote delete/replace/paste in both idle and expanded shadow states.

The restoration taxonomy is explicit:
- exact-representable restore: canonical anchor/active/direction are restored exactly after undo;
- nearby canonical boundary fallback: disappeared endpoints may clamp through `nearestVisualMapping` and emit clamp evidence;
- legal collapsed fallback: after destructive deletion/replacement/container rewrite, the post-edit/redo selection is an explicit collapsed legal caret at the deletion or insertion boundary.

Forward and backward direction are both machine-asserted. Redo now verifies the post-edit selection snapshot as well as canonical bytes, so redo does not merely re-delete/re-replace content. The prior `0,0,none` rows are therefore classified as fixture artifacts for rows that never assigned a selection, not as evidence of correct restoration. Production projection and user-visible behavior remain unchanged.

## Phase 81 additive shadow FFI error taxonomy/versioning

Shadow-only v2 status/write APIs now provide detailed negative statuses while legacy APIs remain unchanged. Compatibility policy: existing `-2` invalid visual range, `-4` capacity, `-5` hidden ownership, and overloaded `-6` structural fail-closed are frozen for legacy clients; additive v2 APIs may return `CORE_SHADOW_ERROR_*` detailed codes. Existing fixed structs and production projection behavior are unchanged.

Detailed taxonomy:
- `-102` invalid visual range;
- `-104` capacity too small, with no partial write;
- `-105` crosses hidden ownership;
- `-106` non-exact structural intersection;
- `-107` non-spanning structural planner input;
- `-108` no construct or unsupported construct;
- `-109` mixed nested containers (reserved for planner-reachable shapes; current mixed scanner rows often fail earlier as no-construct);
- `-110` stale snapshot/version, reserved only.

No snapshot/version handle is introduced. Unified shadow FFI remains parallel arrays and therefore non-atomic; `-110` documents the future error-growth path rather than current behavior. Error growth policy: new failures must use new additive detailed codes or new v-next APIs, never reassign existing legacy meanings. Swift probe evidence covers invalid visual range, non-exact intersection, non-spanning planner, no-construct/unsupported, and legacy `-6` compatibility; Rust FFI evidence additionally covers hidden ownership and capacity no-partial-write.

## Phase 82 atomic shadow snapshot handle/version prototype

A shadow-only opaque snapshot lease prototype now records the document revision and caret state at acquire time. The lease borrows the document; it does not copy or persist document data. It is host-process-only, non-thread-safe, non-reentrant, and must be released exactly once before the document is freed. Using a released snapshot pointer remains a client contract violation. The document revision increments on every core edit, including undo/redo because those are applied as edits.

Snapshot query families cover projection spans, inline construct envelopes, segmented ranges, and detailed selection unions. Before mutation they are consistent with direct same-caret queries. Any mutation makes the lease stale and all snapshot query families fail closed with `-110` (`CORE_SHADOW_ERROR_STALE_SNAPSHOT_VERSION`). Capacity failure remains `-104` and occurs before output writes. Legacy parallel-array APIs remain unchanged and non-atomic; this prototype is not production activation and does not claim thread-safe or memory-safe use-after-release protection beyond the FFI contract.

## Phase 83 shadow rendering parity audit/decision gate

Machine audit evidence now compares shadow projected text/spans with custom surface visual text, rendered storage, accessibility text, caret/hit geometry, selection geometry, and accessibility ranges. Plain Unicode/CRLF baseline rows agree across shadow/surface/storage/accessibility. Container-crossing strong rows expose the central real blocker: explicit shadow idle projection hides `**`, while the production surface does not recognize the construct and continues rendering/exposing delimiters.

Expanded rows can show textual equality as a harness artifact/false positive because production never hid the delimiters in the first place; byte equality is therefore insufficient as a parity gate. Storage/accessibility coordinates are internally consistent with the surface storage but inherit that semantic mismatch. Combining-mark repeated caret x positions are expected zero-width rendering behavior. Line-ending hit-test positions are boundary artifacts requiring an explicit activation oracle.

Minimum rendering parity gate before activation: for each matrix fixture and caret state, the gate must compare semantic hidden/expanded span attribution as well as projected bytes, storage/accessibility text, UTF-8/UTF-16/scalar boundary mapping, caret rectangles, hit-testing, selection rectangles, and accessibility ranges. Text equality alone is not sufficient. No production projection switch was made.

## Phase 84 gesture/mode provenance decision gate

Input source taxonomy for the shadow harness is now explicit: mouse drag selection, keyboard shift selection, accessibility selection, paste/replacement operation flavor, and programmatic probe/harness selection. The custom probe records machine-observable selection provenance labels in segmented replacement/delete events. Paste is an operation flavor and must remain distinct from selection provenance.

Route comparison:
1. heuristic exact ownership: minimal UI friction, but dangerous because a literal visible selection can be silently reinterpreted as hidden delimiter ownership; rejected as default.
2. explicit mode: safest semantic boundary, but requires product UX and mode state not yet designed; viable activation prerequisite.
3. source-dependent behavior: mouse/keyboard/accessibility default to literal visible semantics; exact ownership requires explicit structural intent or future mode; probe/structural APIs may explicitly request exact semantics. This is the provisional preferred route.
4. documented deviation: always literal or always exact would be simple but either loses Typora-like hidden ownership or risks destructive hidden-byte deletion; rejected as sole rule.

Decision: adopt source-dependent behavior provisionally. Exact construct-content semantics must not override literal visible semantics merely because byte ranges coincide. Selection-union/structural planner input needs an explicit provenance/intent field before activation. Accessibility and keyboard selections remain literal unless a future explicit structural mode is active. Mouse drag is always literal by default. Paste/replacement needs separate operation provenance so paste bytes do not masquerade as structural intent. Production input paths and behavior remain unchanged.

## Phase 85 additive provenance/intent FFI contract

Shadow-only intent-aware FFI now separates selection provenance (`unknown/mouse/keyboard/accessibility/programmatic`) from intent (`default/literal-visible/explicit-structural`). Provenance is metadata and never grants structural intent by itself. Literal intent maps only visible bytes and does not expand to hidden delimiter ownership; explicit structural intent uses exact ownership/planner behavior; default/unknown intent is conservative fail-closed `-108`. Structural planning requires explicit structural intent. Paste remains an operation flavor outside selection provenance. Legacy APIs keep their prior compatibility semantics and production behavior is unchanged.

## Phase 86 CommonMark resolver oracle gap audit

Oracle basis is CommonMark 0.31.2 emphasis rules/examples plus the repository's committed micromark reference rows; the astral-symbol row remains an intentional divergence from micromark's UTF-16 surrogate limitation because Rust classifies complete Unicode scalars as `P+S`. `core/src/bin/inline_resolver_gap_report.rs` writes `evidence/resolver-oracle-gap-matrix.md`; `experiments/check_resolver_oracle_gap.sh` makes it reproducible.

Audit result: basic emphasis/strong, unclosed literal, rule-of-three nested rows, pathological opener rejection, Unicode punctuation/symbol, and astral-symbol rows are correct or intentionally divergent. `**foo*` is incorrectly reduced to emphasis rather than literal, and intraword `_foo_bar_`/`__foo_bar__` incorrectly form pairs. Crossing delimiter rows need spec interpretation. Narrow activation coverage requires basic pairs, partial-run rejection, intraword underscore correctness, Unicode flanking, nested non-crossing rows, and deterministic fail-closed/documented behavior for crossing/pathological rows. Full openers-bottom-equivalent performance is not required for the narrow vertical slice if pathological input is fail-closed or documented. No resolver behavior was changed.

## Phase 87 resolver oracle correction: partial-run + intraword underscore

Phase86's two suspected correctness bugs were oracle false positives, not resolver bugs. CommonMark residual delimiter semantics for `**foo*` are literal leading `*` plus emphasis using the second opener byte and final closer byte; the resolver already emits exactly that pair (`open 1..2`, `close 5..6`). Intraword underscore characters do not themselves open/close inside words, but outer delimiters in `_foo_bar_` and `__foo_bar__` may validly pair; the resolver already emits emphasis/strong respectively. CJK/Unicode boundary rows `_中文_` and `_中a文_` also pass.

The resolver implementation therefore did not change. The oracle matrix and regression tests were corrected/expanded to prevent silently “fixing” correct behavior into non-CommonMark behavior. Crossing rows still need spec interpretation; full openers-bottom remains out of scope.

## Phase 88 crossing delimiter spec interpretation audit

Representative crossing-input rows were checked against micromark 4.0.3 reference HTML implementing the CommonMark 0.31.2 emphasis delimiter algorithm. Rows: `*foo **bar* baz**`, `**foo *bar** baz*`, `*foo **bar*`, `**foo* bar**`, and `*a **b* c**`. Although the delimiter runs visually cross in source, the reference output is a properly nested emphasis tree in every row.

The current simplified resolver emits exact open/close byte ranges matching the expected nested trees for all five rows. Therefore these rows are `correct tree`, not fail-closed cases. Priority-role projection plus inline sidecar can represent them because delimiter bytes remain uniquely owned and overlapping content is nested membership rather than non-tree crossing. No non-tree crossing representation is required for the narrow activation slice.

Decision: broader untested crossing/pathological shapes still must not be silently accepted as activation-ready; they require wider delimiter-algorithm oracle coverage, deterministic fail-closed behavior, or documented deviation. Full openers-bottom rewrite remains out of scope. Production behavior is unchanged.
