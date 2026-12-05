# Document-aware inline shadow comparator report

Compares final legacy document projection with explicit-shadow document projection at visual text and hidden canonical ranges. The shadow uses real block scanner segmentation plus explicit strong/emphasis/code resolution; direct-link structure and delimiter resolution use the unified token-stream shadow model.

| group | source | diff |
| --- | --- | --- |
| atx-edges.md | <code>#\n## \n  ### spaced\n## closed ##\n    ### not heading\n</code> | exact |
| basic-blocks.md | <code># Heading\n\n- item\n\n&gt; quote\n</code> | exact |
| container-list-continuation.md | <code>- parent\n  - child\n- sibling\n\n  continuation\n- loose\n\nparagraph\n</code> | exact |
| container-mixed.md | <code>&gt; - item\n&gt; - sibling\n\n- &gt; quote\n- sibling\n</code> | exact |
| container-ordered-list.md | <code>1. parent\n   1. child\n2. sibling\n\n   continuation\n3. loose\n\nparagraph\n</code> | exact |
| container-ordered-unordered-mixed.md | <code>- unordered\n  1. ordered child\n- unordered sibling\n\n1. ordered\n   - unordered child\n2. ordered sibling\n\n- root unordered\n1. root ordered\n</code> | exact |
| container-quote-continuation.md | <code>&gt; outer\n&gt; &gt; nested\nlazy continuation\n# heading\n&gt; quote\nlazy\n\nparagraph\n</code> | exact |
| crlf-roundtrip.md | <code>para\n\nnext\n</code> | exact |
| fenced-code-edges.md | <code>```rust info\nalpha **literal**\n   \n````\n~~~\nunclosed **literal**\n</code> | exact |
| indented-code-empty-blank.md | <code>    code\n\n    more\n</code> | exact |
| indented-code-tab-blank.md | <code>    code\n	\n    more\n</code> | exact |
| indented-code-whitespace-blank.md | <code>    code\n   \n    more\n</code> | exact |
| inline-code.md | <code>before `code **literal**` after\n- ``code `tick` `` end\n&gt; `[label](dest)` literal\n[label `code`](dest)\n`unmatched **literal**\n</code> | exact |
| inline-emphasis.md | <code>before _em_ after\n- item with **bold** and _em_\n&gt; quote _em_\nsnake_case_name\n</code> | exact |
| link-inline.md | <code>before [label](https://example.com) after\n- [item **bold**](dest)\n&gt; [quote _em_](&lt;angle-dest&gt;)\n[bad](has space)\n</code> | exact |
| math-block.md | <code>$$\nx **literal**\n   \n$$\n$$\nunclosed `x`\n</code> | exact |
| math-shaped-fenced-code.md | <code>```\n$$\nabc\n$$\n```\n</code> | exact |
| math-shaped-indented-code.md | <code>    code\n   \n    $$\n    abc\n    $$\n</code> | exact |
| nested-list-quote.md | <code>- parent\n  - child **bold**\n    - grandchild _em_\n\n&gt; outer\n&gt; &gt; nested **quote**\nlazy continuation\n</code> | exact |
| roundtrip-whitespace.md | <code>para\n   \nnext\n</code> | exact |
| strong-delimiters.md | <code>before **bold** after\n</code> | exact |
| table-gfm.md | <code>&#124; name &#124; value &#124;\n&#124; --- &#124; :---: &#124;\n&#124; **a** &#124; `b` &#124;\n&#124; c &#124; d &#124;\n\nafter\n</code> | exact |
| yaml-front-matter.md | <code>---  \ntitle: **literal**\nunicode: 中文\n   \n---	\n# Heading\n</code> | exact |
| link-label/simple | <code>hello **bold**</code> | exact |
| link-label/simple | <code># hello **bold**</code> | exact |
| link-label/simple | <code>- item with **bold** and _em_</code> | exact |
| link-label/simple | <code>&gt; quote `code **literal**`</code> | exact |
| link-label/simple | <code>before [label](https://example.com) after</code> | exact |
| link-label/simple | <code>[a **b** `c` _d_](dest)</code> | exact |
| link-label/simple | <code>`[label](dest)` and `**literal**`</code> | exact |
| link-label/simple | <code>**[label](dest)**</code> | visual legacy="**label**" shadow="label"<br>hidden legacy=[(2, 3), (8, 9), (9, 10), (10, 14), (14, 15)] shadow=[(0, 2), (2, 3), (8, 9), (9, 10), (10, 14), (14, 15), (15, 17)] |
| link-label/simple | <code>*[label **bold**](dest)*</code> | visual legacy="*label bold*" shadow="label bold"<br>hidden legacy=[(1, 2), (8, 10), (14, 16), (16, 17), (17, 18), (18, 22), (22, 23)] shadow=[(0, 1), (1, 2), (8, 10), (14, 16), (16, 17), (17, 18), (18, 22), (22, 23), (23, 24)] |
| link-label/simple | <code>[label **bold**](dest)</code> | exact |
| link-label/simple | <code>**before [label](dest) after**</code> | visual legacy="**before label after**" shadow="before label after"<br>hidden legacy=[(9, 10), (15, 16), (16, 17), (17, 21), (21, 22)] shadow=[(0, 2), (9, 10), (15, 16), (16, 17), (17, 21), (21, 22), (28, 30)] |
| link-label/simple | <code>**before [label**](dest)</code> | exact |
| link-label/simple | <code>[**label](dest) after**</code> | exact |
| link-label/simple | <code>**[label](dest**</code> | exact |
| link-label/simple | <code>**[label](dest after**</code> | exact |
| link-label/simple | <code>`**[label](dest)**` and **[label](dest)**</code> | visual legacy="**[label](dest)** and **label**" shadow="**[label](dest)** and label"<br>hidden legacy=[(0, 1), (18, 19), (26, 27), (32, 33), (33, 34), (34, 38), (38, 39)] shadow=[(0, 1), (18, 19), (24, 26), (26, 27), (32, 33), (33, 34), (34, 38), (38, 39), (39, 41)] |
| link-label/simple | <code>中文**[标签](dest)**中文</code> | exact |
| link-label/simple | <code>[label](**x**)</code> | exact |
| link-label/simple | <code>**a\nb**</code> | visual legacy="**a\nb**" shadow="a\nb"<br>hidden legacy=[] shadow=[(0, 2), (5, 7)] |
| link-label/simple | <code>[a\nb](dest)</code> | visual legacy="[a\nb](dest)" shadow="a\nb"<br>hidden legacy=[] shadow=[(0, 1), (4, 5), (5, 6), (6, 10), (10, 11)] |
| link-label/simple | <code>`a\nb`</code> | visual legacy="`a\nb`" shadow="a\nb"<br>hidden legacy=[] shadow=[(0, 1), (4, 5)] |
| link-label/simple | <code>中文**粗\n体**中文</code> | visual legacy="中文**粗\n体**中文" shadow="中文粗\n体中文"<br>hidden legacy=[] shadow=[(6, 8), (15, 17)] |
| link-label/simple | <code>**a  \nb**</code> | visual legacy="**a  \nb**" shadow="a  \nb"<br>hidden legacy=[] shadow=[(0, 2), (7, 9)] |
| link-label/simple | <code>**a\nb\nc**</code> | visual legacy="**a\nb\nc**" shadow="a\nb\nc"<br>hidden legacy=[] shadow=[(0, 2), (7, 9)] |
| link-label/simple | <code>**a\n\nb**</code> | exact |
| link-label/simple | <code>&gt; **a\n&gt; b**</code> | visual legacy="> **a\n> b**" shadow="> a\n> b"<br>hidden legacy=[] shadow=[(2, 4), (9, 11)] |
| link-label/simple | <code>&gt; &gt; **a\n&gt; &gt; b**</code> | visual legacy="> > **a\n> > b**" shadow="> > a\n> > b"<br>hidden legacy=[] shadow=[(4, 6), (13, 15)] |
| link-label/simple | <code>- **a\n  b**</code> | visual legacy="- **a\n  b**" shadow="- a\n  b"<br>hidden legacy=[] shadow=[(2, 4), (9, 11)] |
| link-label/simple | <code>&gt; **a\nb**</code> | visual legacy="> **a\nb**" shadow="> a\nb"<br>hidden legacy=[] shadow=[(2, 4), (7, 9)] |
| link-label/simple | <code>&gt; **a\n&gt;\n&gt; b**</code> | exact |
| link-label/simple | <code>&gt; **a\n&gt; b**</code> | visual legacy="> **a\r\n> b**" shadow="> a\r\n> b"<br>hidden legacy=[] shadow=[(2, 4), (10, 12)] |
| link-label/simple | <code>[[x](y)](z)</code> | exact |
| link-label/simple | <code>[a [x](y)](z)</code> | exact |
| link-label/simple | <code>[label `code`](dest)</code> | exact |
| link-label/simple | <code>[a `b](dest)</code> | exact |
| intentional/unicode | <code>**strong *em* strong**</code> | visual legacy="strong *em* strong" shadow="strong em strong"<br>hidden legacy=[(0, 2), (20, 22)] shadow=[(0, 2), (9, 10), (12, 13), (20, 22)] |
| intentional/unicode | <code>*em **strong** em*</code> | visual legacy="*em strong em*" shadow="em strong em"<br>hidden legacy=[(4, 6), (12, 14)] shadow=[(0, 1), (4, 6), (12, 14), (17, 18)] |
| intentional/unicode | <code>**unclosed and **both**</code> | visual legacy="unclosed and both**" shadow="**unclosed and both"<br>hidden legacy=[(0, 2), (15, 17)] shadow=[(15, 17), (21, 23)] |
| intentional/unicode | <code>***both***</code> | visual legacy="*both*" shadow="both"<br>hidden legacy=[(0, 2), (7, 9)] shadow=[(0, 1), (1, 3), (7, 9), (9, 10)] |
| intentional/unicode | <code>中文**粗体**中文</code> | exact |
| intentional/unicode | <code>中文_强调_中文</code> | visual legacy="中文强调中文" shadow="中文_强调_中文"<br>hidden legacy=[(6, 7), (13, 14)] shadow=[] |
| intentional/unicode | <code>中文*强调*中文</code> | visual legacy="中文*强调*中文" shadow="中文强调中文"<br>hidden legacy=[] shadow=[(6, 7), (13, 14)] |
| intentional/unicode | <code>😀**bold**😀 and 😀_em_😀</code> | exact |
| intentional/unicode | <code>** bold**</code> | visual legacy="\u{a0}bold" shadow="**\u{a0}bold**"<br>hidden legacy=[(0, 2), (8, 10)] shadow=[] |
| intentional/unicode | <code>中文***粗体***中文</code> | visual legacy="中文*粗体*中文" shadow="中文粗体中文"<br>hidden legacy=[(6, 8), (15, 17)] shadow=[(6, 7), (7, 9), (15, 17), (17, 18)] |
| intentional/unicode | <code>©**!**©</code> | exact |
| intentional/unicode | <code>$**!**$</code> | exact |
| intentional/unicode | <code>😀**!**😀</code> | exact |
| intentional/unicode | <code>x**!**x</code> | visual legacy="x!x" shadow="x**!**x"<br>hidden legacy=[(1, 3), (4, 6)] shadow=[] |

summary: exact=48, differs=24
