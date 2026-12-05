# Inline token document model proof of concept

> **实现方案已被取代（2026-12-05）**：本文档描述的是 `prototype/` 中基于 ProseMirror/Milkdown 的实现。新编辑器改用 CodeMirror 6 单一原文模型（见 [ADR 0001](adr/0001-desktop-stack-and-product-direction.md)），本文记录的 Typora 行为结论仍然有效。

Date: 2026-12-02
Status: standalone proof of concept implemented and tested; not yet integrated into the Milkdown editor document tree

## Purpose

R05 showed that Typora caret movement cannot be modeled with visible-character offsets. Inline Markdown delimiters and link metadata are real logical caret stops even though they are hidden when the construct is inactive.

This document defines the first clean-room inline-token model that can represent those positions explicitly.

## Core design

Represent inline source as a sequence of per-character units:

```ts
interface InlineUnit {
  char: string
  visibleWhenCollapsed: boolean
  constructIds: string[]
  roles: InlineUnitRole[]
}
```

Examples:

- In `**bold**`, the two opening `*` characters and two closing `*` characters are units with `visibleWhenCollapsed=false`.
- The letters `bold` are visible units belonging to the same strong construct.
- In `[x](u)`, `[`, `]`, `(`, `u`, and `)` are hidden units belonging to the link construct; only `x` is visible when collapsed.

The model has two coordinates:

- `sourceOffset`: logical caret position in the tokenized inline source;
- `visualOffset`: collapsed visual position derived by counting only visible units.

Because every source character is represented as a unit, hidden delimiter characters are real logical stops. Moving right is therefore a simple logical step through source positions, while rendering decides which units are visible.

## Important rendering insight

The model does not require invisible positions to remain invisible while the caret is inside them.

Typora-like behavior can be reproduced by keeping delimiter units in the document position model at all times, hiding them only while their construct is inactive. As soon as the caret enters the construct, the active construct expands and its delimiter units become visible. This means caret movement through delimiters can use real positions rather than key-event hacks.

## Implemented proof of concept

Implemented in `prototype/src/lib/inlineTokenModel.ts`.

Current supported constructs:

- strong: `**text**`
- emphasis: `*text*`
- inline code: `` `text` ``
- simple links: `[label](destination)`

Malformed or incomplete syntax remains ordinary visible text.

Implemented operations:

- tokenize inline Markdown into visible/hidden per-character units;
- preserve exact inline source serialization;
- derive collapsed visual text;
- map `sourceOffset` to `visualOffset`;
- enumerate all logical source positions that collapse to one visual offset;
- move left/right through every logical source stop;
- identify active construct IDs at a logical position;
- render an expanded view containing hidden metadata only for active constructs.

## Validation

Unit tests in `prototype/src/test/inlineTokenModel.test.ts` verify the R05-critical examples:

### Strong example: `aa **bb** cc`

- collapsed rendering is `aa bb cc`;
- source serialization remains exactly `aa **bb** cc`;
- visual offset 3 corresponds to logical source offsets `[3, 4, 5]` because the two `*` delimiter positions collapse to the same visual coordinate;
- right movement visits every source stop `0…12`, including delimiter positions;
- expanding the active construct renders `aa **bb** cc` without mutating serialized source.

### Link example: `[x](u)`

- collapsed rendering is `x`;
- brackets, parentheses, and destination are hidden logical positions;
- expanding the active link renders `[x](u)`.

### Inline code example: ``a `bc` d``

- collapsed rendering is `a bc d`;
- both backticks are hidden logical positions;
- active expansion restores ``a `bc` d``.

### Malformed example

`aa **bb cc [x](u v)` remains literal visible text because it has no valid closing strong delimiter and the link destination contains whitespace.

Current verification: 17/17 unit tests pass.

## Why this is not integrated into Milkdown yet

Milkdown currently represents bold/emphasis/code/link as ProseMirror marks. Marks describe formatting ranges but do not create document positions for delimiter characters. CSS-generated delimiter text also cannot create caret positions.

To integrate this model faithfully, the editor needs real inline syntax positions in the document tree. A likely ProseMirror integration is:

1. add an inline `mdSyntax` node type, probably atom-like and usually one source character per node;
2. convert parsed inline constructs into visible text plus syntax nodes;
3. hide syntax nodes when their construct is inactive and reveal them when active;
4. ensure Markdown serialization treats syntax nodes as metadata rather than duplicating delimiters already implied by marks, or replace mark-driven serialization for these constructs;
5. make deletion/editing rules treat delimiter pairs and their construct as a semantic unit where necessary;
6. verify R05 arrow-key movement, active expansion, and source/hybrid position mapping.

