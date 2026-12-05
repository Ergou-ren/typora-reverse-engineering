# Document inline-construct sidecar representation report

This is explicit-shadow harness evidence, not production FFI activation. `CoreInlineConstruct` tuples use the same conversion as the additive ABI serializer.

production FFI inline construct count for `***both***`: 0

| source | shadow visual | count | serialized CoreInlineConstruct records |
| --- | --- | --- | --- |
| <code># h\n\n**strong *em* strong**\n</code> | <code># h\n\nstrong em strong\n</code> | 2 | family=0 open=5..7 content=7..25 close=25..27 visual-open=5..5 visual-content=5..21 visual-close=21..21 expanded=0<br>family=1 open=14..15 content=15..17 close=17..18 visual-open=12..12 visual-content=12..14 visual-close=14..14 expanded=0 |
| <code>x [a **b** `c` _d_](dest) z</code> | <code>x a b c d z</code> | 3 | family=0 open=5..7 content=7..8 close=8..10 visual-open=4..4 visual-content=4..5 visual-close=5..5 expanded=0<br>family=2 open=11..12 content=12..13 close=13..14 visual-open=6..6 visual-content=6..7 visual-close=7..7 expanded=0<br>family=1 open=15..16 content=16..17 close=17..18 visual-open=8..8 visual-content=8..9 visual-close=9..9 expanded=0 |
| <code>x **[label](dest)** z</code> | <code>x label z</code> | 1 | family=0 open=2..4 content=4..17 close=17..19 visual-open=2..2 visual-content=2..7 visual-close=7..7 expanded=0 |
| <code>**a\nb**</code> | <code>a\nb</code> | 1 | family=0 open=0..2 content=2..5 close=5..7 visual-open=0..0 visual-content=0..3 visual-close=3..3 expanded=0 |
| <code>&gt; **a\n&gt; b**</code> | <code>&gt; a\n&gt; b</code> | 1 | family=0 open=2..4 content=4..9 close=9..11 visual-open=2..2 visual-content=2..7 visual-close=7..7 expanded=0 |
| <code>中文***粗体***中文</code> | <code>中文粗体中文</code> | 2 | family=1 open=6..7 content=7..17 close=17..18 visual-open=6..6 visual-content=6..12 visual-close=12..12 expanded=0<br>family=0 open=7..9 content=9..15 close=15..17 visual-open=6..6 visual-content=6..12 visual-close=12..12 expanded=0 |
| <code>***both***</code> | <code>both</code> | 2 | family=1 open=0..1 content=1..9 close=9..10 visual-open=0..0 visual-content=0..4 visual-close=4..4 expanded=0<br>family=0 open=1..3 content=3..7 close=7..9 visual-open=0..0 visual-content=0..4 visual-close=4..4 expanded=0 |

## Document ownership matrix

- `nested idle full-outer: canonical=5..27 owned=[0, 1]`
- `nested idle full-inner: canonical=14..18 owned=[1]`
- `nested idle partial-inner: canonical=15..16 owned=[]`
- `nested idle crossing: Err(CrossesHiddenOwnership)`
- `nested expanded full-inner: canonical=14..18 owned=[1]`
- `nested expanded inner-open-delimiter: canonical=14..15 owned=[]`
- `link-label full-strong: canonical=5..10 owned=[0]`
- `cross-link full-strong: canonical=2..19 owned=[0]`
- `cross-link expanded full-strong: canonical=2..19 owned=[0]`
