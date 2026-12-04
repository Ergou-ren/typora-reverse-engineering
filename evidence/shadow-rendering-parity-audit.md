# Shadow rendering parity audit matrix

Machine evidence comparing explicit-shadow projected text with custom surface visual text, rendered storage, accessibility text, caret/hit geometry, selection geometry, and accessibility ranges. This is audit/prototype evidence only; production projection and user-visible behavior remain unchanged.

Classification summary:
- plain Unicode/CRLF baseline: shadow/surface/storage/accessibility text agree.
- quote/list container-crossing strong idle mismatch: real blocker. Shadow hides delimiters but production surface does not recognize the construct and still renders/exposes `**`.
- expanded quote textual equality: harness artifact/false positive. Bytes match only because production never hid the delimiters; this is not semantic rendering parity.
- combining-mark zero-width caret repetition: expected rendering behavior.
- line-ending hit positions: boundary artifact of caret rectangles/hit testing at line wraps/end-of-line, requiring a defined activation oracle.
- storage/accessibility coordinates: internally consistent with surface storage, but they inherit the production/shadow semantic mismatch.

```text
SCENARIO shadow-rendering-parity-audit
ASSERT-PASS parity-reset-plain-unicode
parity-idle plain-unicode shadow="plain 中文 😄 é\r\nnext" surface="plain 中文 😄 é\r\nnext" storage="plain 中文 😄 é\r\nnext" accessibility="plain 中文 😄 é\r\nnext" shadowEqualsSurface=true surfaceEqualsStorage=true storageEqualsAccessibility=true shadowUTF8=27 surfaceUTF8=27 surfaceUTF16=20 surfaceScalars=19
parity-geometry plain-unicode boundaries=20 finite=true entries=0@4,4hit0;1@12,4hit1;2@20,4hit2;3@28,4hit3;4@36,4hit4;5@44,4hit5;6@52,4hit6;7@65,4hit7;8@78,4hit8;9@86,4hit9;11@105,4hit11;12@113,4hit12;13@113,4hit12;14@121,4hit14;15@576,4hit14;16@4,20hit16;17@12,20hit17;18@20,20hit18;19@28,20hit19;20@36,20hit19
ASSERT-PASS parity-storage-accessibility-plain-unicode
ASSERT-PASS parity-idle-shadow-plain-unicode
ASSERT-PASS parity-geometry-finite-plain-unicode
ASSERT-PASS parity-reset-quote-strong
parity-idle quote-strong shadow="> a\n> b" surface="> **a\n> b**" storage="> **a\n> b**" accessibility="> **a\n> b**" shadowEqualsSurface=false surfaceEqualsStorage=true storageEqualsAccessibility=true shadowUTF8=7 surfaceUTF8=11 surfaceUTF16=11 surfaceScalars=11
parity-geometry quote-strong boundaries=12 finite=true entries=0@4,4hit0;1@12,4hit1;2@20,4hit2;3@28,4hit3;4@36,4hit4;5@44,4hit5;6@4,20hit6;7@12,20hit7;8@20,20hit8;9@28,20hit9;10@36,20hit10;11@44,20hit10
ASSERT-PASS parity-storage-accessibility-quote-strong
ASSERT-PASS parity-idle-shadow-quote-strong
ASSERT-PASS parity-geometry-finite-quote-strong
ASSERT-PASS parity-reset-unicode-quote
parity-idle unicode-quote shadow="> 中文\n> 粗体" surface="> **中文\n> 粗体**" storage="> **中文\n> 粗体**" accessibility="> **中文\n> 粗体**" shadowEqualsSurface=false surfaceEqualsStorage=true storageEqualsAccessibility=true shadowUTF8=17 surfaceUTF8=21 surfaceUTF16=13 surfaceScalars=13
parity-geometry unicode-quote boundaries=14 finite=true entries=0@4,4hit0;1@12,4hit1;2@20,4hit2;3@28,4hit3;4@36,4hit4;5@49,4hit5;6@61,4hit6;7@4,20hit7;8@12,20hit8;9@20,20hit9;10@32,20hit10;11@45,20hit11;12@53,20hit12;13@61,20hit12
ASSERT-PASS parity-storage-accessibility-unicode-quote
ASSERT-PASS parity-idle-shadow-unicode-quote
ASSERT-PASS parity-geometry-finite-unicode-quote
ASSERT-PASS parity-reset-crlf-quote
parity-idle crlf-quote shadow="> a\r\n> b" surface="> **a\r\n> b**" storage="> **a\r\n> b**" accessibility="> **a\r\n> b**" shadowEqualsSurface=false surfaceEqualsStorage=true storageEqualsAccessibility=true shadowUTF8=8 surfaceUTF8=12 surfaceUTF16=12 surfaceScalars=12
parity-geometry crlf-quote boundaries=13 finite=true entries=0@4,4hit0;1@12,4hit1;2@20,4hit2;3@28,4hit3;4@36,4hit4;5@44,4hit5;6@576,4hit5;7@4,20hit7;8@12,20hit8;9@20,20hit9;10@28,20hit10;11@36,20hit11;12@44,20hit11
ASSERT-PASS parity-storage-accessibility-crlf-quote
ASSERT-PASS parity-idle-shadow-crlf-quote
ASSERT-PASS parity-geometry-finite-crlf-quote
ASSERT-PASS parity-reset-expanded
parity-expanded quote-strong shadow="> **a\n> b**" surface="> **a\n> b**" storage="> **a\n> b**" accessibility="> **a\n> b**" shadowEqualsSurface=true surfaceEqualsStorage=true storageEqualsAccessibility=true shadowUTF8=11 surfaceUTF8=11 surfaceUTF16=11 surfaceScalars=11
ASSERT-PASS parity-expanded-storage-accessibility
ASSERT-PASS parity-expanded-textual-equality-false-positive
parity-expanded-selection range=4-5 rects=[36,4,8,16] storageLength=11 role=AXTextArea chars=11 selected="a" selectedRange=4-5 insertionLine=0 line0=0-6 visibleRange=10-11 badLine=9223372036854775807 badAttributed=nil
ASSERT-PASS parity-expanded-selection-geometry
ASSERT-PASS parity-expanded-accessibility-range
parity-classification idle-mismatch=real-blocker expanded-text-equality=harness-artifact/false-positive storage-accessibility=consistent line-ending-hit=boundary-artifact combining-zero-width=expected
```