This is a schema-level migration, not a small decoration patch. Naively inserting syntax nodes into the existing Milkdown document would affect undo transactions, input rules, deletion behavior, copy/paste, and Markdown serialization. Therefore the current proof intentionally stays standalone until the integration contract is clearer.

## Architectural consequence

This milestone strengthens the earlier conclusion: Milkdown/Crepe is useful for validating the broad structured-editor architecture, but Typora-like caret fidelity probably requires either:

- a custom ProseMirror inline schema/input/serialization layer replacing parts of Milkdown; or
- a custom canonical inline model with a thinner ProseMirror rendering adapter.

The second option is cleaner conceptually but requires more editor infrastructure. The first option is more incremental and should be prototyped next.

## Recommended next milestone

Build a **single-paragraph integration spike** rather than rewriting the whole editor:

- support only plain paragraphs containing simple strong/emphasis/inline-code/link constructs;
- introduce real syntax nodes for those constructs;
- verify arrow-key stops and active expansion in the browser;
- verify source serialization does not duplicate delimiters;
- explicitly document transaction/undo/deletion problems discovered by the spike.

If that spike succeeds, generalize it to nested inline constructs and multiple paragraphs. If it fails cleanly, use the failure evidence to decide whether to keep Milkdown only as a block editor and own the inline editing layer directly.


## Link/image metadata update

Inline constructs now carry destination metadata. Links render with real `href` attributes, and image Markdown such as `![alt](assets/pixel.png)` is tokenized as a structured image construct: alt text remains visible logical content, while `![`, `](`, destination, and `)` remain hidden logical source positions. The first image rendering is a structured inline placeholder mark rather than a final Typora-like image frame; it preserves canonical source and cursor positions before richer image UI is added. `paste-link-and-image-metadata` in the token transaction matrix verifies exact serialization, link href propagation, and image source metadata.


Image-frame update: structured image marks now render as a compact framed inline image affordance. The image target is injected as a CSS-backed thumbnail surface while alt text remains editable logical content; hidden `![`, `](`, destination, and `)` syntax positions are unchanged. A generated local `assets/pixel.png` fixture supports browser verification. This is still not the final Typora image frame: no resize handles, source-path resolution relative to the opened file, paste/drop image import, or image command menu yet.

## Strikethrough/highlight token update

The canonical inline tokenizer now recognizes Typora-style `~~strikethrough~~` and `==highlight==` constructs. Their delimiter characters are real hidden logical source positions like strong/emphasis delimiters, while the visible content carries `strikethrough` or `highlight` marks rendered as `<del>` and `<mark>`. Nested inline constructs remain supported through the same recursive parse path. Unit tests cover delimiter visibility, nesting inside strikethrough, and exact source serialization; the token matrix verifies `a ~~gone~~ b ==marked== c` round-trips exactly with one rendered `<del>`, one `<mark>`, and eight hidden syntax nodes.

Remaining limitation: delimiter recognition is still intentionally simpler than full delimiter-run Markdown semantics, so edge cases such as overlapping runs, escaped delimiters, and intraword emphasis rules are not yet fully CommonMark/GFM compatible.

## Autolink token update

Angle-bracket autolinks are now canonical inline link constructs. URI autolinks such as `<https://example.com/a?x=1>` keep the angle brackets as hidden logical source positions while the URI remains visible link text with a real `href`; email autolinks such as `<user@example.com>` serialize exactly but expose a `mailto:user@example.com` destination. Ordinary angle-bracket text that does not match the URI/email subset remains literal visible text. Unit tests cover URI/email destinations and malformed angle-bracket text; the token matrix verifies exact serialization, two rendered anchors, four hidden angle syntax nodes, and correct href metadata.

Bare `http://` and `https://` URLs are also autolinked without hidden delimiters, with simple trailing punctuation stripping. Remaining limitation: this is still not the complete CommonMark/Typora autolink grammar; bare domains, email addresses, complex balanced punctuation, and exact boundary rules need further probes.

## Backslash escape token update

Backslash-escaped ASCII punctuation is now modeled as an `escape` inline construct: the backslash remains a hidden logical source position while the escaped punctuation is visible literal content. Escaped characters no longer open or close strong/emphasis/strikethrough/highlight/code/link/autolink constructs, and closing-delimiter search ignores escaped delimiter positions. Backslashes before non-punctuation characters remain ordinary visible text. Unit tests cover hidden backslash positions, escaped Markdown punctuation, escaped closers, and non-punctuation backslashes; the token matrix verifies exact serialization with no accidental strong/link activation.

Remaining limitation: this implements the common ASCII-punctuation escape rule, but full delimiter-run semantics, entity references, and interaction with code spans still need a more complete CommonMark inline parser.

## Reference-link token update

