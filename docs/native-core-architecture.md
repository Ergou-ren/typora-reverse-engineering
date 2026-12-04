# Native shared editor core architecture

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

The first vertical slice scans a narrow block set:

- paragraph lines;
- ATX headings;
- unordered list items;
- quote lines;
- fenced code blocks;
- indented code blocks, including blank-line continuation and whitespace-only blank continuation.

Block scanning is ownership-aware. In particular, math-shaped lines inside fenced or established indented code are literal content lines, not display math. The scanner is line-oriented because Markdown block ownership is line-oriented and because canonical newline bytes must round-trip. CRLF is recognized structurally as a line ending while preserving exact `\r\n` bytes; lone carriage-return normalization is not yet specified.

The scanner intentionally does not yet implement nested containers, tables, math blocks, YAML, reference definitions, or full CommonMark. Those behaviors remain specified by the Web reference implementation and should be ported only after the native editing spike validates the architecture.

## Inline tokenizer and projection

Inline tokenization is separate from block scanning. The first slice recognizes plain text and non-nested strong spans using `**open**` / `**close**` delimiter bytes. It is not a full inline Markdown parser.

The projection is renderer-independent and, for the narrow implemented slice, source-covering: ordinary text, strong delimiter/content roles, block marker/prefix bytes, blank bytes, and line endings carry explicit canonical UTF-8 byte ranges plus projected visual UTF-8 ranges or hidden state. End offsets are exclusive. A strong delimiter can be idle-hidden and caret-expanded: the core projection marks delimiter syntax spans as hidden when idle, while a caret-dependent projection can expand them. The core also exposes canonical↔visual byte mapping and structural hidden-strong ownership expansion for deletion. Native renderers choose how to display or measure those spans; the core does not create DOM nodes, attributed strings, or platform text objects. The exact phase-14 contract and current affinity limitations are documented in `docs/native-projection-architecture.md`.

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
