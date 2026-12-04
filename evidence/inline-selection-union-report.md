# Selection-union FFI matrix

Union records are flattened fixed-size records: kind 5 disjoint canonical union, kind 6 construct membership. Idle full rows also roundtrip deletion/inverse through the segmented harness.

| source | selection/case | union canonical ranges | memberships | inverse exact |
| --- | --- | --- | ---: | --- |
| <code>&gt; **a\n&gt; b**</code> | quote idle full | 2..6,8..11 | 1 | true |
| <code>&gt; &gt; **a\n&gt; &gt; b**</code> | nested quote idle full | 4..8,12..15 | 1 | true |
| <code>- **a\n  b**</code> | list idle full | 2..6,8..11 | 1 | true |
| <code>&gt; **a\nb**</code> | lazy quote idle full | 2..9 | 1 | true |
| <code>&gt; **a\r\n&gt; b**</code> | CRLF quote idle full | 2..7,9..12 | 1 | true |
| <code>&gt; **中文\n&gt; 粗体**</code> | Unicode quote idle full | 2..11,13..21 | 1 | true |
| <code>&gt; **a\n&gt; b**</code> | quote expanded full | 2..6,8..11 | 1 | true |
| <code>&gt; **a\n&gt; b**</code> | partial inside content | 4..5 | 0 | n/a |
| <code>&gt; **a\n&gt; b**</code> | crossing / invalid errors | crossing=-5 invalid=-2 | 0 | n/a |
