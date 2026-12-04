# Block-aware structural deletion UndoManager integration matrix

Machine evidence extracted from automated custom probe after phase76 integration. Full runs end `ui-probe=DONE`; production projection/user-visible behavior remains unchanged. Full logical deletion rows now use the shadow-only block-aware structural delete route; partial ordinary deletion remains the non-structural control path.

```text
SCENARIO segmented-shadow-undomanager-packaging
ASSERT-PASS segmented-reset-quote
segmented-full quote result=segmented-delete canonical=>  ranges=1 canonical="> "
ASSERT-PASS segmented-delete-residual-quote
segmented-undo quote canonical="> **a\n> b**" selection=4,5,forward
ASSERT-PASS segmented-undo-byteexact-quote
ASSERT-PASS segmented-delete-fallback-collapsed-caret-quote
ASSERT-PASS segmented-undo-selection-restored-quote
segmented-redo quote canonical="> "
ASSERT-PASS segmented-redo-byteexact-quote
ASSERT-PASS segmented-reset-nested-quote
segmented-full nested-quote result=segmented-delete canonical=> >  ranges=1 canonical="> > "
ASSERT-PASS segmented-delete-residual-nested-quote
segmented-undo nested-quote canonical="> > **a\n> > b**" selection=0,0,none
ASSERT-PASS segmented-undo-byteexact-nested-quote
segmented-redo nested-quote canonical="> > "
ASSERT-PASS segmented-redo-byteexact-nested-quote
ASSERT-PASS segmented-reset-list
segmented-full list result=segmented-delete canonical=-  ranges=1 canonical="- "
ASSERT-PASS segmented-delete-residual-list
segmented-undo list canonical="- **a\n  b**" selection=0,0,none
ASSERT-PASS segmented-undo-byteexact-list
segmented-redo list canonical="- "
ASSERT-PASS segmented-redo-byteexact-list
ASSERT-PASS segmented-reset-lazy-quote
segmented-full lazy-quote result=segmented-delete canonical=>  ranges=1 canonical="> "
ASSERT-PASS segmented-delete-residual-lazy-quote
segmented-undo lazy-quote canonical="> **a\nb**" selection=0,0,none
ASSERT-PASS segmented-undo-byteexact-lazy-quote
segmented-redo lazy-quote canonical="> "
ASSERT-PASS segmented-redo-byteexact-lazy-quote
ASSERT-PASS segmented-reset-crlf-quote
segmented-full crlf-quote result=segmented-delete canonical=>  ranges=1 canonical="> "
ASSERT-PASS segmented-delete-residual-crlf-quote
segmented-undo crlf-quote canonical="> **a\r\n> b**" selection=0,0,none
ASSERT-PASS segmented-undo-byteexact-crlf-quote
segmented-redo crlf-quote canonical="> "
ASSERT-PASS segmented-redo-byteexact-crlf-quote
ASSERT-PASS segmented-reset-unicode-quote
segmented-full unicode-quote result=segmented-delete canonical=>  ranges=1 canonical="> "
ASSERT-PASS segmented-delete-residual-unicode-quote
segmented-undo unicode-quote canonical="> **中文\n> 粗体**" selection=0,0,none
ASSERT-PASS segmented-undo-byteexact-unicode-quote
segmented-redo unicode-quote canonical="> "
ASSERT-PASS segmented-redo-byteexact-unicode-quote
SCENARIO segmented-structural-fail-closed
ASSERT-PASS segmented-reset-partial-planner
segmented-structural-status partial=-6
ASSERT-PASS segmented-structural-partial-fail-closed
ASSERT-PASS segmented-reset-failclosed-trailing-sibling
segmented-structural-status trailing-sibling=-6
ASSERT-PASS segmented-structural-failclosed-trailing-sibling
ASSERT-PASS segmented-reset-failclosed-mixed-quote-list
segmented-structural-status mixed-quote-list=0
ASSERT-PASS segmented-structural-failclosed-mixed-quote-list
ASSERT-PASS segmented-reset-failclosed-mixed-list-quote
segmented-structural-status mixed-list-quote=0
ASSERT-PASS segmented-structural-failclosed-mixed-list-quote
ASSERT-PASS segmented-reset-partial
segmented-partial result=segmented-delete canonical=> **
ASSERT-PASS segmented-partial-delete-residual
ASSERT-PASS segmented-partial-undo-byteexact
segmented-partial-undo canonical="> **a\n> b**" selection=4,5,forward
ASSERT-PASS segmented-partial-redo-byteexact
segmented-event=custom-segmented-undo-register action=segmented-partial-delete edits=1 undoCaret=5 redoCaret=4
segmented-event=custom-segmented-delete ranges=4..5 partial=true structural=false
segmented-event=custom-segmented-undo-apply action=segmented-partial-delete edits=1 targetCaret=5
segmented-event=custom-segmented-undo-register action=segmented-partial-delete edits=1 undoCaret=5 redoCaret=4
segmented-event=custom-segmented-undo-apply action=segmented-partial-delete edits=1 targetCaret=4
segmented-event=custom-segmented-undo-register action=segmented-partial-delete edits=1 undoCaret=5 redoCaret=4
```
