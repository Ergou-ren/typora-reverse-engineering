# Platform-independent specification corpus

These fixtures are the first portable behavioral cases extracted from the Web reference implementation and its review/probe evidence. They intentionally contain no ProseMirror, DOM, Electron, CDP, or browser concepts. Rust tests in `core/tests/spec_corpus.rs` execute every fixture.

Current coverage: canonical byte-for-byte whitespace roundtrip, indented-code empty/whitespace-only blank continuation, literal math-shaped lines inside indented/fenced code, ATX/list/quote scanning, strong delimiter idle-hidden/caret-expanded projection, UTF-8 byte-range insert/delete/replace, inverse undo, and UTF-8 boundary rejection.
