# Selection invariance and Unicode/grapheme boundary matrix (phase143)

Purpose: close two phase141 residual evidence gaps in the controlled DEBUG harness only. Production integration and activation remain no-go.

## Selection invariance

| row | modes | measured fields | result |
|---|---|---|---|
| LF `> **a**` | reject and fail-storage/attribution/mapping/notification | caret/forward/backward/expanded exact before-vs-after anchor UTF16, active UTF16, direction, canonical anchor/active when representable, caret canonical | pass |
| CRLF `> **a**\r\n` | same | same exact tuple; CRLF visual length included | pass |
| Unicode `> **你😀**` | same | same exact tuple across multi-byte content | pass |

The custom surface is not an `NSTextView`, so AppKit selection affinity/granularity are not meaningful native fields here. The equivalent machine-measured selection state is the exact UTF16 anchor/active pair, direction, canonical anchor/active mapping where representable, and caret canonical position. Hidden-delimiter endpoints can be canonically unrepresentable (`-1`); equality of that failure state is also compared rather than hidden.

Boundary: this proves reject/failure preparation does not disturb selection state. It does **not** prove rollback after a real mutation side effect has begun.

## Unicode/grapheme conversion boundaries

| row | canonical/visual chain | legal boundaries | interior result |
|---|---|---|---|
| astral `a😀b` | projected text exactly equals source, so canonical byte positions equal visual byte positions in this direct row | UTF8 `0,1,5,6`; UTF16 `0,1,3,4` | UTF8 `2,3,4` and UTF16 `2` fail closed |
| combining `éx` | same | UTF8 `0,3,4`; UTF16 `0,2,3` | scalar interiors UTF8 `1,2` and UTF16 `1` fail closed |
| CRLF `a\r\nb` | same | UTF8/UTF16 `0,1,3,4` | CRLF interior UTF8/UTF16 `2` fails closed |
| mixed `你😀` | same | UTF8 `0,3,7`; UTF16 `0,1,3` | UTF8 `1,2,4,5,6` and UTF16 `2` fail closed |

Every offset is machine scanned in both directions and compared against exact hard-coded valid/invalid boundary sets. Mismatch output includes expected and actual serialized scans.

## Regression/boundary status

- phase142 exact span-by-span attribution compare remains green for LF/CRLF/Unicode success rows;
- custom probe reports zero assertion failures;
- productionCallSites=0 and production behavior unchanged;
- conditional GO remains suspended because failure-after-side-effect-begins/atomic rollback and controlled-transition-specific observer mediation remain open.
