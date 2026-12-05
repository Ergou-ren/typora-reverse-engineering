# Inline effective projection comparator report

Compares final legacy projection visual text/hidden canonical ranges with the nested shadow projection. Ownership rows select each construct's full visible content in the idle shadow projection and compare the same visual coordinates through the legacy projection mapper.

| group | source | caret | effective diff | full-content ownership |
| --- | --- | --- | --- | --- |
| simple | <code>plain text</code> | none | exact | no constructs |
| simple | <code>**bold**</code> | none | exact | pair0 Strong visual0..4 => shadow=Ok((0, 8, [0])) legacy=Ok((0, 8)) |
| simple | <code>before **bold** after</code> | none | exact | pair0 Strong visual7..11 => shadow=Ok((7, 15, [0])) legacy=Ok((7, 15)) |
| simple | <code>_em_</code> | none | exact | pair0 Emphasis visual0..2 => shadow=Ok((0, 4, [0])) legacy=Ok((0, 4)) |
| simple | <code>`code **literal**`</code> | none | exact | pair0 InlineCode visual0..16 => shadow=Ok((0, 18, [0])) legacy=Ok((0, 18)) |
| simple | <code>``code `tick` ``</code> | none | exact | pair0 InlineCode visual0..12 => shadow=Ok((0, 16, [0])) legacy=Ok((0, 16)) |
| adversarial-idle | <code>**strong *em* strong**</code> | none | visual legacy="strong *em* strong" shadow="strong em strong"<br>hidden-ranges legacy=[(0, 2), (20, 22)] shadow=[(0, 2, "open:Strong#0"), (9, 10, "open:Emphasis#1"), (12, 13, "close:Emphasis#1"), (20, 22, "close:Strong#0")] | pair0 Strong visual0..16 => shadow=Ok((0, 22, [0, 1])) legacy=Ok((2, 18))<br>pair1 Emphasis visual7..9 => shadow=Ok((9, 13, [1])) legacy=Ok((9, 11)) |
| adversarial-caret | <code>**strong *em* strong**</code> | 11 | exact |  |
| adversarial-idle | <code>*em **strong** em*</code> | none | visual legacy="*em strong em*" shadow="em strong em"<br>hidden-ranges legacy=[(4, 6), (12, 14)] shadow=[(0, 1, "open:Emphasis#0"), (4, 6, "open:Strong#1"), (12, 14, "close:Strong#1"), (17, 18, "close:Emphasis#0")] | pair0 Emphasis visual0..12 => shadow=Ok((0, 18, [0, 1])) legacy=Ok((0, 16))<br>pair1 Strong visual3..9 => shadow=Ok((4, 14, [1])) legacy=Err(HiddenSyntaxOwnership) |
| adversarial-caret | <code>*em **strong** em*</code> | 2 | exact |  |
| adversarial-idle | <code>**unclosed and **both**</code> | none | visual legacy="unclosed and both**" shadow="**unclosed and both"<br>hidden-ranges legacy=[(0, 2), (15, 17)] shadow=[(15, 17, "open:Strong#0"), (21, 23, "close:Strong#0")] | pair0 Strong visual15..19 => shadow=Ok((15, 23, [0])) legacy=Ok((19, 23)) |
| adversarial-caret | <code>**unclosed and **both**</code> | 2 | visual legacy="**unclosed and **both**" shadow="**unclosed and both"<br>hidden-ranges legacy=[] shadow=[(15, 17, "open:Strong#0"), (21, 23, "close:Strong#0")] |  |
| adversarial-idle | <code>***both***</code> | none | visual legacy="*both*" shadow="both"<br>hidden-ranges legacy=[(0, 2), (7, 9)] shadow=[(0, 1, "open:Emphasis#0"), (1, 3, "open:Strong#1"), (7, 9, "close:Strong#1"), (9, 10, "close:Emphasis#0")] | pair0 Emphasis visual0..4 => shadow=Ok((0, 10, [0, 1])) legacy=Ok((2, 6))<br>pair1 Strong visual0..4 => shadow=Ok((0, 10, [0, 1])) legacy=Ok((2, 6)) |
| adversarial-caret | <code>***both***</code> | 2 | exact |  |
| unicode-idle | <code>中文**粗体**中文</code> | none | exact | pair0 Strong visual6..12 => shadow=Ok((6, 16, [0])) legacy=Ok((6, 16)) |
| unicode-idle | <code>中文_强调_中文</code> | none | visual legacy="中文强调中文" shadow="中文_强调_中文"<br>hidden-ranges legacy=[(6, 7), (13, 14)] shadow=[] | no constructs |
| unicode-idle | <code>中文*强调*中文</code> | none | visual legacy="中文*强调*中文" shadow="中文强调中文"<br>hidden-ranges legacy=[] shadow=[(6, 7, "open:Emphasis#0"), (13, 14, "close:Emphasis#0")] | pair0 Emphasis visual6..12 => shadow=Ok((6, 14, [0])) legacy=Err(NotUtf8Boundary) |
| unicode-idle | <code>“**粗体**” and “_强调_”</code> | none | exact | pair0 Strong visual3..9 => shadow=Ok((3, 13, [0])) legacy=Ok((3, 13))<br>pair1 Emphasis visual20..26 => shadow=Ok((24, 32, [1])) legacy=Ok((24, 32)) |
| unicode-idle | <code>😀**bold**😀 and 😀_em_😀</code> | none | exact | pair0 Strong visual4..8 => shadow=Ok((4, 12, [0])) legacy=Ok((4, 12))<br>pair1 Emphasis visual21..23 => shadow=Ok((25, 29, [1])) legacy=Ok((25, 29)) |
| unicode-idle | <code>é**bold**x and é_em_x</code> | none | exact | pair0 Strong visual3..7 => shadow=Ok((3, 11, [0])) legacy=Ok((3, 11)) |
| unicode-idle | <code>** bold**</code> | none | visual legacy="\u{a0}bold" shadow="**\u{a0}bold**"<br>hidden-ranges legacy=[(0, 2), (8, 10)] shadow=[] | no constructs |
| unicode-idle | <code>** bold**</code> | none | visual legacy="\u{2003}bold" shadow="**\u{2003}bold**"<br>hidden-ranges legacy=[(0, 2), (9, 11)] shadow=[] | no constructs |
| unicode-idle | <code>**​bold**</code> | none | exact | pair0 Strong visual0..7 => shadow=Ok((0, 11, [0])) legacy=Ok((0, 11)) |
| unicode-idle | <code>中文***粗体***中文</code> | none | visual legacy="中文*粗体*中文" shadow="中文粗体中文"<br>hidden-ranges legacy=[(6, 8), (15, 17)] shadow=[(6, 7, "open:Emphasis#0"), (7, 9, "open:Strong#1"), (15, 17, "close:Strong#1"), (17, 18, "close:Emphasis#0")] | pair0 Emphasis visual6..12 => shadow=Ok((6, 18, [0, 1])) legacy=Err(NotUtf8Boundary)<br>pair1 Strong visual6..12 => shadow=Ok((6, 18, [0, 1])) legacy=Err(NotUtf8Boundary) |
| unicode-idle | <code>©**!**©</code> | none | exact | pair0 Strong visual2..3 => shadow=Ok((2, 7, [0])) legacy=Ok((2, 7)) |
| unicode-idle | <code>$**!**$</code> | none | exact | pair0 Strong visual1..2 => shadow=Ok((1, 6, [0])) legacy=Ok((1, 6)) |
| unicode-idle | <code>😀**!**😀</code> | none | exact | pair0 Strong visual4..5 => shadow=Ok((4, 9, [0])) legacy=Ok((4, 9)) |
| unicode-idle | <code>x**!**x</code> | none | visual legacy="x!x" shadow="x**!**x"<br>hidden-ranges legacy=[(1, 3), (4, 6)] shadow=[] | no constructs |

## Priority-role + ownership-sidecar representation matrix

| source | visual | content priority roles | inline construct sidecar |
| --- | --- | --- | --- |
| <code>**bold**</code> | <code>bold</code> | StrongContent@2..6 | Strong[open0..2 content2..6 close6..8] |
| <code>**strong *em* strong**</code> | <code>strong em strong</code> | StrongContent@2..9<br>EmphasisContent@10..12<br>StrongContent@13..20 | Strong[open0..2 content2..20 close20..22]<br>Emphasis[open9..10 content10..12 close12..13] |
| <code>*em **strong** em*</code> | <code>em strong em</code> | EmphasisContent@1..4<br>StrongContent@6..12<br>EmphasisContent@14..17 | Emphasis[open0..1 content1..17 close17..18]<br>Strong[open4..6 content6..12 close12..14] |
| <code>***both***</code> | <code>both</code> | StrongContent@3..7 | Emphasis[open0..1 content1..9 close9..10]<br>Strong[open1..3 content3..7 close7..9] |
