# Segmented inline ownership matrix

Product decision for this shadow model: exact full visible logical-content selection owns hidden delimiters and interior softbreak bytes, but container markers are structural holes and are preserved. Non-exact literal/crossing selections keep the existing fail-closed ownership rules until a mode-aware editing ABI exists.

| source | selection | canonical ownership ranges | marker holes | line-ending ranges | delete residual | inverse restored |
| --- | --- | --- | --- | --- | --- | --- |
| <code>&gt; **a\n&gt; b**</code> | quote full logical content | 2..6,8..11 | 6..8 | 5..6 | <code>&gt; &gt; </code> | true |
| <code>&gt; &gt; **a\n&gt; &gt; b**</code> | nested quote full logical content | 4..8,12..15 | 8..10,10..12 | 7..8 | <code>&gt; &gt; &gt; &gt; </code> | true |
| <code>- **a\n  b**</code> | list full logical content | 2..6,8..11 | 6..8 | 5..6 | <code>-   </code> | true |
| <code>&gt; **a\nb**</code> | lazy quote full logical content | 2..9 |  | 5..6 | <code>&gt; </code> | true |
| <code>&gt; **a\r\n&gt; b**</code> | CRLF quote full logical content | 2..7,9..12 | 7..9 | 5..7 | <code>&gt; &gt; </code> | true |
| <code>&gt; **a\n&gt; b**</code> | quote partial inside first line | `Ok([(4, 5)])` | n/a | n/a | not applied | n/a |
| <code>&gt; **a\n&gt; b**</code> | quote crossing visible marker/content boundary | `Err(CrossesHiddenOwnership)` | n/a | n/a | not applied | n/a |
