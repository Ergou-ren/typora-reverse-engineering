# ABI v3 segmented ownership serialization matrix

Record format: `construct_index:start..end`. Kind 1 ownership, kind 2 content, kind 3 container-marker hole, kind 4 line ending. Production `CoreInlineConstruct` count remains zero because production projection is unchanged; these are explicit-shadow harness records.

| source | case | production sidecar count | shadow range count | undersized write | exact write | ownership ranges | classified ranges |
| --- | --- | ---: | ---: | ---: | ---: | --- | --- |
| <code>&gt; **a\n&gt; b**</code> | quote | 0 | 6 | -4 | 6 | 0:2..6,0:8..11 | holes=0:6..8 lineEndings=0:5..6 content=0:4..6,0:8..9 |
| <code>&gt; &gt; **a\n&gt; &gt; b**</code> | nested quote | 0 | 7 | -4 | 7 | 0:4..8,0:12..15 | holes=0:8..10,0:10..12 lineEndings=0:7..8 content=0:6..8,0:12..13 |
| <code>- **a\n  b**</code> | list | 0 | 6 | -4 | 6 | 0:2..6,0:8..11 | holes=0:6..8 lineEndings=0:5..6 content=0:4..6,0:8..9 |
| <code>&gt; **a\nb**</code> | lazy quote | 0 | 3 | -4 | 3 | 0:2..9 | holes= lineEndings=0:5..6 content=0:4..7 |
| <code>&gt; **a\r\n&gt; b**</code> | CRLF quote | 0 | 6 | -4 | 6 | 0:2..7,0:9..12 | holes=0:7..9 lineEndings=0:5..7 content=0:4..7,0:9..10 |
