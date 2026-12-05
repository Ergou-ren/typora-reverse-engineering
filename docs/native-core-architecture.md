# Native shared editor core architecture

> **已被取代（2026-12-05）**：本文档属于"macOS 原生 + Rust 共享核心"路线，该路线已被 [ADR 0001](adr/0001-desktop-stack-and-product-direction.md) 取代，仅作为历史记录保留。

## Direction

The long-term product architecture is a platform-independent editing core with native platform adaptation layers. It is not a Qt application and not a browser/WebView shell. macOS is the first native target, but the core boundary is designed so Windows and Linux adapters can be added later without rewriting editing semantics.

The current TypeScript/React/ProseMirror/Electron implementation is frozen as a behavioral reference. It remains useful as executable specification evidence for Markdown ownership, paste behavior, whitespace preservation, projection, and interaction invariants. Web-only ProseMirror, DOM, browser composition, and IME defects are not migrated. In particular, the reviewed phase-10 silent-drop fallback uncertainty is recorded as a Web reference limitation, not a native-core requirement. Native IME behavior will be specified through platform-native text-input APIs and behavioral tests.

## Layers

### Shared editor core (`core/`)

The Rust crate in `core/` owns platform-independent editing semantics:

- canonical Markdown source storage and byte-for-byte serialization;
- line/block scanning and ownership decisions;
- inline tokenization;
- projection trees used by native renderers;
- canonical edit commands;
- selection/source-offset mapping primitives;
- transaction and inverse-edit representation for undo.

The crate must not depend on AppKit, UIKit, Win32, GTK, Qt, a browser DOM, or a JavaScript runtime. It should remain small enough to test with `cargo test` and reuse from multiple platform adapters.

### Platform adaptation layer

Each platform adapter converts native text-input events, selection coordinates, IME events, clipboard formats, and rendering layout into core operations. The adapter owns platform text rendering, native menus, accessibility, IME integration, file presentation, and windowing. It does not redefine Markdown ownership rules.

For macOS, the intended adapter is Swift/AppKit. A Swift wrapper will expose editor-core operations in Swift-friendly types while keeping semantic decisions in Rust.

### Native application

The native app composes adapters, file persistence, workspace chrome, and future modules. It is explicitly out of scope for the initial Rust spike. The next implementation stage should be a minimal macOS text surface spike driven by the core, not a full app.

## Canonical model and offsets

The canonical document is the exact Markdown source string. Parsing and projection must preserve unaffected bytes exactly; serialization is byte-for-byte. Whitespace-only blank lines are semantic blank lines, but their bytes are not normalized away.

Core offsets are UTF-8 byte offsets. This avoids hidden UTF-16 or grapheme-cluster ambiguity and matches Rust string indexing. Every edit endpoint must be a UTF-8 boundary. Platform adapters are responsible for conversion:

- AppKit/`NSString` caret and selection offsets are converted from UTF-16 offsets to UTF-8 byte offsets before calling the core;
- rendered glyph or grapheme hit-testing is mapped by the adapter to the nearest valid UTF-8 source byte boundary;
- Windows UTF-16 text APIs and Linux toolkit text iterators receive equivalent adapter conversion;
- core APIs never expose browser DOM positions.

Grapheme-cluster movement is a platform/adapter concern unless a command is explicitly defined in source-byte terms. The core can later add grapheme-aware selection helpers behind a platform-independent interface, but it should not encode UTF-16 positions in document operations.

## Block scanner

The scanner now distinguishes **leaf/line blocks** from **structural container metadata**:

