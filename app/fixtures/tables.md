# Tables fixture

Simple:

| Name | Value |
| --- | --- |
| alpha | 1 |
| beta | 2 |

Aligned:

| Left | Center | Right |
| :-- | :-: | --: |
| a | b | c |

Escaped pipes and inline markup (raw in phase 1):

| expr | note |
| --- | --- |
| a \| b | **bold** stays literal |

Empty cells:

| x |  | z |
| --- | --- | --- |
| 1 | | 3 |

Irregular rows:

| c1 | c2 | c3 |
| --- | --- | --- |
| only-one |
| two | cells |

No outer pipes:

a | b
-- | --
1 | 2

Wide table:

| col1 | col2 | col3 | col4 | col5 | col6 |
| --- | --- | --- | --- | --- | --- |
| long content here | more long content | even more content | yet more | and again | finally the end |

R09 2x2 sample:

| A | B |
| --- | --- |
| 1 | 2 |
