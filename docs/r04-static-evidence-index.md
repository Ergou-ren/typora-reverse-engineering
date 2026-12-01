# R04 bounded static evidence index — input transformations

Target files:

- `/Users/devin/Applications/Typora.app/Contents/Resources/TypeMark/appsrc/main.js`
- `/Users/devin/Applications/Typora.app/Contents/Resources/TypeMark/style/base-control.css`
- macOS preferences domain `abnerworks.Typora`

This is a bounded selected-source index, not full-program analysis. Static facts are implementation evidence only; runtime behavior is reported separately in `r04-input-transform-matrix.md`.

## Preference and feature-gate evidence

| ID | Offset / source | Static fact | Relevance |
|---|---:|---|---|
| R04ST-01 | `main.js` offset ~186898 | `DEFAULT_OPTIONS` contains `enableInlineMath:!0`, `enableHighlight:!1`, `enableSubscript:!1`, `enableSuperscript:!1`, `autoPairExtendSymbol:!1`, `strictMarkdown:!1`, `noEmojiAutoComplete:!1`, `noAutoLink:!1` | bundle-level defaults are feature-gated and may be overridden by native preferences |
| R04ST-02 | runtime plist snapshot `evidence/r04-original-preferences.txt` | test profile explicitly had `strict_mode=true` and `enable_inline_math=false`; other feature keys absent | original runtime profile did not equal bundle defaults |
| R04ST-03 | runtime plist snapshot `evidence/r04-featureson-preferences.txt` | feature pass explicitly set `enable_inline_math`, `enable_highlight`, `enable_subscript`, `enable_superscript`, and `autoPairExtendSymbol` true while keeping `strict_mode=true` | settings matrix is controlled and reproducible |
| R04ST-04 | `main.js` offset ~977483 | parser skip options set `inline_math`, `subscript`, `superscript`, or `highlight` when the corresponding `File.option` is disabled | feature flags control parsing, not only menu visibility |

## Block recognition evidence

| ID | Offset / source | Static fact | Relevance |
|---|---:|---|---|
| R04ST-05 | `main.js` offset ~950042 | block regexes include ATX heading variants: one allowing optional whitespace after `#` and one requiring `\s+`; strict mode selects the stricter variant | strict mode affects heading recognition when whitespace is absent |
| R04ST-06 | `main.js` offset ~965606 | heading construction uses `(File.option.strictMarkdown?C:x).exec(e)` and creates `type:a.heading` with `depth`, `text`, and `pattern` | ATX headings are structural block nodes in the document model |
| R04ST-07 | `main.js` offset ~950042 | block regexes include fenced code `^{3,}`/`~{3,}`, display math `$$`, YAML `-{3}`, tables, TOC, link definitions, footnote definitions, indented code, and thematic-break-like patterns | block grammar is broader than the small runtime matrix; table edge cases remain separate work |
| R04ST-08 | `main.js` offset ~995662 | brushing/rendering path checks line prefixes for blockquote, task list, unordered list, ordered list, alert blocks, then renders inline content | list/quote recognition is integrated into incremental input brushing, unlike simple paragraph reparse behavior |
| R04ST-09 | same region | unordered regex accepts `-`, `+`, `*`; ordered accepts digits plus `.` or `)`; task list accepts `[ ]`, `[x]`, `[X]` after a bullet | input matrix should test marker variants separately |

## Inline recognition evidence

| ID | Offset / source | Static fact | Relevance |
|---|---:|---|---|
| R04ST-10 | `main.js` offset ~972783 | inline math regex is approximately `^\$(?!\s)((?:\\\$|[^$])*?[^\\\s])\$(?!\d)` | `$x$` is valid only when enabled; whitespace/digit boundary rules matter |
| R04ST-11 | same region | subscript regex is `^~(([^\s\n]|(\\\s))+?)~`; superscript regex is `^\^(([^\s\n]|(\\\s))+?)\^` | feature-gated single-delimiter constructs have whitespace constraints |
| R04ST-12 | `main.js` offset ~987315 | inline lexer handles `inline_display_math`, `inline_math`, highlight, entities, smart punctuation, and other token types in a ordered tokenization loop | inline transformation behavior is parser/tokenizer-driven, not only visual CSS |
| R04ST-13 | `main.js` offset ~706451 | syntax map includes strong `**`, em `*`, code `` ` ``, del `~~`, link `[ ]()`, image `![ ]()`, highlight `==`, superscript `^`, subscript `~`, inline math `$` | confirms supported inline construct inventory |

## Auto-pairing evidence

| ID | Offset / source | Static fact | Relevance |
|---|---:|---|---|
| R04ST-14 | `main.js` offset ~723509 | base autopair character set is `\ { ( [ " '` (conceptually braces/parens/brackets/quotes); when `autoPairExtendSymbol` is true it adds `*`, `` ` ``, `~`, `_`; `$` is added when inline math is enabled; `^` when superscript is enabled; `=` when highlight is enabled | explains why base brackets paired in default pass but most Markdown symbols did not |
| R04ST-15 | `main.js` offset ~721311 | extended-symbol pairing has context guards around whitespace, existing closing char, escaped chars, word boundaries, and special cases for `$`/`*`/`_` | single-character probes are not sufficient to infer all pairing behavior |
| R04ST-16 | `main.js` offset ~724597 | pair-start removal logic recognizes the same configured pair set | backspace behavior is coupled to autopair state and needs separate probes |

## Architectural inference (not a runtime observation)

The evidence supports a model where:

1. typed text first updates a raw paragraph/editing surface;
2. incremental brushing recognizes certain prefix constructs immediately (notably quote/list/task);
3. inline tokenization continuously recognizes complete inline constructs;
4. some block constructs, especially headings/tables/setext-like constructs, depend on line completion or reparsing boundaries;
5. feature flags control both parsing and pairing behavior.

This is an inference from combined static/runtime evidence, not a direct static fact.
