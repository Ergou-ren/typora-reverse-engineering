# EPUB Test Fixtures

Clean-room EPUB 2/3 and security regression fixtures generated for v0.6 EPUB reader automated tests and manual verification (Issue #154, ADR 0016).

## License & Provenance

- All XHTML prose, navigation files, stylesheets, SVG diagrams, and synthetic RGB PNG images are authored from scratch for this repository and dedicated under **CC0-1.0 (Public Domain)**.
- No third-party copyrighted books, proprietary fonts, or external network assets are embedded.
- Regenerate deterministically at any time with zero external dependencies:

```sh
node app/scripts/gen-epub-fixtures.mjs
```

## Files

| File | Standard | Purpose |
|---|---|---|
| `sample-epub3-cjk.epub` | EPUB 3.0 (`nav.xhtml`) | Multi-chapter CJK + English mixed prose, nested TOC with `#fragment` anchors, cross-chapter relative links, local PNG + SVG figures, and book CSS; used for reading, annotations, excerpts, and FTS5 global search verification. |
| `sample-epub2-ncx.epub` | EPUB 2.0 (`toc.ncx`) | Classic OPF 2.0 + nested NCX `navMap` compatibility fixture verifying backward compatibility with EPUB 2 books. |
| `security-malicious.epub` | EPUB 3.0 (security) | Contains inline `<script>`, `<img onerror/onload>`, `<svg onload>`, `javascript:` URI, remote `<img src="https://example.invalid/...">`, remote CSS `@import` / `url(...)`, `<iframe>`, and `../../../../etc/passwd` traversal alongside one legitimate local PNG to verify zero script execution, zero remote requests, and zero path traversal while benign content still renders. |