- `Block` remains a leaf-oriented projection unit. Most non-code leaves are still line-like rather than complete CommonMark block AST nodes; this is intentional in the current slice because canonical newline bytes and per-line marker ownership must round-trip exactly.
- `ContainerBlock` records structural unordered/ordered-list and blockquote nesting as zero-based depth plus canonical byte/line extents. It is metadata for ownership and future selection/editing commands, not a replacement leaf payload.
- container scanning is an explicit narrow state machine (`ContainerScanState`), not line-local previous-depth heuristics. It tracks list indentation chains, whether a list remains open across blanks, and the current quote depth. Rootless four-space list-shaped text can therefore remain indented code, while the same indentation inside an open list can be continuation or one-deeper nesting according to context.
- list continuation is narrow but explicit: exact indentation chain entries are siblings, deeper indentation may add at most one level, over-deep list-shaped indentation becomes continuation text rather than a fabricated item, indented continuation lines are paragraph leaves inside the list chain, and blank lines remain in the list only when lookahead proves list continuation. Unindented following paragraphs terminate the list. Ordered-list markers are positive decimal-dot markers (`1.`, `2.`) without leading zeroes, followed by whitespace; continuation indentation is derived from actual marker width (`1. ` requires three columns, `12. ` requires four), not the unordered two-column rule. Ordered numbers are canonical text and are never auto-renumbered by scanning or byte editing.
- nested quotes are recognized by repeated `>` prefixes (`>`, `> >`). Quote lazy continuation lines are paragraph leaves inside the quote chain; blank lines terminate unmarked quote continuation. Heading/list/fence/math lines interrupt the quote in the implemented matrix.
- the minimal mixed-container slice supports one-level `> - item` / `> 1. item` (list inside quote) and `- > quote` / `1. > quote` (quote inside list) prefix chains with explicit marker ownership. Their arbitrary continuation/nesting combinations remain backlog.
- list and quote marker/prefix bytes are projected as visible `BlockMarker` spans. Content starts after those markers, so ordinary caret placement at content boundaries does not implicitly own or delete a structural marker.

The implemented block set is:

- paragraph lines;
- ATX headings;
- unordered list item lines, including the supported nested indentation subset;
- quote lines, including repeated-angle nested prefixes and simple lazy continuation;
- fenced code blocks;
- indented code blocks, including blank-line continuation and whitespace-only blank continuation.

Block scanning is ownership-aware. In particular, math-shaped lines inside fenced or established indented code are literal content lines, not display math. CRLF is recognized structurally as a line ending while preserving exact `\r\n` bytes; lone carriage-return normalization is not yet specified.

### Fenced code subset

Opening fences allow zero to three leading spaces and at least three backticks or tildes. The opening indentation plus marker run is a visible `BlockMarker`; the info string is projected as ordinary visible metadata text and is not inline-formatted. A closing fence may use zero to three leading spaces, must use the same marker, must be at least as long as the opening run, and may contain only trailing spaces/tabs. Shorter closing runs or closing runs followed by non-whitespace text are literal content. If no closing fence appears before EOF, the fence consumes the remaining document. Whitespace-only lines inside fences remain literal and byte-exact.

### Math block subset

`$$` block math is supported as a narrow raw container: opening and closing delimiter lines may use zero to three leading spaces plus trailing whitespace, content lines are literal, whitespace-only content is byte-preserved, empty blocks are valid, and an unclosed opening delimiter consumes through EOF. Math content does not parse strong/emphasis/link/inline code. `$$`-shaped lines inside fenced or indented code remain literal. Because there is no math widget/layout layer yet, `$$` delimiter lines remain visible `BlockMarker` spans rather than hidden inline syntax; this keeps canonical/visual mapping deterministic and avoids inventing deletion ownership for a rendering model that does not exist. Inline `$...$` math is intentionally not implemented in this slice.



### Scanner-only GFM table subset

Tables are structural scanner blocks, not rendered widgets. A table starts when a header row is immediately followed by a delimiter row with the same narrow cell count. Rows may use leading/trailing outer pipes or omit them independently; trailing whitespace after an outer pipe remains byte-preserved. Delimiter cells require at least three hyphens with optional leading/trailing alignment colons. Root rows may have zero to three leading spaces; rootless four-space table-shaped text remains indented code. Body rows are contiguous and must have the same lexical cell count as the header/delimiter. A mismatched row terminates the table and is rescanned as ordinary Markdown rather than being randomly absorbed.

