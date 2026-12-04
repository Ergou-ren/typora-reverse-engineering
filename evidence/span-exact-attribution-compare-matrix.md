# Span-by-span exact attribution compare matrix (phase142)

Purpose: close the phase141 exact-attribution residual gap without changing production behavior. Controlled DEBUG harness only; production integration and activation remain no-go.

| row | exact span fields | exact attribution effect | mismatch reporting | result |
|---|---|---|---|---|
| LF `> **a**` | exact hard-coded serialized role/visibility/canonical/visual ranges matched | quote/content/hidden-delimiter effects matched exactly; strong content UTF16 segment `2+1:bold` | expected-vs-actual serialized span dump or first span mismatch | pass |
| CRLF `> **a**\r\n` | same LF spans plus exact line-ending span `r6v0c7-9V3-5` | strong `2+1:bold`; CRLF line ending `3+2:plain` | same | pass |
| Unicode `> **你😀**` | exact canonical byte spans `4-11` and visual byte span `2-9` distinguish CJK/astral width | exact platform-normalized font attribution `2+1:bold;3+2:plain` is machine compared, exposing emoji font fallback instead of collapsing to a boolean | same | pass |

## What is now independently machine measured

- exact role, visibility, canonical start/end, visual start/end for every projection span;
- exact platform attribution segmentation over visible ranges, rather than count-only or Boolean self-certification;
- LF/CRLF/Unicode differences, including CRLF line-ending span and Unicode UTF8/UTF16 width separation;
- first mismatch carries expected and actual serialized values/positions.

## Remaining boundaries

This closes only the exact-attribution residual gap. Conditional GO remains suspended because selection invariance, stronger grapheme-interior cases, distinct post-preparation side-effect injection, actual mutation rollback proof, and controlled-transition-specific observer mediation remain open from phase141. No production call sites, release path, user-visible activation, observer suppression, or real AT support are claimed.
