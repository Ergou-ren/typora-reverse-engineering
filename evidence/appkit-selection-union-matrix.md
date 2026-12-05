# AppKit adapter selection-union integration matrix

Machine evidence: `platform/macos-spike/Scripts/build-and-test.sh` runs `macos-spike self-test`, which executes these assertions. This is a shadow/test harness matrix; production projection and user-visible surface behavior are unchanged.

| case | adapter evidence | result |
| --- | --- | --- |
| UTF-8↔UTF-16 scalar-boundary conversion | `a中😄é\r\nx` every Unicode-scalar UTF-8 boundary roundtrips through UTF-16; at least one non-ASCII width differs | pass |
| surrogate-interior UTF-16 offset | offset inside emoji is rejected as invalid (`nil`) | pass |
| quote idle exact full logical content | UTF-8 visual envelope → UTF-16 → UTF-8 roundtrip; union `2..6,8..11`, one membership | pass |
| quote expanded caret exact full logical content | caret-state-specific expanded envelope still maps to one membership | pass |
| partial inside-content | union `4..5`, no construct membership | pass |
| crossing hidden/construct boundary | adapter status `-5`, fail-closed | pass |
| disjoint deletion ordering | ranges applied descending; residual `> > ` preserves quote markers while removing interior softbreak per phase68 decision | pass |
| reverse inverse undo | reverse-order inverse restores `> **a\n> b**` byte-exactly | pass |
| Unicode CJK container | UTF-16 roundtrip + union `2..11,13..21` | pass |
| CRLF container | union `2..7,9..12` | pass |
| production boundary | production inline-construct count remains zero | pass |

Selection-restoration contract for this phase: the adapter harness verifies canonical inverse byte restoration only. It does not activate or change the surface's visual selection restoration. Before production activation, segmented undo operations must package the same ordered inverse list with the existing native UndoManager selection snapshot metadata; the fallback remains a legal collapsed caret if pre-edit selection endpoints cannot be represented after reprojection.