The ownership model is one multi-line `Table` leaf block: the first line is the header row, the second the delimiter row, and later lines are body rows. Pipe bytes are visible `BlockMarker` spans. Delimiter hyphens/colons and cell bytes are visible text; no table syntax is hidden while no table widget exists. Row splitting is lexical over unescaped pipes: inline constructs do not mask pipe bytes, so pipes inside inline code/strong/link text affect cell count exactly as delimiter bytes. Escaped pipes are outside the subset and make the affected row ineligible rather than being split incorrectly. Table cells are intentionally literal in this slice (`inline_code` suppression), so strong/link/code inside cells do not project as inline formatting and cannot half-parse across cells. Quote/list-internal tables and full GFM uneven-row/escape semantics remain backlog.

### YAML front matter subset

YAML front matter is recognized only when the first line at document byte zero is exactly `---` followed only by trailing spaces/tabs. Leading whitespace, non-start `---`, and YAML multi-document forms do not open front matter. A later line exactly `---` plus optional trailing spaces/tabs closes the block; `...` is intentionally not a closing delimiter in this narrow slice. Empty front matter is valid, while an unclosed opening delimiter consumes through EOF. Metadata content lines are raw literal visible text: inline Markdown, list/quote/code constructs, Unicode, and whitespace-only lines are byte-preserved without semantic parsing. Because there is no metadata UI or schema layer, opening/closing delimiter lines remain visible `BlockMarker` spans. This is scanner ownership only, not YAML parsing, validation, query, or rendered metadata presentation.

### ATX subset

ATX headings allow zero to three leading spaces. One to six `#` characters form a heading when followed by whitespace or end-of-line, so empty headings are valid. Four or more leading spaces do not form a heading. A supported closing sequence is a trailing run of `#` preceded by whitespace and followed only by whitespace; the separating whitespace plus closing/trailing bytes are owned as a visible `BlockMarker`. This is a documented subset, not complete CommonMark edge handling.

## Inline tokenizer and projection

Inline tokenization is separate from block scanning. The current slice recognizes non-nested strong spans using `**open**` / `**close**`, non-nested emphasis spans using `_open_` / `_close_`, narrow single-line inline links using `[label](destination)`, and single-line backtick code spans. Inline code uses one or more backticks with an exactly matching closing run and non-empty literal content; unmatched runs remain literal. Code spans take precedence over strong/emphasis/link scanning, so link or formatting text inside code remains literal. Inline code is supported inside link labels; overlap filtering explicitly treats label-contained code as composition rather than rejecting the outer link. Strong/emphasis are supported inside labels, while strong/emphasis spanning across an entire link remain literal in this subset. Underscore delimiters bounded by ASCII alphanumeric characters on both sides are treated conservatively as literal text, so ordinary snake-case identifiers do not become emphasis. Link labels are non-empty and cannot contain nested brackets; plain labels plus the implemented non-nested strong/emphasis/inline-code forms are supported inside labels. Bracketless destinations are non-empty and reject whitespace, ASCII control bytes, and parentheses; angle destinations use `<destination>` with non-empty non-whitespace contents and are owned as one destination span including their angle bytes. Reference links, images, titles, nested brackets/parentheses, autolinks, escapes, entities, and full delimiter-run semantics remain backlog. Strong/emphasis delimiters spanning across a whole link boundary intentionally remain literal in this slice; formatting inside the label is the supported composition. Outer nested-link constructs are not supported as outer links, but an inner complete link may still be projected when the bracket layout makes it independently valid, matching the repository reference behavior for cases such as `[[x](y)](z)`.

Inline code backtick delimiters are idle-hidden and caret-expanded using the same ownership model as strong/emphasis; code content is always visible and literal. Idle projection keeps only the visible link label: `[`, `]`, `(`, `)`, and the destination are hidden. When the caret enters any canonical byte of the link construct, those syntax/destination spans become `ExpandedAtCaret`, making destination editing direct and visible. Label bytes remain visible in both states. The same hybrid rule applies inside list and quote content; link-shaped text inside fenced/indented code remains literal. Full visible-label selection expands canonical ownership to the entire link construct so deletion cannot leave dangling destination bytes. Partial visible-label selection stays inside label bytes and cannot own `]`/`(`; selections crossing into or out of the visible label fail closed with `HiddenSyntaxOwnership`. Full visible inline-code content selection owns both backtick delimiters, partial selection clamps inside content, and unsafe crossings fail closed. Nested strong/emphasis/inline-code inside labels keep their own delimiter ownership rules. Unsupported double-underscore strong text currently remains conservative literal rather than being partially parsed as emphasis.

