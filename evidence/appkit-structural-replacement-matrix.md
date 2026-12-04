# Structural replacement/paste UndoManager transaction matrix

Machine evidence extracted from automated custom probe for phase79. Full runs end `ui-probe=DONE`; production projection/user-visible behavior remains unchanged. Structural replacement packages disjoint deletion plus insertion as one native undo operation; paste rows use replacement-with-clipboard-bytes harness semantics without GUI pasteboard interaction.

```text
ASSERT-PASS paste-replacement-undo-restores-selection
ASSERT-PASS paste-replacement-redo-byte-exact
ASSERT-PASS paste-replacement-redo-post-caret
SCENARIO segmented-replacement-transactions
ASSERT-PASS replacement-reset-quote
replacement-full quote result=replacement canonical=> x flavor=replace canonical="> x"
ASSERT-PASS replacement-residual-quote
ASSERT-PASS replacement-post-caret-quote
replacement-undo quote canonical="> **a\n> b**" selection=4,5,forward
ASSERT-PASS replacement-undo-byteexact-quote
ASSERT-PASS replacement-undo-selection-restored-quote
replacement-redo quote canonical="> x"
ASSERT-PASS replacement-redo-byteexact-quote
ASSERT-PASS replacement-reset-list
replacement-full list result=replacement canonical=- x flavor=replace canonical="- x"
ASSERT-PASS replacement-residual-list
replacement-undo list canonical="- **a\n  b**" selection=0,0,none
ASSERT-PASS replacement-undo-byteexact-list
replacement-redo list canonical="- x"
ASSERT-PASS replacement-redo-byteexact-list
ASSERT-PASS replacement-reset-trailing-root
replacement-full trailing-root result=replacement canonical=X tail flavor=replace canonical="X tail"
ASSERT-PASS replacement-residual-trailing-root
replacement-undo trailing-root canonical="**a** tail" selection=0,0,none
ASSERT-PASS replacement-undo-byteexact-trailing-root
replacement-redo trailing-root canonical="X tail"
ASSERT-PASS replacement-redo-byteexact-trailing-root
ASSERT-PASS replacement-reset-unicode-quote
replacement-full unicode-quote result=replacement canonical=> x flavor=replace canonical="> x"
ASSERT-PASS replacement-residual-unicode-quote
replacement-undo unicode-quote canonical="> **中文\n> 粗体**" selection=0,0,none
ASSERT-PASS replacement-undo-byteexact-unicode-quote
replacement-redo unicode-quote canonical="> x"
ASSERT-PASS replacement-redo-byteexact-unicode-quote
ASSERT-PASS replacement-reset-crlf-quote
replacement-full crlf-quote result=replacement canonical=> x flavor=replace canonical="> x"
ASSERT-PASS replacement-residual-crlf-quote
replacement-undo crlf-quote canonical="> **a\r\n> b**" selection=0,0,none
ASSERT-PASS replacement-undo-byteexact-crlf-quote
replacement-redo crlf-quote canonical="> x"
ASSERT-PASS replacement-redo-byteexact-crlf-quote
ASSERT-PASS replacement-reset-partial
replacement-partial result=replacement canonical=> **x
ASSERT-PASS replacement-partial-residual
ASSERT-PASS replacement-partial-undo-selection
ASSERT-PASS replacement-partial-redo-byteexact
ASSERT-PASS replacement-reset-paste
replacement-paste result=replacement canonical=> P flavor=paste canonical="> P"
ASSERT-PASS replacement-paste-residual
ASSERT-PASS replacement-paste-undo-byteexact
ASSERT-PASS replacement-paste-redo-byteexact
ASSERT-PASS replacement-reset-crossline-guard
replacement-crossline-partial status=-6 result=replacement-rejected=-6
ASSERT-PASS replacement-crossline-partial-failclosed
ASSERT-PASS replacement-reset-mixed
replacement-mixed result=replacement=no-construct
ASSERT-PASS replacement-mixed-failclosed
```
