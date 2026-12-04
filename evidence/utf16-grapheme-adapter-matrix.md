# UTF-16/grapheme adapter correctness matrix (phase104)

Machine evidence from custom probe scenario `utf16-grapheme-adapter-matrix`. This audits conversion only; production editing/render/input remains unchanged.

## Conversion contract

Canonical offsets are UTF-8 byte insertion positions in canonical Markdown. Explicit-shadow visual offsets are UTF-8 byte insertion positions in projected visual text. AppKit caret/selection/accessibility indexes are UTF-16 offsets. Conversion is legal only at user-perceived grapheme cluster boundaries; scalar/UTF-8/UTF-16 surrogate interiors fail closed rather than clamp. Hidden delimiter canonical positions use the phase102 exact-or-fail-closed projection mapping before UTF-16 conversion. Reverse conversion is UTF-16 → visual UTF-8 → canonical and can additionally fail `-117` when hidden-delimiter collapse makes canonical ownership ambiguous.

## Matrix

- `row=quote-ascii-expanded canonical=4 canonicalToVisual=1:4 visualToUTF16={utf8=4 utf16=4 roundtrip=4 status=exact} visualReverse=1:4`
- `row=quote-cjk-expanded canonical=4 canonicalToVisual=1:4 visualToUTF16={utf8=4 utf16=4 roundtrip=4 status=exact} visualReverse=1:4`
- `row=quote-combining-expanded canonical=4 canonicalToVisual=1:4 visualToUTF16={utf8=4 utf16=4 roundtrip=4 status=exact} visualReverse=1:4`
- `row=quote-astral-expanded canonical=4 canonicalToVisual=1:4 visualToUTF16={utf8=4 utf16=4 roundtrip=4 status=exact} visualReverse=1:4`
- `row=quote-crlf-expanded canonical=4 canonicalToVisual=1:4 visualToUTF16={utf8=4 utf16=4 roundtrip=4 status=exact} visualReverse=1:4`
- `row=quote-hidden-idle canonical=4 canonicalToVisual=1:2 visualToUTF16={utf8=2 utf16=2 roundtrip=2 status=exact} visualReverse=-117:0`
- `direct-ascii text=ab utf8=1 utf16=1 roundtrip=1 status=exact utf16=1 utf8=1 status=exact`
- `direct-cjk text=中x utf8=3 utf16=1 roundtrip=3 status=exact utf16=1 utf8=3 status=exact`
- `direct-combining-valid text=e\u{301}x utf8=3 utf16=2 roundtrip=3 status=exact`
- `direct-combining-interior text=e\u{301}x utf8=1 status=fail-grapheme-interior`
- `direct-astral-valid text=😄x utf8=4 utf16=2 roundtrip=4 status=exact utf16=2 utf8=4 status=exact`
- `direct-astral-utf8-interior text=😄x utf8=2 status=fail-grapheme-interior`
- `direct-astral-utf16-interior text=😄x utf16=1 status=fail-grapheme-interior`
- `direct-crlf-interior text=a\r\nb utf8=2 status=fail-grapheme-interior`
- `accessibility-indexing selectedRangeUsesAppKitUTF16=yes selected=0,0 lineForIndexInput=UTF16 line0=0 realATEvidence=missing`

## Illegal-boundary evidence

Combining-mark interior UTF-8 offsets, astral UTF-8 interiors, UTF-16 surrogate interiors, and CRLF cluster interiors all fail as `fail-grapheme-interior`. Hidden idle canonical content maps forward (`canonical4 -> visual2`) and converts to UTF-16 exactly, but reverse visual-to-canonical fails `-117` because delimiter collapse is ambiguous.

## Accessibility indexing evidence

`accessibilitySelectedTextRange` uses AppKit `NSRange` UTF-16 indexing and `accessibilityLine(for:)` accepts UTF-16 indexes. This is implementation/API evidence only; real assistive-technology invocation evidence remains missing.