Full reference links such as `[label][Docs Guide]` now resolve through document-level definitions such as `[docs guide]: https://example.com/docs`. Labels are normalized case-insensitively with whitespace collapsing. The reference brackets and identifier remain hidden logical source positions, visible label text receives a real link mark/href, and canonical Markdown serializes exactly. Definition lines are parsed as `link-definition` leaf blocks and rendered as muted metadata rather than ordinary paragraph text. Unit tests cover normalized resolution and unresolved references; the token matrix verifies exact round-trip, rendered href, and definition block structure.

Remaining limitation: reference titles, multi-line definitions, and full CommonMark label parsing are not yet implemented.

Collapsed reference links such as `[Docs Guide][]` and shortcut reference links such as `[Home]` now resolve through the same normalized document-definition map. Empty collapsed references reuse their visible label as the lookup key. Their brackets remain hidden logical source positions, visible labels render as links, and exact source serialization is preserved. Unit and matrix coverage verify normalized destinations, exact round-trips, and multiple definition blocks.


## Reference-style image update

Reference-style images now support full (`![alt][Pixel]`), collapsed (`![Logo][]`), and shortcut (`![Icon]`) forms. They resolve through the same normalized document-definition map as reference links, produce structured image constructs with resolved `src` metadata, keep brackets/reference identifiers as hidden logical source positions, and serialize exactly back to canonical Markdown. Unit tests cover all three forms; the token matrix verifies three rendered image marks, resolved asset paths, three definition blocks, and exact round-trip source.

Remaining limitation: image titles, nested alt-text edge cases, and full CommonMark reference/image parsing rules are not yet implemented.

## Emoji/subscript/superscript token update

The canonical inline tokenizer now recognizes a small extensible emoji-shortcode dictionary such as `:smile:` plus Typora-style subscript and superscript forms `H~2~O` and `X^2^`. Emoji colons and sub/superscript delimiters are hidden logical source positions while the content remains canonical and serializes exactly. Emoji rendering uses Unicode glyph presentation in the editor without copying Typora assets.

Single-tilde handling is intentionally contextual: word-internal no-whitespace pairs such as `H~2~O` become subscript, while whitespace-delimited single-tilde pairs such as `~one~` retain the existing GFM strikethrough behavior. This is a pragmatic compatibility rule, not yet a complete probe-derived Typora grammar.

## Delimiter-run parser milestone

The inline tokenizer now uses a CommonMark-style delimiter-run pipeline for `*` and `_` emphasis instead of the earlier nearest-closing-delimiter heuristic. The scanner records delimiter-run length, left/right flanking, Unicode whitespace/punctuation context, and open/close eligibility; a delimiter-stack pass then consumes one or two delimiter characters at a time to create emphasis or strong constructs. Triple runs can therefore produce nested emphasis+strong structure, shorter closers can consume only part of a longer opener, underscore intraword restrictions are respected, and emphasis can span opaque inline constructs such as links without treating delimiters inside those constructs as outer delimiters.

The implementation also renumbers construct IDs in first-source-order after delimiter processing. This preserves stable cursor/active-syntax behavior even though delimiter matching necessarily happens after scanning later inline constructs. Matrix coverage verifies `_under_`, `__strong__`, nested `***both***`, emphasis spanning `*[x](u)*`, and literal intraword `a_b_c` with exact canonical serialization. Unit coverage includes partial-run consumption (`**xy*` → emphasis with one literal leading `*`), underscore flanking, triple nesting, and emphasis across links.

## Code-span length milestone

Inline code now follows the core CommonMark backtick-run length rule: a span only closes on an unescaped backtick run of exactly the same length as its opener. Shorter backtick runs inside the content remain literal visible text. When a non-space-only span has exactly one leading and trailing space, those two spaces remain hidden logical source positions while the visible rendered content drops them, matching Markdown's boundary-space rule. Unit tests cover equal-length multi-backtick matching and stripped boundary spaces; the token matrix verifies ````co`de`` and exact canonical serialization.

## Strikethrough delimiter-run milestone

Strikethrough now uses GFM-style delimiter-run matching instead of recursive nearest-`~~` search. One-tilde and two-tilde runs form matching equal-length pairs, runs of three or more tildes remain literal, mismatched run lengths do not close each other, and escaped tildes cannot act as delimiters. Because matching happens over the full local token stream, strikethrough can span opaque inline constructs such as links while nested emphasis inside the struck content remains independently structured. Unit coverage includes one/two-tilde pairs, mismatched lengths, three-or-more literal runs, nested unequal-length pairs, escapes, and links; the token matrix verifies exact serialization for `~one~ and ~~two~~ ~~~literal~~~` with only the first two constructs activated.

## Inline math milestone