The projection is renderer-independent and, for the implemented slice, source-covering: ordinary text, strong/emphasis delimiter/content roles, link syntax/label/destination roles, block marker/prefix bytes, blank bytes, and line endings carry explicit canonical UTF-8 byte ranges plus projected visual UTF-8 ranges or hidden state. End offsets are exclusive. Strong, emphasis, and link syntax can be idle-hidden and caret-expanded. Native renderers choose how to display or measure those spans; the core does not create DOM nodes, attributed strings, link actions, or platform text objects. The exact phase-14 contract and current affinity limitations are documented in `docs/native-projection-architecture.md`.

## Edit commands and undo

The core edit primitive is replacement of a UTF-8 byte range:

- insert is replacement of an empty range;
- delete is replacement with an empty string;
- replace is replacement of a non-empty range.

After each edit the document is rescanned and reprojected. This is deliberately simple and correct for the spike. Incremental reparsing can be introduced later behind the same API if profiling requires it.

`apply_edit` returns a transaction containing the inverse replacement needed for undo. This is a minimal transaction/inverse representation, not yet a full undo manager. Grouping, coalescing, selection restoration, IME transaction boundaries, and redo ownership belong in a later adapter-aware history layer.

## FFI direction

Initial integration uses a small C ABI plus a handwritten Swift wrapper. The first implemented surface is intentionally narrow:

- opaque document handle creation/parsing/destruction;
- canonical serialization using UTF-8 byte buffers with explicit lengths and ownership;
- byte-range insert/delete/replace application returning inverse range/replacement data for minimal undo;
- caret-dependent projected visual text extraction;
- source-covering projection span count/write extraction in a stable C struct format;
- canonical↔visual byte mapping and visual-range canonical ownership expansion.

The exact memory ownership, UTF-8, and error-code contract is documented in `platform/macos-spike/Sources/CTyporaCore/typora_core.h` and validated by `core/tests/ffi_contract.rs`. The C ABI keeps the first integration explicit and debuggable. UniFFI can be evaluated after the API stabilizes, especially if it reduces boilerplate for Swift and future platform adapters. FFI must pass bytes plus lengths, never NUL-only strings, because Markdown can contain arbitrary valid UTF-8 text. The first AppKit validation and its limitations are documented in `docs/macos-native-spike.md`.

## Relationship to the Web reference implementation

The TypeScript implementation remains the richest source of behavioral specifications and regression evidence. Cases copied into `spec/` should be platform-independent: source input, command, expected canonical source, ownership, token/projection expectations, and undo expectations. They should not reference ProseMirror nodes, browser DOM classes, CDP input methods, Electron, or web-only focus behavior.

The Rust core is not a line-by-line translation of the TypeScript implementation. The first spike is intentionally narrow: exact canonical roundtrip, scanner ownership for the selected block subset, minimal strong projection, byte-range edits, and inverse transactions. Full Markdown parity is a later staged migration driven by the specification corpus.

## Immediate next stage

The first macOS Swift/AppKit spike now exists in `platform/macos-spike/` and validates the minimal path: Rust FFI document creation, one native text surface, UTF-16/UTF-8 offset conversion, core insert/replace transactions, inverse undo, and basic idle-hidden/caret-expanded strong delimiter projection. Its remaining text-layout and IME questions are documented in `docs/macos-native-spike.md`.

The current stage should continue refining projected text layout and input ownership rather than application features. No Terminal/Todo/Calendar/Remote modules or complete application UI should be built during that work.

### Shared-core/macOS adapter transition invariant

Phases176–219 are synthesized in `docs/shared-core-macos-adapter-synthesis.md`. The next mainline slice is a lease-oriented shared-core ↔ macOS adapter boundary covering projection epoch snapshots, input/IME pending intent, undo transaction intent, and document lifecycle ownership. The contract fixture in `AdapterBoundaryContracts.swift` is deliberately non-production: leases fail closed on stale epoch, repeated consumption, unknown identity, close, or teardown. This does not activate production integration and does not claim real AppKit accessibility/cache/observer behavior.
