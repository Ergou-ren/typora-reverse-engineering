# Structural deletion generalization decision matrix

Observed rows use the current shadow selection/planner implementation. Byte residuals are diagnostic only; byte-exact inverse is already known and is not treated as structural correctness.

| case | selection | source | observed ownership | diagnostic byte residual | residual parse state | current planner/selection state |
| --- | --- | --- | --- | --- | --- | --- |
| trailing sibling | exact full single-line construct | <code>&gt; **a** tail</code> | 2..7 | <code>&gt;  tail</code> | blocks[Quote/d0L0-0] containers[Quote/d0@0..7] | planner=`Some(Err(NonSpanningConstruct))` |
| trailing sibling | one visual byte beyond exact content | <code>&gt; **a** tail</code> | 2..8 | <code>&gt; tail</code> | blocks[Quote/d0L0-0] containers[Quote/d0@0..6] | planner=`Some(Err(NonSpanningConstruct))` |
| partial content | same-line first character | <code>&gt; **a\n&gt; b**</code> | 4..5 | <code>&gt; **\n&gt; b**</code> | blocks[Quote/d0L0-0,Quote/d0L1-1] containers[Quote/d0@0..10] | planner=`None` |
| partial content | cross-line first character plus softbreak | <code>&gt; **a\n&gt; b**</code> | 4..6 | <code>&gt; **&gt; b**</code> | blocks[Quote/d0L0-0] containers[Quote/d0@0..9] | planner=`None` |
| mixed nested quote/list | full logical construct candidate | <code>&gt; - **a\n&gt;   b**</code> | no construct | not applied | n/a | scanner fail-closed before planner |
| mixed nested list/quote | full logical construct candidate | <code>- &gt; **a\n  &gt; b**</code> | no construct | not applied | n/a | scanner fail-closed before planner |
| multi-paragraph quote payload | full logical construct candidate | <code>&gt; **a\n&gt;\n&gt; b**</code> | no construct | not applied | n/a | scanner fail-closed before planner |

## Decision

1. Extend only exact full **single-line** construct deletion with trailing sibling text as ordinary inline deletion after a dedicated oracle; do not use container structural rewrite for that case. The oracle must prove trailing bytes are not captured and parse depth/spacing behavior is intentional.
2. Keep same-line partial deletion ordinary, but fail closed for partial selections that intersect interior line-ending bytes or container structural holes. The diagnostic `> **> b**` row shows byte inverse alone can preserve a structurally wrong merge.
3. Keep mixed nested quote/list and multi-paragraph container payload fail-closed. They require block/tree-level edit planning and stronger scanner frame identity, not byte-range expansion.
