# Resolver oracle gap matrix

Oracle basis: CommonMark 0.31.2 emphasis rules/examples plus committed micromark reference rows. The astral-symbol row is an intentional divergence from micromark's UTF-16 surrogate limitation; Rust applies Unicode scalar `P+S`.

| case | input | oracle expectation | observed pairs | classification |
|---|---|---|---|---|
| star-basic | `*foo bar*` | emphasis/spec-example | Emphasiso0..1c8..9 | resolver correct |
| star-unclosed | `*foo bar` | literal/spec-example | none | resolver correct |
| strong-basic | `**foo bar**` | strong/spec-example | Strongo0..2c9..11 | resolver correct |
| strong-partial-close | `**foo*` | emphasis-residual/partial-run | Emphasiso1..2c5..6 | resolver correct |
| intraword-underscore | `_foo_bar_` | emphasis/intraword-outer-pair | Emphasiso0..1c8..9 | resolver correct |
| intraword-double-underscore | `__foo_bar__` | strong/intraword-outer-pair | Strongo0..2c9..11 | resolver correct |
| rule-of-three-a | `*foo**bar**baz*` | nested/rule-of-three | Emphasiso0..1c14..15,Strongo4..6c9..11 | resolver correct |
| rule-of-three-b | `**foo*bar*baz**` | nested/rule-of-three | Strongo0..2c13..15,Emphasiso5..6c9..10 | resolver correct |
| crossing | `*foo **bar* baz**` | crossing-nested/micromark-commonmark-0.31.2-tree | Emphasiso0..1c16..17,Emphasiso5..6c15..16,Emphasiso6..7c10..11 | correct ordering candidates; needs tree validation |
| crossing-reverse | `**foo *bar** baz*` | crossing-nested/micromark-commonmark-0.31.2-tree | Emphasiso0..1c16..17,Emphasiso1..2c11..12,Emphasiso6..7c10..11 | correct ordering candidates; needs tree validation |
| crossing-short | `*foo **bar*` | partial-emphasis/micromark-commonmark-0.31.2-tree | Emphasiso6..7c10..11 | resolver correct |
| crossing-trailing | `**foo* bar**` | nested-trailing-literal/micromark-commonmark-0.31.2-tree | Emphasiso0..1c10..11,Emphasiso1..2c5..6 | correct ordering candidates; needs tree validation |
| crossing-cjk | `*a **b* c**` | crossing-nested/micromark-commonmark-0.31.2-tree | Emphasiso0..1c10..11,Emphasiso3..4c9..10,Emphasiso4..5c6..7 | correct ordering candidates; needs tree validation |
| openers-bottom-like | `*a **a ***a` | literal/pathological-openers | none | resolver correct |
| unicode-punctuation | `©**!**©` | strong/unicode-P+S | Strongo2..4c5..7 | resolver correct |
| cjk-underscore | `_中文_` | emphasis/unicode-boundary | Emphasiso0..1c7..8 | resolver correct |
| unicode-underscore | `_中a文_` | emphasis/unicode-intraword-outer-pair | Emphasiso0..1c8..9 | resolver correct |
| unicode-symbol | `$**!**$` | strong/unicode-P+S | Strongo1..3c4..6 | resolver correct |
| astral-symbol | `😀**!**😀` | strong/intentional-astral-divergence | Strongo4..6c7..9 | resolver correct |

## Crossing delimiter spec interpretation

Reference HTML was confirmed with micromark 4.0.3, which implements the CommonMark 0.31.2 emphasis delimiter algorithm for these rows. Although the input delimiter runs visually cross, the reference output is always a properly nested emphasis tree. Exact expected byte ranges below are `(open_start..open_end, close_start..close_end)`.

| case | input | micromark reference HTML | expected exact pairs | observed exact pairs | classification |
|---|---|---|---|---|---|
| crossing | `*foo **bar* baz**` | `<p><em>foo <em><em>bar</em> baz</em></em></p>` | (0..1,16..17) (5..6,15..16) (6..7,10..11) | (0..1,16..17) (5..6,15..16) (6..7,10..11) | correct tree |
| crossing-reverse | `**foo *bar** baz*` | `<p><em><em>foo <em>bar</em></em> baz</em></p>` | (0..1,16..17) (1..2,11..12) (6..7,10..11) | (0..1,16..17) (1..2,11..12) (6..7,10..11) | correct tree |
| crossing-short | `*foo **bar*` | `<p>*foo *<em>bar</em></p>` | (6..7,10..11) | (6..7,10..11) | correct tree |
| crossing-trailing | `**foo* bar**` | `<p><em><em>foo</em> bar</em>*</p>` | (0..1,10..11) (1..2,5..6) | (0..1,10..11) (1..2,5..6) | correct tree |
| crossing-cjk | `*a **b* c**` | `<p><em>a <em><em>b</em> c</em></em></p>` | (0..1,10..11) (3..4,9..10) (4..5,6..7) | (0..1,10..11) (3..4,9..10) (4..5,6..7) | correct tree |

Decision: these representative crossing-input rows are correct nested trees in the current simplified resolver. Priority-role projection plus inline sidecar can represent them because delimiter bytes remain uniquely owned and overlaps are nested memberships; no non-tree crossing representation is required for these rows. Activation may exclude broader untested crossing/pathological shapes through fail-closed behavior or documented deviation until full delimiter-algorithm oracle coverage exists.

Activation coverage decision: basic strong/emphasis, partial-run rejection, intraword underscore, Unicode P+S/flanking, nested non-crossing delimiter runs, and crossing rows must either tree-match the reference or be rejected/documented; deterministic fail-closed behavior for pathological rows is required. Full openers-bottom-equivalent performance is not required for the narrow vertical slice if pathological input fails closed or is a documented deviation.
