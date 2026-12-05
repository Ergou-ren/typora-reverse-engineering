# Softbreak-aware inline segmentation matrix

| source | reference oracle shape | shadow visual | hidden canonical ranges | LineEnding roles | inline sidecar constructs |
| --- | --- | --- | --- | --- | --- |
| <code>**a\nb**</code> | strong(text softbreak text) | <code>a\nb</code> | 0..2,5..7 | 3..4 | Strong[0..7 content 2..5] |
| <code>[a\nb](dest)</code> | link(label softbreak) | <code>a\nb</code> | 0..1,4..5,5..6,6..10,10..11 | 2..3 |  |
| <code>`a\nb`</code> | inlineCode softbreak | <code>a\nb</code> | 0..1,4..5 | 2..3 | InlineCode[0..5 content 1..4] |
| <code>中文**粗\n体**中文</code> | CJK text + strong softbreak + CJK text | <code>中文粗\n体中文</code> | 6..8,15..17 | 11..12 | Strong[6..17 content 8..15] |
| <code>**a  \nb**</code> | strong(text hardbreak text) | <code>a  \nb</code> | 0..2,7..9 | 5..6 | Strong[0..9 content 2..7] |
| <code>**a\r\nb**</code> | strong CRLF softbreak | <code>a\r\nb</code> | 0..2,6..8 | 3..5 | Strong[0..8 content 2..6] |
| <code>**a\nb\nc**</code> | strong across two softbreaks | <code>a\nb\nc</code> | 0..2,7..9 | 3..4,5..6 | Strong[0..9 content 2..7] |
| <code>**a\n\nb**</code> | blank-line boundary: two literal paragraphs | <code>**a\n\nb**</code> |  | 3..4,4..5 |  |
| <code>&gt; **a\n&gt; b**</code> | container-aware quote continuation strong (phase67 supersedes line-local fallback) | <code>&gt; a\n&gt; b</code> | 2..4,9..11 | 5..6 | Strong[2..11 content 4..9] |
