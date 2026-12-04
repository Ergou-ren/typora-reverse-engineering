# Platform-independent specification corpus

These fixtures are the first portable behavioral cases extracted from the Web reference implementation and its review/probe evidence. They intentionally contain no ProseMirror, DOM, Electron, CDP, or browser concepts. Rust tests in `core/tests/spec_corpus.rs` execute every fixture.

Current coverage: canonical byte-for-byte whitespace roundtrip, CRLF structural line endings with exact byte preservation, indented-code empty/whitespace-only blank continuation, literal math-shaped lines inside indented/fenced code, ATX/list/quote scanning, source-covering projection spans, strong delimiter idle-hidden/caret-expanded projection, visual/canonical offset mapping and hidden-strong ownership expansion, UTF-8 byte-range insert/delete/replace, inverse undo, and UTF-8 boundary rejection.

Backlog carried from native-core review: fence closing length/info-string ownership, indented/empty ATX headings, structural rather than line-like containers, document-start whitespace-only blank representation, editable blank regions, nested list/quote ownership, realistic block-boundary edit cases, selection direction/affinity, grapheme semantics, and incremental projection performance.
