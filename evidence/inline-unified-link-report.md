# Unified direct-link/delimiter token-stream matrix

| source | reference oracle shape | unified shadow visual | hidden canonical ranges | inline sidecar constructs |
| --- | --- | --- | --- | --- |
| <code>**[label](dest)**</code> | strong(link(label)) | <code>label</code> | 0..2,2..3,8..9,9..10,10..14,14..15,15..17 | Strong[0..17 content 2..15] |
| <code>*[label **bold**](dest)*</code> | emphasis(link(text+strong)) | <code>label bold</code> | 0..1,1..2,8..10,14..16,16..17,17..18,18..22,22..23,23..24 | Emphasis[0..24 content 1..23]<br>Strong[8..16 content 10..14] |
| <code>[label **bold**](dest)</code> | link(text+strong) | <code>label bold</code> | 0..1,7..9,13..15,15..16,16..17,17..21,21..22 | Strong[7..15 content 9..13] |
| <code>**before [label](dest) after**</code> | strong(text+link+text) | <code>before label after</code> | 0..2,9..10,15..16,16..17,17..21,21..22,28..30 | Strong[0..30 content 2..28] |
| <code>**before [label**](dest)</code> | literal opener + link(label containing literal closer) | <code>**before label**</code> | 9..10,17..18,18..19,19..23,23..24 |  |
| <code>[**label](dest) after**</code> | link(label containing literal opener) + literal closer | <code>**label after**</code> | 0..1,8..9,9..10,10..14,14..15 |  |
| <code>**[label](dest**</code> | strong containing literal bracket/paren bytes because link unmatched | <code>[label](dest</code> | 0..2,14..16 | Strong[0..16 content 2..14] |
| <code>**[label](dest after**</code> | strong containing literal bracket/paren bytes because link unmatched | <code>[label](dest after</code> | 0..2,20..22 | Strong[0..22 content 2..20] |
| <code>`**[label](dest)**` and **[label](dest)**</code> | inline code opaque; second strong(link) | <code>**[label](dest)** and label</code> | 0..1,18..19,24..26,26..27,32..33,33..34,34..38,38..39,39..41 | InlineCode[0..19 content 1..18]<br>Strong[24..41 content 26..39] |
| <code>中文**[标签](dest)**中文</code> | literal because closing run is not right-flanking before CJK | <code>中文**标签**中文</code> | 8..9,15..16,16..17,17..21,21..22 |  |
| <code>[label](**x**)</code> | link destination is opaque; no emphasis sidecar | <code>label</code> | 0..1,6..7,7..8,8..13,13..14 |  |
