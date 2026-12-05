# Selection restoration/fallback shadow matrix

Machine evidence extracted from the automated custom probe for phase80. Every row uses an explicitly assigned nonzero canonical-backed pre-edit selection rather than fixture default `0,0,none`. Post-edit structural rewrite selections are explicit legal collapsed carets; undo restores exact endpoint/direction when representable; redo verifies post-selection restoration rather than only canonical bytes.

Taxonomy:
- exact-representable restore: canonical anchor/active/direction survive the inverse edit and map exactly back to the visual projection.
- nearby canonical boundary fallback: `nearestVisualMapping` clamps a disappeared endpoint to a nearby canonical boundary and records `custom-undo-selection-clamped`.
- legal collapsed fallback: endpoints cannot represent a meaningful range after deletion/replacement/container rewrite, so the post-edit snapshot is an explicit collapsed caret at the deletion/insertion boundary.

```text
ASSERT-PASS typing-abc-undo-restores-pre-caret
ASSERT-PASS typing-abc-redo-restores-post-caret
ASSERT-PASS typing-unicode-undo-restores-pre-caret
ASSERT-PASS typing-unicode-redo-restores-post-caret
ASSERT-PASS backward-delete-undo-restores-selection-direction
ASSERT-PASS paste-replacement-undo-restores-selection
ASSERT-PASS hidden-strong-undo-restores-forward-selection
ASSERT-PASS table-delimiter-undo-restores-table-bytes
ASSERT-PASS segmented-undo-selection-restored-quote
ASSERT-PASS replacement-undo-selection-restored-quote
SCENARIO selection-restoration-fallback-matrix
ASSERT-PASS restore-reset-delete-quote-forward
restore-forward delete-quote-forward op=delete expanded=false result=segmented-delete canonical=>  ranges=1 canonical="> " post=2,2,none
ASSERT-PASS restore-forward-byteexact-delete-quote-forward
ASSERT-PASS restore-forward-collapsed-legal-caret-delete-quote-forward
restore-undo delete-quote-forward canonical="> **a\n> b**" selection=4,5,forward
ASSERT-PASS restore-undo-byteexact-delete-quote-forward
ASSERT-PASS restore-undo-exact-selection-delete-quote-forward
restore-redo delete-quote-forward canonical="> " selection=2,2,none
ASSERT-PASS restore-redo-byteexact-delete-quote-forward
ASSERT-PASS restore-redo-collapsed-legal-caret-delete-quote-forward
ASSERT-PASS restore-reset-delete-quote-backward
restore-forward delete-quote-backward op=delete expanded=false result=segmented-delete canonical=>  ranges=1 canonical="> " post=2,2,none
ASSERT-PASS restore-forward-byteexact-delete-quote-backward
ASSERT-PASS restore-forward-collapsed-legal-caret-delete-quote-backward
restore-undo delete-quote-backward canonical="> **a\n> b**" selection=5,4,backward
ASSERT-PASS restore-undo-byteexact-delete-quote-backward
ASSERT-PASS restore-undo-exact-selection-delete-quote-backward
restore-redo delete-quote-backward canonical="> " selection=2,2,none
ASSERT-PASS restore-redo-byteexact-delete-quote-backward
ASSERT-PASS restore-redo-collapsed-legal-caret-delete-quote-backward
ASSERT-PASS restore-reset-replace-quote-forward
restore-forward replace-quote-forward op=replace expanded=false result=replacement canonical=> x flavor=replace canonical="> x" post=3,3,none
ASSERT-PASS restore-forward-byteexact-replace-quote-forward
ASSERT-PASS restore-forward-collapsed-legal-caret-replace-quote-forward
restore-undo replace-quote-forward canonical="> **a\n> b**" selection=4,5,forward
ASSERT-PASS restore-undo-byteexact-replace-quote-forward
ASSERT-PASS restore-undo-exact-selection-replace-quote-forward
restore-redo replace-quote-forward canonical="> x" selection=3,3,none
ASSERT-PASS restore-redo-byteexact-replace-quote-forward
ASSERT-PASS restore-redo-collapsed-legal-caret-replace-quote-forward
ASSERT-PASS restore-reset-paste-quote-backward
restore-forward paste-quote-backward op=paste expanded=false result=replacement canonical=> P flavor=paste canonical="> P" post=3,3,none
ASSERT-PASS restore-forward-byteexact-paste-quote-backward
ASSERT-PASS restore-forward-collapsed-legal-caret-paste-quote-backward
restore-undo paste-quote-backward canonical="> **a\n> b**" selection=5,4,backward
ASSERT-PASS restore-undo-byteexact-paste-quote-backward
ASSERT-PASS restore-undo-exact-selection-paste-quote-backward
restore-redo paste-quote-backward canonical="> P" selection=3,3,none
ASSERT-PASS restore-redo-byteexact-paste-quote-backward
ASSERT-PASS restore-redo-collapsed-legal-caret-paste-quote-backward
ASSERT-PASS restore-reset-delete-nested-forward
restore-forward delete-nested-forward op=delete expanded=false result=segmented-delete canonical=> >  ranges=1 canonical="> > " post=4,4,none
ASSERT-PASS restore-forward-byteexact-delete-nested-forward
ASSERT-PASS restore-forward-collapsed-legal-caret-delete-nested-forward
restore-undo delete-nested-forward canonical="> > **a\n> > b**" selection=4,5,forward
ASSERT-PASS restore-undo-byteexact-delete-nested-forward
ASSERT-PASS restore-undo-exact-selection-delete-nested-forward
restore-redo delete-nested-forward canonical="> > " selection=4,4,none
ASSERT-PASS restore-redo-byteexact-delete-nested-forward
ASSERT-PASS restore-redo-collapsed-legal-caret-delete-nested-forward
ASSERT-PASS restore-reset-delete-list-forward
restore-forward delete-list-forward op=delete expanded=false result=segmented-delete canonical=-  ranges=1 canonical="- " post=2,2,none
ASSERT-PASS restore-forward-byteexact-delete-list-forward
ASSERT-PASS restore-forward-collapsed-legal-caret-delete-list-forward
restore-undo delete-list-forward canonical="- **a\n  b**" selection=2,3,forward
ASSERT-PASS restore-undo-byteexact-delete-list-forward
ASSERT-PASS restore-undo-exact-selection-delete-list-forward
restore-redo delete-list-forward canonical="- " selection=2,2,none
ASSERT-PASS restore-redo-byteexact-delete-list-forward
ASSERT-PASS restore-redo-collapsed-legal-caret-delete-list-forward
ASSERT-PASS restore-reset-delete-lazy-forward
restore-forward delete-lazy-forward op=delete expanded=false result=segmented-delete canonical=>  ranges=1 canonical="> " post=2,2,none
ASSERT-PASS restore-forward-byteexact-delete-lazy-forward
ASSERT-PASS restore-forward-collapsed-legal-caret-delete-lazy-forward
restore-undo delete-lazy-forward canonical="> **a\nb**" selection=2,3,forward
ASSERT-PASS restore-undo-byteexact-delete-lazy-forward
ASSERT-PASS restore-undo-exact-selection-delete-lazy-forward
restore-redo delete-lazy-forward canonical="> " selection=2,2,none
ASSERT-PASS restore-redo-byteexact-delete-lazy-forward
ASSERT-PASS restore-redo-collapsed-legal-caret-delete-lazy-forward
ASSERT-PASS restore-reset-delete-crlf-forward
restore-forward delete-crlf-forward op=delete expanded=false result=segmented-delete canonical=>  ranges=1 canonical="> " post=2,2,none
ASSERT-PASS restore-forward-byteexact-delete-crlf-forward
ASSERT-PASS restore-forward-collapsed-legal-caret-delete-crlf-forward
restore-undo delete-crlf-forward canonical="> **a\r\n> b**" selection=2,3,forward
ASSERT-PASS restore-undo-byteexact-delete-crlf-forward
ASSERT-PASS restore-undo-exact-selection-delete-crlf-forward
restore-redo delete-crlf-forward canonical="> " selection=2,2,none
ASSERT-PASS restore-redo-byteexact-delete-crlf-forward
ASSERT-PASS restore-redo-collapsed-legal-caret-delete-crlf-forward
ASSERT-PASS restore-reset-delete-unicode-forward
restore-forward delete-unicode-forward op=delete expanded=false result=segmented-delete canonical=>  ranges=1 canonical="> " post=2,2,none
ASSERT-PASS restore-forward-byteexact-delete-unicode-forward
ASSERT-PASS restore-forward-collapsed-legal-caret-delete-unicode-forward
restore-undo delete-unicode-forward canonical="> **中文\n> 粗体**" selection=2,3,forward
ASSERT-PASS restore-undo-byteexact-delete-unicode-forward
ASSERT-PASS restore-undo-exact-selection-delete-unicode-forward
restore-redo delete-unicode-forward canonical="> " selection=2,2,none
ASSERT-PASS restore-redo-byteexact-delete-unicode-forward
ASSERT-PASS restore-redo-collapsed-legal-caret-delete-unicode-forward
ASSERT-PASS restore-reset-delete-partial-forward
restore-forward delete-partial-forward op=delete expanded=false result=segmented-delete canonical=> **
ASSERT-PASS restore-forward-byteexact-delete-partial-forward
ASSERT-PASS restore-forward-collapsed-legal-caret-delete-partial-forward
restore-undo delete-partial-forward canonical="> **a\n> b**" selection=4,5,forward
ASSERT-PASS restore-undo-byteexact-delete-partial-forward
ASSERT-PASS restore-undo-exact-selection-delete-partial-forward
restore-redo delete-partial-forward canonical="> **\n> b**" selection=4,4,none
ASSERT-PASS restore-redo-byteexact-delete-partial-forward
ASSERT-PASS restore-redo-collapsed-legal-caret-delete-partial-forward
ASSERT-PASS restore-reset-replace-partial-backward
restore-forward replace-partial-backward op=replace expanded=false result=replacement canonical=> **x
ASSERT-PASS restore-forward-byteexact-replace-partial-backward
ASSERT-PASS restore-forward-collapsed-legal-caret-replace-partial-backward
restore-undo replace-partial-backward canonical="> **a\n> b**" selection=5,4,backward
ASSERT-PASS restore-undo-byteexact-replace-partial-backward
ASSERT-PASS restore-undo-exact-selection-replace-partial-backward
restore-redo replace-partial-backward canonical="> **x\n> b**" selection=5,5,none
ASSERT-PASS restore-redo-byteexact-replace-partial-backward
ASSERT-PASS restore-redo-collapsed-legal-caret-replace-partial-backward
ASSERT-PASS restore-reset-delete-quote-expanded
restore-forward delete-quote-expanded op=delete expanded=true result=segmented-delete canonical=>  ranges=1 canonical="> " post=2,2,none
ASSERT-PASS restore-forward-byteexact-delete-quote-expanded
ASSERT-PASS restore-forward-collapsed-legal-caret-delete-quote-expanded
restore-undo delete-quote-expanded canonical="> **a\n> b**" selection=5,9,forward
ASSERT-PASS restore-undo-byteexact-delete-quote-expanded
ASSERT-PASS restore-undo-exact-selection-delete-quote-expanded
restore-redo delete-quote-expanded canonical="> " selection=2,2,none
ASSERT-PASS restore-redo-byteexact-delete-quote-expanded
ASSERT-PASS restore-redo-collapsed-legal-caret-delete-quote-expanded
ASSERT-PASS restore-reset-replace-quote-expanded
restore-forward replace-quote-expanded op=replace expanded=true result=replacement canonical=> x flavor=replace canonical="> x" post=3,3,none
ASSERT-PASS restore-forward-byteexact-replace-quote-expanded
ASSERT-PASS restore-forward-collapsed-legal-caret-replace-quote-expanded
restore-undo replace-quote-expanded canonical="> **a\n> b**" selection=5,9,forward
ASSERT-PASS restore-undo-byteexact-replace-quote-expanded
ASSERT-PASS restore-undo-exact-selection-replace-quote-expanded
restore-redo replace-quote-expanded canonical="> x" selection=3,3,none
ASSERT-PASS restore-redo-byteexact-replace-quote-expanded
ASSERT-PASS restore-redo-collapsed-legal-caret-replace-quote-expanded
ASSERT-PASS restore-reset-paste-quote-expanded
restore-forward paste-quote-expanded op=paste expanded=true result=replacement canonical=> P flavor=paste canonical="> P" post=3,3,none
ASSERT-PASS restore-forward-byteexact-paste-quote-expanded
ASSERT-PASS restore-forward-collapsed-legal-caret-paste-quote-expanded
restore-undo paste-quote-expanded canonical="> **a\n> b**" selection=5,9,forward
ASSERT-PASS restore-undo-byteexact-paste-quote-expanded
ASSERT-PASS restore-undo-exact-selection-paste-quote-expanded
restore-redo paste-quote-expanded canonical="> P" selection=3,3,none
ASSERT-PASS restore-redo-byteexact-paste-quote-expanded
ASSERT-PASS restore-redo-collapsed-legal-caret-paste-quote-expanded
```
