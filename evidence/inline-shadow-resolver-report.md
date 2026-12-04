# Inline shadow resolver parity report

Legacy independent scanner tuples are compared with explicit lexer/resolver pairs. `differs` is evidence, not authorization to switch projection.

| origin | source | parity | difference |
| --- | --- | --- | --- |
| atx-edges.md | <code>#</code> | exact |  |
| atx-edges.md | <code>## </code> | exact |  |
| atx-edges.md | <code>  ### spaced</code> | exact |  |
| atx-edges.md | <code>## closed ##</code> | exact |  |
| atx-edges.md | <code>    ### not heading</code> | exact |  |
| basic-blocks.md | <code># Heading</code> | exact |  |
| basic-blocks.md | <code>- item</code> | exact |  |
| basic-blocks.md | <code>&gt; quote</code> | exact |  |
| container-list-continuation.md | <code>- parent</code> | exact |  |
| container-list-continuation.md | <code>  - child</code> | exact |  |
| container-list-continuation.md | <code>- sibling</code> | exact |  |
| container-list-continuation.md | <code>  continuation</code> | exact |  |
| container-list-continuation.md | <code>- loose</code> | exact |  |
| container-list-continuation.md | <code>paragraph</code> | exact |  |
| container-mixed.md | <code>&gt; - item</code> | exact |  |
| container-mixed.md | <code>&gt; - sibling</code> | exact |  |
| container-mixed.md | <code>- &gt; quote</code> | exact |  |
| container-mixed.md | <code>- sibling</code> | exact |  |
| container-ordered-list.md | <code>1. parent</code> | exact |  |
| container-ordered-list.md | <code>   1. child</code> | exact |  |
| container-ordered-list.md | <code>2. sibling</code> | exact |  |
| container-ordered-list.md | <code>   continuation</code> | exact |  |
| container-ordered-list.md | <code>3. loose</code> | exact |  |
| container-ordered-list.md | <code>paragraph</code> | exact |  |
| container-ordered-unordered-mixed.md | <code>- unordered</code> | exact |  |
| container-ordered-unordered-mixed.md | <code>  1. ordered child</code> | exact |  |
| container-ordered-unordered-mixed.md | <code>- unordered sibling</code> | exact |  |
| container-ordered-unordered-mixed.md | <code>1. ordered</code> | exact |  |
| container-ordered-unordered-mixed.md | <code>   - unordered child</code> | exact |  |
| container-ordered-unordered-mixed.md | <code>2. ordered sibling</code> | exact |  |
| container-ordered-unordered-mixed.md | <code>- root unordered</code> | exact |  |
| container-ordered-unordered-mixed.md | <code>1. root ordered</code> | exact |  |
| container-quote-continuation.md | <code>&gt; outer</code> | exact |  |
| container-quote-continuation.md | <code>&gt; &gt; nested</code> | exact |  |
| container-quote-continuation.md | <code>lazy continuation</code> | exact |  |
| container-quote-continuation.md | <code># heading</code> | exact |  |
| container-quote-continuation.md | <code>&gt; quote</code> | exact |  |
| container-quote-continuation.md | <code>lazy</code> | exact |  |
| container-quote-continuation.md | <code>paragraph</code> | exact |  |
| crlf-roundtrip.md | <code>para</code> | exact |  |
| crlf-roundtrip.md | <code>next</code> | exact |  |
| fenced-code-edges.md | <code>```rust info</code> | exact |  |
| fenced-code-edges.md | <code>alpha **literal**</code> | exact |  |
| fenced-code-edges.md | <code>````</code> | exact |  |
| fenced-code-edges.md | <code>~~~</code> | exact |  |
| fenced-code-edges.md | <code>unclosed **literal**</code> | exact |  |
| indented-code-empty-blank.md | <code>    code</code> | exact |  |
| indented-code-empty-blank.md | <code>    more</code> | exact |  |
| indented-code-tab-blank.md | <code>    code</code> | exact |  |
| indented-code-tab-blank.md | <code>    more</code> | exact |  |
| indented-code-whitespace-blank.md | <code>    code</code> | exact |  |
| indented-code-whitespace-blank.md | <code>    more</code> | exact |  |
| inline-code.md | <code>before `code **literal**` after</code> | exact |  |
| inline-code.md | <code>- ``code `tick` `` end</code> | exact |  |
| inline-code.md | <code>&gt; `[label](dest)` literal</code> | exact |  |
| inline-code.md | <code>[label `code`](dest)</code> | exact |  |
| inline-code.md | <code>`unmatched **literal**</code> | exact |  |
| inline-emphasis.md | <code>before _em_ after</code> | exact |  |
| inline-emphasis.md | <code>- item with **bold** and _em_</code> | exact |  |
| inline-emphasis.md | <code>&gt; quote _em_</code> | exact |  |
| inline-emphasis.md | <code>snake_case_name</code> | exact |  |
| link-inline.md | <code>before [label](https://example.com) after</code> | exact |  |
| link-inline.md | <code>- [item **bold**](dest)</code> | exact |  |
| link-inline.md | <code>&gt; [quote _em_](&lt;angle-dest&gt;)</code> | exact |  |
| link-inline.md | <code>[bad](has space)</code> | exact |  |
| math-block.md | <code>$$</code> | exact |  |
| math-block.md | <code>x **literal**</code> | exact |  |
| math-block.md | <code>$$</code> | exact |  |
| math-block.md | <code>$$</code> | exact |  |
| math-block.md | <code>unclosed `x`</code> | exact |  |
| math-shaped-fenced-code.md | <code>```</code> | exact |  |
| math-shaped-fenced-code.md | <code>$$</code> | exact |  |
| math-shaped-fenced-code.md | <code>abc</code> | exact |  |
| math-shaped-fenced-code.md | <code>$$</code> | exact |  |
| math-shaped-fenced-code.md | <code>```</code> | exact |  |
| math-shaped-indented-code.md | <code>    code</code> | exact |  |
| math-shaped-indented-code.md | <code>    $$</code> | exact |  |
| math-shaped-indented-code.md | <code>    abc</code> | exact |  |
| math-shaped-indented-code.md | <code>    $$</code> | exact |  |
| nested-list-quote.md | <code>- parent</code> | exact |  |
| nested-list-quote.md | <code>  - child **bold**</code> | exact |  |
| nested-list-quote.md | <code>    - grandchild _em_</code> | exact |  |
| nested-list-quote.md | <code>&gt; outer</code> | exact |  |
| nested-list-quote.md | <code>&gt; &gt; nested **quote**</code> | exact |  |
| nested-list-quote.md | <code>lazy continuation</code> | exact |  |
| roundtrip-whitespace.md | <code>para</code> | exact |  |
| roundtrip-whitespace.md | <code>next</code> | exact |  |
| strong-delimiters.md | <code>before **bold** after</code> | exact |  |
| table-gfm.md | <code>&#124; name &#124; value &#124;</code> | exact |  |
| table-gfm.md | <code>&#124; --- &#124; :---: &#124;</code> | exact |  |
| table-gfm.md | <code>&#124; **a** &#124; `b` &#124;</code> | exact |  |
| table-gfm.md | <code>&#124; c &#124; d &#124;</code> | exact |  |
| table-gfm.md | <code>after</code> | exact |  |
| yaml-front-matter.md | <code>---  </code> | exact |  |
| yaml-front-matter.md | <code>title: **literal**</code> | exact |  |
| yaml-front-matter.md | <code>unicode: 中文</code> | exact |  |
| yaml-front-matter.md | <code>---	</code> | exact |  |
| yaml-front-matter.md | <code># Heading</code> | exact |  |
| adversarial | <code>**strong *em* strong**</code> | differs | legacy=[(Strong, 0, 2, 2, 20, 20, 22)] resolved=[(Strong, 0, 2, 2, 20, 20, 22), (Emphasis, 9, 10, 10, 12, 12, 13)] |
| adversarial | <code>*em **strong** em*</code> | differs | legacy=[(Strong, 4, 6, 6, 12, 12, 14)] resolved=[(Strong, 4, 6, 6, 12, 12, 14), (Emphasis, 0, 1, 1, 17, 17, 18)] |
| adversarial | <code>**unclosed and **both**</code> | differs | legacy=[(Strong, 0, 2, 2, 15, 15, 17)] resolved=[(Strong, 15, 17, 17, 21, 21, 23)] |
| adversarial | <code>***both***</code> | differs | legacy=[(Strong, 0, 2, 2, 7, 7, 9)] resolved=[(Strong, 1, 3, 3, 7, 7, 9), (Emphasis, 0, 1, 1, 9, 9, 10)] |
| adversarial | <code>`[label](dest)` and `**literal**`</code> | exact |  |
| adversarial | <code>[a **b** `c` _d_](dest)</code> | exact |  |
| adversarial | <code>**[label](dest)**</code> | exact |  |
| adversarial | <code>[a `b](dest)</code> | exact |  |
| adversarial | <code>中文**粗体**中文</code> | exact |  |
| adversarial | <code>中文_强调_中文</code> | differs | legacy=[(Emphasis, 6, 7, 7, 13, 13, 14)] resolved=[] |
| adversarial | <code>中文*强调*中文</code> | differs | legacy=[] resolved=[(Emphasis, 6, 7, 7, 13, 13, 14)] |
| adversarial | <code>“**粗体**” and “_强调_”</code> | exact |  |
| adversarial | <code>😀**bold**😀 and 😀_em_😀</code> | exact |  |
| adversarial | <code>é**bold**x and é_em_x</code> | exact |  |
| adversarial | <code>** bold**</code> | differs | legacy=[(Strong, 0, 2, 2, 8, 8, 10)] resolved=[] |
| adversarial | <code>** bold**</code> | differs | legacy=[(Strong, 0, 2, 2, 9, 9, 11)] resolved=[] |
| adversarial | <code>**​bold**</code> | exact |  |
| adversarial | <code>中文***粗体***中文</code> | differs | legacy=[(Strong, 6, 8, 8, 15, 15, 17)] resolved=[(Strong, 7, 9, 9, 15, 15, 17), (Emphasis, 6, 7, 7, 17, 17, 18)] |
| adversarial | <code>©**!**©</code> | exact |  |
| adversarial | <code>$**!**$</code> | exact |  |
| adversarial | <code>😀**!**😀</code> | exact |  |
| adversarial | <code>x**!**x</code> | differs | legacy=[(Strong, 1, 3, 3, 4, 4, 6)] resolved=[] |

summary: exact=110, differs=10
