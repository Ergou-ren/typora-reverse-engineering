# core/ — archived

This Rust Markdown core belongs to the superseded "native macOS + Rust shared core" route. It is kept as research history and is no longer developed. See [ADR 0001](../docs/adr/0001-desktop-stack-and-product-direction.md).

The new application lives in `app/`. Its Rust backend handles files, indexing, terminals, and SSH; the Markdown source is owned by the CodeMirror 6 editor.
