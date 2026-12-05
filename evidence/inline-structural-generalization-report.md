# Structural deletion generalization decision matrix

Observed rows use the current shadow selection/planner implementation. Byte residuals are diagnostic only; byte-exact inverse is already known and is not treated as structural correctness.

| case | selection | source | observed ownership | diagnostic byte residual | residual parse state | current planner/selection state |
| --- | --- | --- | --- | --- | --- | --- |
| trailing sibling quote | exact full single-line construct | <code>&gt; **a** tail</code> | 2..7 | <code>&gt;  tail</code> | blocks[Quote/d0L0-0] containers[Quote/d0@0..7] | planner=`Some(Err(NonSpanningConstruct))` |
| trailing sibling quote | one visual byte beyond exact content | <code>&gt; **a** tail</code> | 2..8 | <code>&gt; tail</code> | blocks[Quote/d0L0-0] containers[Quote/d0@0..6] | planner=`Some(Err(NonSpanningConstruct))` |
| trailing sibling list | exact full single-line construct | <code>- **a** tail</code> | 2..7 | <code>-  tail</code> | blocks[UnorderedListItem/d0L0-0] containers[UnorderedList/d0@0..7] | planner=`Some(Err(NonSpanningConstruct))` |
| trailing sibling list | one visual byte beyond exact content | <code>- **a** tail</code> | 2..8 | <code>- tail</code> | blocks[UnorderedListItem/d0L0-0] containers[UnorderedList/d0@0..6] | planner=`Some(Err(NonSpanningConstruct))` |
| trailing sibling root | exact full single-line construct | <code>**a** tail</code> | 0..5 | <code> tail</code> | blocks[Paragraph/d0L0-0] containers[] | planner=`Some(Err(NoOwningContainer))` |
| trailing sibling root | one visual byte beyond exact content | <code>**a** tail</code> | 0..6 | <code>tail</code> | blocks[Paragraph/d0L0-0] containers[] | planner=`Some(Err(NoOwningContainer))` |
| trailing sibling Unicode | exact full single-line construct | <code>&gt; **中** 粗体</code> | 2..9 | <code>&gt;  粗体</code> | blocks[Quote/d0L0-0] containers[Quote/d0@0..9] | planner=`Some(Err(NonSpanningConstruct))` |
| trailing sibling Unicode | one visual byte beyond exact content | <code>&gt; **中** 粗体</code> | 2..10 | <code>&gt; 粗体</code> | blocks[Quote/d0L0-0] containers[Quote/d0@0..8] | planner=`Some(Err(NonSpanningConstruct))` |
| trailing sibling CRLF | exact full single-line construct | <code>&gt; **a** tail\r\n</code> | 2..7 | <code>&gt;  tail\r\n</code> | blocks[Quote/d0L0-0] containers[Quote/d0@0..9] | planner=`Some(Err(NonSpanningConstruct))` |
| trailing sibling CRLF | one visual byte beyond exact content | <code>&gt; **a** tail\r\n</code> | 2..8 | <code>&gt; tail\r\n</code> | blocks[Quote/d0L0-0] containers[Quote/d0@0..8] | planner=`Some(Err(NonSpanningConstruct))` |
| partial content | same-line first character | <code>&gt; **a\n&gt; b**</code> | 4..5 | <code>&gt; **\n&gt; b**</code> | blocks[Quote/d0L0-0,Quote/d0L1-1] containers[Quote/d0@0..10] | planner=`None` |
| partial content | cross-line first character plus softbreak | <code>&gt; **a\n&gt; b**</code> | error `CrossesContainerStructure` | not applied | n/a | selection fail-closed |
| mixed nested quote/list | full logical construct candidate | <code>&gt; - **a\n&gt;   b**</code> | no construct | not applied | n/a | scanner fail-closed before planner |
| mixed nested list/quote | full logical construct candidate | <code>- &gt; **a\n  &gt; b**</code> | no construct | not applied | n/a | scanner fail-closed before planner |
| multi-paragraph quote payload | full logical construct candidate | <code>&gt; **a\n&gt;\n&gt; b**</code> | no construct | not applied | n/a | scanner fail-closed before planner |

## Decision

1. Exact full **single-line** construct deletion with trailing sibling text is treated as ordinary inline deletion, not container structural rewrite. The oracle rows prove exact deletion does not capture sibling bytes; one visual byte beyond exact content includes only that selected visible byte and no additional sibling byte.
2. Keep same-line partial deletion ordinary, but fail closed for partial selections that intersect interior line-ending bytes or container structural holes. The guard row now shows `CrossesContainerStructure`; the earlier diagnostic residual `> **> b**` demonstrated that byte inverse alone could preserve a structurally wrong merge.
3. Keep mixed nested quote/list and multi-paragraph container payload fail-closed. They require block/tree-level edit planning and stronger scanner frame identity, not byte-range expansion.
