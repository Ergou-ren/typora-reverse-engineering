# Resolver oracle gap matrix

Oracle basis: CommonMark 0.31.2 emphasis rules/examples plus committed micromark reference rows. The astral-symbol row is an intentional divergence from micromark's UTF-16 surrogate limitation; Rust applies Unicode scalar `P+S`.

| case | input | oracle expectation | observed pairs | classification |
|---|---|---|---|---|
| star-basic | `*foo bar*` | emphasis/spec-example | Emphasis0..9 | resolver correct |
| star-unclosed | `*foo bar` | literal/spec-example | none | resolver correct |
| strong-basic | `**foo bar**` | strong/spec-example | Strong0..11 | resolver correct |
| strong-partial-close | `**foo*` | emphasis-residual/partial-run | Emphasis1..6 | resolver correct |
| intraword-underscore | `_foo_bar_` | emphasis/intraword-outer-pair | Emphasis0..9 | resolver correct |
| intraword-double-underscore | `__foo_bar__` | strong/intraword-outer-pair | Strong0..11 | resolver correct |
| rule-of-three-a | `*foo**bar**baz*` | nested/rule-of-three | Emphasis0..15,Strong4..11 | resolver correct |
| rule-of-three-b | `**foo*bar*baz**` | nested/rule-of-three | Strong0..15,Emphasis5..10 | resolver correct |
| crossing | `*foo **bar* baz**` | unclear/crossing-delimiters | Emphasis0..17,Emphasis5..16,Emphasis6..11 | needs spec interpretation |
| openers-bottom-like | `*a **a ***a` | literal/pathological-openers | none | resolver correct |
| unicode-punctuation | `©**!**©` | strong/unicode-P+S | Strong2..7 | resolver correct |
| cjk-underscore | `_中文_` | emphasis/unicode-boundary | Emphasis0..8 | resolver correct |
| unicode-underscore | `_中a文_` | emphasis/unicode-intraword-outer-pair | Emphasis0..9 | resolver correct |
| unicode-symbol | `$**!**$` | strong/unicode-P+S | Strong1..6 | resolver correct |
| astral-symbol | `😀**!**😀` | strong/intentional-astral-divergence | Strong4..9 | resolver correct |

Activation coverage decision: basic strong/emphasis, partial-run rejection, intraword underscore, Unicode P+S/flanking, nested non-crossing delimiter runs, and deterministic fail-closed behavior for crossing/pathological rows are required. Full openers-bottom-equivalent performance is not required for the narrow vertical slice if pathological input fails closed or is a documented deviation.
