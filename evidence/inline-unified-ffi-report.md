# Unified shadow FFI snapshot matrix

Each row decodes explicit-shadow priority-span count, nonzero construct-envelope count, and ABI v3 segmented ranges for the same caret state. Selection union uses full visible logical content; deletion is applied in descending canonical order and inverse transactions in reverse edit order.

| source | case | shadow spans | envelopes | segmented records | index consistent | union range count | inverse exact |
| --- | --- | ---: | ---: | ---: | --- | ---: | --- |
| <code>&gt; **a\n&gt; b**</code> | quote | 7 | 1 | 6 | true | 2 | true |
| <code>&gt; &gt; **a\n&gt; &gt; b**</code> | nested quote | 9 | 1 | 7 | true | 2 | true |
| <code>- **a\n  b**</code> | list | 7 | 1 | 6 | true | 2 | true |
| <code>&gt; **a\nb**</code> | lazy quote | 6 | 1 | 3 | true | 1 | true |
| <code>&gt; **a\r\n&gt; b**</code> | CRLF quote | 7 | 1 | 6 | true | 2 | true |
| <code>&gt; **中文\n&gt; 粗体**</code> | Unicode quote | 7 | 1 | 6 | true | 2 | true |
