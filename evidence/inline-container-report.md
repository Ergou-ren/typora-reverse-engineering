# Container-aware paragraph inline range matrix

| source | reference oracle shape | shadow visual | hidden canonical ranges | BlockMarker ranges | inline sidecar constructs |
| --- | --- | --- | --- | --- | --- |
| <code>&gt; **a\n&gt; b**</code> | blockquote strong across softbreak | <code>&gt; a\n&gt; b</code> | 2..4,9..11 | 0..2,6..8 | Strong[2..11 content 4..9] |
| <code>&gt; &gt; **a\n&gt; &gt; b**</code> | nested blockquote strong across softbreak | <code>&gt; &gt; a\n&gt; &gt; b</code> | 4..6,13..15 | 0..2,2..4,8..10,10..12 | Strong[4..15 content 6..13] |
| <code>- **a\n  b**</code> | list item strong across continuation softbreak | <code>- a\n  b</code> | 2..4,9..11 | 0..2,6..8 | Strong[2..11 content 4..9] |
| <code>&gt; **a\nb**</code> | lazy blockquote continuation strong | <code>&gt; a\nb</code> | 2..4,7..9 | 0..2 | Strong[2..9 content 4..7] |
| <code>&gt; **a\n&gt;\n&gt; b**</code> | blank quoted line terminates paragraph | <code>&gt; **a\n&gt;\n&gt; b**</code> |  | 0..2,6..7,8..10 |  |
| <code>&gt; **a\r\n&gt; b**</code> | CRLF container softbreak | <code>&gt; a\r\n&gt; b</code> | 2..4,10..12 | 0..2,7..9 | Strong[2..12 content 4..10] |

## Ownership gate

- quoted full-content cross-marker compatibility ownership: `Err(CrossesHiddenOwnership)` (fail-closed)
- segmented shadow ownership for same selection: `Ok(([(2, 6), (8, 11)], [0]))` (subtracts container markers; interior softbreak bytes remain part of the selected logical inline content)
- lazy-quote full-content selection without continuation marker: `Ok((2, 9, [0]))`; inverse byte restoration covered by machine test
