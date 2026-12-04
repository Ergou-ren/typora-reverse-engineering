# UndoManager segmented inverse packaging matrix

Machine evidence extracted from automated custom probe; full run ended `ui-probe=DONE`. Production projection/user-visible behavior unchanged; this uses explicit-shadow selection union driving a custom-surface UndoManager shadow operation.

```text
SCENARIO segmented-shadow-undomanager-packaging
ASSERT-PASS segmented-reset-quote
segmented-full quote result=segmented-delete canonical=> >  ranges=2 canonical="> > "
ASSERT-PASS segmented-delete-residual-quote
segmented-undo quote canonical="> **a\n> b**" selection=4,5,forward
ASSERT-PASS segmented-undo-byteexact-quote
ASSERT-PASS segmented-undo-selection-restored-quote
segmented-redo quote canonical="> > "
ASSERT-PASS segmented-redo-byteexact-quote
ASSERT-PASS segmented-reset-nested-quote
segmented-full nested-quote result=segmented-delete canonical=> > > >  ranges=2 canonical="> > > > "
ASSERT-PASS segmented-delete-residual-nested-quote
segmented-undo nested-quote canonical="> > **a\n> > b**" selection=0,0,none
ASSERT-PASS segmented-undo-byteexact-nested-quote
segmented-redo nested-quote canonical="> > > > "
ASSERT-PASS segmented-redo-byteexact-nested-quote
ASSERT-PASS segmented-reset-list
segmented-full list result=segmented-delete canonical=-    ranges=2 canonical="-   "
ASSERT-PASS segmented-delete-residual-list
segmented-undo list canonical="- **a\n  b**" selection=0,0,none
ASSERT-PASS segmented-undo-byteexact-list
segmented-redo list canonical="-   "
ASSERT-PASS segmented-redo-byteexact-list
ASSERT-PASS segmented-reset-lazy-quote
segmented-full lazy-quote result=segmented-delete canonical=>  ranges=1 canonical="> "
ASSERT-PASS segmented-delete-residual-lazy-quote
segmented-undo lazy-quote canonical="> **a\nb**" selection=0,0,none
ASSERT-PASS segmented-undo-byteexact-lazy-quote
segmented-redo lazy-quote canonical="> "
ASSERT-PASS segmented-redo-byteexact-lazy-quote
ASSERT-PASS segmented-reset-crlf-quote
segmented-full crlf-quote result=segmented-delete canonical=> >  ranges=2 canonical="> > "
ASSERT-PASS segmented-delete-residual-crlf-quote
segmented-undo crlf-quote canonical="> **a\r\n> b**" selection=0,0,none
ASSERT-PASS segmented-undo-byteexact-crlf-quote
segmented-redo crlf-quote canonical="> > "
ASSERT-PASS segmented-redo-byteexact-crlf-quote
ASSERT-PASS segmented-reset-unicode-quote
segmented-full unicode-quote result=segmented-delete canonical=> >  ranges=2 canonical="> > "
ASSERT-PASS segmented-delete-residual-unicode-quote
segmented-undo unicode-quote canonical="> **中文\n> 粗体**" selection=0,0,none
ASSERT-PASS segmented-undo-byteexact-unicode-quote
segmented-redo unicode-quote canonical="> > "
ASSERT-PASS segmented-redo-byteexact-unicode-quote
ASSERT-PASS segmented-reset-partial
segmented-partial result=segmented-delete canonical=> **
ASSERT-PASS segmented-partial-delete-residual
ASSERT-PASS segmented-partial-undo-byteexact
segmented-partial-undo canonical="> **a\n> b**" selection=4,5,forward
ASSERT-PASS segmented-partial-redo-byteexact
segmented-event=custom-segmented-undo-register action=segmented-partial-delete edits=1 undoCaret=5 redoCaret=4
segmented-event=custom-segmented-delete ranges=4..5 partial=true
segmented-event=custom-segmented-undo-apply action=segmented-partial-delete edits=1 targetCaret=5
segmented-event=custom-segmented-undo-register action=segmented-partial-delete edits=1 undoCaret=5 redoCaret=4
segmented-event=custom-segmented-undo-apply action=segmented-partial-delete edits=1 targetCaret=4
segmented-event=custom-segmented-undo-register action=segmented-partial-delete edits=1 undoCaret=5 redoCaret=4
```
