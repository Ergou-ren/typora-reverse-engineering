# Block-aware structural deletion UndoManager integration matrix

Machine evidence extracted from automated custom probe after phase78 guard/trailing-boundary integration. Full runs end `ui-probe=DONE`; production projection/user-visible behavior remains unchanged. Container-crossing full logical deletion rows use block-aware structural delete; exact single-line trailing/root rows use ordinary inline deletion; partial ordinary deletion remains a non-structural control path.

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
ASSERT-PASS segmented-reset-trailing-quote
segmented-full trailing-quote result=segmented-delete canonical=>  tail ranges=1 canonical=">  tail"
ASSERT-PASS segmented-delete-residual-trailing-quote
segmented-undo trailing-quote canonical="> **a** tail" selection=0,0,none
ASSERT-PASS segmented-undo-byteexact-trailing-quote
segmented-redo trailing-quote canonical=">  tail"
ASSERT-PASS segmented-redo-byteexact-trailing-quote
ASSERT-PASS segmented-reset-trailing-list
segmented-full trailing-list result=segmented-delete canonical=-  tail ranges=1 canonical="-  tail"
ASSERT-PASS segmented-delete-residual-trailing-list
segmented-undo trailing-list canonical="- **a** tail" selection=0,0,none
ASSERT-PASS segmented-undo-byteexact-trailing-list
segmented-redo trailing-list canonical="-  tail"
ASSERT-PASS segmented-redo-byteexact-trailing-list
ASSERT-PASS segmented-reset-trailing-root
segmented-full trailing-root result=segmented-delete canonical= tail ranges=1 canonical=" tail"
ASSERT-PASS segmented-delete-residual-trailing-root
segmented-undo trailing-root canonical="**a** tail" selection=0,0,none
ASSERT-PASS segmented-undo-byteexact-trailing-root
segmented-redo trailing-root canonical=" tail"
ASSERT-PASS segmented-redo-byteexact-trailing-root
ASSERT-PASS segmented-reset-trailing-unicode
segmented-full trailing-unicode result=segmented-delete canonical=>  粗体 ranges=1 canonical=">  粗体"
ASSERT-PASS segmented-delete-residual-trailing-unicode
segmented-undo trailing-unicode canonical="> **中** 粗体" selection=0,0,none
ASSERT-PASS segmented-undo-byteexact-trailing-unicode
segmented-redo trailing-unicode canonical=">  粗体"
ASSERT-PASS segmented-redo-byteexact-trailing-unicode
ASSERT-PASS segmented-reset-trailing-crlf
segmented-full trailing-crlf result=segmented-delete canonical=>  tail
ASSERT-PASS segmented-delete-residual-trailing-crlf
segmented-undo trailing-crlf canonical="> **a** tail\r\n" selection=0,0,none
ASSERT-PASS segmented-undo-byteexact-trailing-crlf
segmented-redo trailing-crlf canonical=">  tail\r\n"
ASSERT-PASS segmented-redo-byteexact-trailing-crlf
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