Inline math now recognizes Typora-style `$...$` and `$$...$$` spans as opaque `mathInline` constructs. Dollar delimiters are hidden logical source positions, TeX content remains visible literal content without nested Markdown parsing, and exact canonical serialization is preserved. Matching requires equal one/two-dollar run lengths, rejects empty or boundary-whitespace content, treats escaped dollars literally, applies the single-dollar currency guard that prevents `$2 and $3` from becoming math, and keeps dollar text inside code spans opaque as code. Unit coverage includes inline and display-style dollar pairs, boundary whitespace, currency ambiguity, escapes, code-span interaction, and exact round-trips; the token matrix verifies two rendered math spans and exact serialization for `a $x^2$ b $$\int_0^1 x$$ c`.

Display math blocks using standalone `$$` fence lines are now structural `mathBlock` containers with hidden-source fence lines and opaque TeX content lines. They preserve exact canonical Markdown serialization, support unclosed blocks during editing, keep `$$x$$` inline math inside ordinary paragraphs distinct from block math, and use code-line-style Enter behavior inside TeX content. Unit coverage verifies block structure, inline/block disambiguation, unclosed blocks, and exact round-trips; the token matrix verifies one rendered math block with exact serialization.

Remaining limitation: TeX rendering is styled as source text rather than typeset math, display math inside list continuations is not yet structurally owned by list items, multi-line inline math and the complete Pandoc/Typora math edge-case grammar are not implemented.

## Footnote milestone

Footnote references such as `[^note]` are now canonical inline constructs: the `[^` and `]` delimiter characters are hidden logical source positions, the label remains visible superscript-style content, and the normalized label is stored as construct metadata. Escaped references and references inside code spans remain literal/code content. Footnote definition lines such as `[^note]: Footnote *content*` are now distinct content-bearing blocks rather than link definitions; their prefix is canonical hidden structure while the footnote body remains editable inline Markdown. Document link-reference extraction explicitly excludes footnote definitions, so `[^1]: ...` no longer creates a link destination. Unit coverage verifies reference tokenization, escapes/code-span opacity, editable definition blocks, exact serialization, and link-definition separation; the token matrix verifies one superscript reference, one definition block, nested emphasis in the footnote body, and exact round-trip source.

Remaining limitation: multi-line footnote definitions, automatic numeric relabeling/reordering, definition validation/backlinks, jump navigation, and Typora-style rendered footnote sections are not yet implemented. Footnote references currently activate even when no matching definition exists.

## Overlapping emphasis delimiter milestone

Emphasis matching now follows the central CommonMark delimiter-stack rules much more closely: delimiter-pair validity uses the original run lengths and dual-use opener/closer status, matched inner delimiter entries are removed from consideration for outer pairs, and delimiter consumption still supports partial runs. This fixes high-impact overlapping cases such as `*foo**bar**baz*` (outer emphasis plus inner strong), `*foo**bar*` (one outer emphasis with literal inner `**`), `**foo*bar*baz**` (outer strong plus inner emphasis), and mixed star/underscore cases where delimiters must not cross incorrectly. Construct IDs on each token are normalized outer-before-inner from their containment spans, reducing ambiguity for rendering and editing behavior even though the underlying inline representation remains flat marks.

A comparison against the CommonMark 0.31.2 emphasis/strong-emphasis examples that parse as a single paragraph matched expected emphasis/strong spans in **128 of 131 cases**. The three remaining mismatches all require raw-HTML inline parsing (`*<img ... title="*"/>`, `**<a href="**">`, and `__<a href="__">`), because delimiters inside raw HTML must be opaque rather than emphasis delimiters. Unit coverage now includes the overlapping/dual-use regression cases, and the token matrix verifies exact canonical serialization for overlapping examples.

## HTML break milestone

`<br>`, `<br/>`, and `<br />` are now narrow raw-HTML inline constructs rather than visible literal text. Every character of the marker remains a hidden logical source position belonging to an `htmlBreak` construct, so inactive rendering can show a visual line break while exact canonical serialization is preserved. When the caret activates the construct, the source marker expands and the visual break is suppressed. Escaped markers and markers inside inline code/math spans, image alt text, or footnote labels remain literal or opaque. This is intentionally limited to the high-value line-break form used by Typora table-cell Shift+Enter; arbitrary HTML tags, attributes, comments, declarations, and HTML opacity rules for emphasis delimiters are still out of scope.

Remaining limitations: this is still not the complete CommonMark/GFM inline parser. Highlight, subscript, and superscript remain simplified contextual constructs; the emoji dictionary is intentionally small and extensible rather than complete; raw HTML inline tokens beyond `<br>`, nested link precedence, entity references, line-ending normalization inside code spans, and the full `openers_bottom` optimization need further conformance work. Adjacent rendered mark elements may still be fragmented by the flat ProseMirror mark representation even when the logical construct spans are correct.
