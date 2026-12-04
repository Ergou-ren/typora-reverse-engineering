# macOS native editor spike

## Scope

`platform/macos-spike/` is a deliberately small architecture-validation spike, not a product app shell. It verifies this vertical path:

Rust shared core → C ABI → handwritten Swift wrapper → AppKit `NSTextView` → UTF-16/UTF-8 selection conversion → core byte-range insert/delete/replace → projection-driven delimiter rendering → inverse-transaction undo.

It does not use Qt, WebKit, WKWebView, Electron, or a browser DOM. It does not implement Terminal/Todo/Calendar/Remote modules or a complete editor UI.

## Layout

- `core/`: Rust shared core plus C ABI exports and FFI contract tests.
- `platform/macos-spike/Sources/CTyporaCore/`: C header and SwiftPM system-library module map.
- `platform/macos-spike/Sources/macos-spike/`: handwritten Swift wrapper, UTF offset conversion, command-line integration self-test, and one-window AppKit spike.
- `platform/macos-spike/Scripts/build-and-test.sh`: builds the Rust static library, then runs `swift build` with the local static-library link path.
- `evidence/macos-native-spike/`: GUI screenshots and manual/accessibility evidence log.

## FFI contract

The initial ABI is intentionally small and explicit:

- opaque document create/parse/free;
- canonical serialization;
- byte-range insert/delete/replace through `typora_core_document_apply_edit` and convenience wrappers;
- inverse edit range plus inverse replacement bytes for minimal undo;
- projection span count/write queries for strong syntax spans.

Strings are UTF-8 bytes passed as pointer plus length, never NUL-only C strings. Document pointers and returned byte buffers have explicit ownership and exact-once free functions. Error codes are stable small integers rather than platform exceptions: invalid argument, invalid UTF-8, invalid edit range, non-boundary UTF-8 edit offset, and insufficient output capacity are distinct.

This ABI is appropriate for the spike because it is debuggable and exposes ownership directly. UniFFI remains a possible later convenience layer, but adopting it now would hide exactly the memory/offset contract this spike needed to validate.

## What the spike proves

The command-line integration test (`macos-spike --self-test`) validates:

1. Rust FFI canonical roundtrip for the initial document containing `# Title`, a paragraph, `hello **bold**`, a list item, and Chinese/emoji text.
2. UTF-16/AppKit-style offsets map to UTF-8 byte offsets correctly around ASCII, CJK, and emoji; reverse conversion also works.
3. Insert, delete, and replace operations are applied by the Rust core as the canonical authority rather than by mutating a private Swift copy.
4. The inverse transaction restores the exact prior canonical source.
5. Strong delimiter projection spans are idle-hidden when no caret is inside the strong construct and caret-expanded when the caret is inside it.

GUI/accessibility evidence in `evidence/macos-native-spike/gui-evidence.log` additionally validates:

- the one-window AppKit executable launches without a web view;
- typing at document end is routed through the core edit command and updates canonical byte count/undo transaction count;
- the spike undo button applies the core inverse transaction and restores exact source;
- the visual projection hides `**` delimiters when idle and shows orange delimiter text when the caret enters the strong content.

## Rendering approach and limitations

The spike renders canonical text in a standard rich-text `NSTextView` and applies projection attributes to delimiter byte ranges. Idle-hidden delimiters use transparent color and a near-zero font size; caret-expanded delimiters use normal-size orange text.

This proves that core projection spans can drive native rendering, but it is not final typography. Near-zero font size is an approximation, not true zero-width glyph removal, and it can still affect line layout at a tiny scale. A production-quality editor will likely need a custom TextKit layout manager or a custom text surface that can truly suppress/reinsert glyph runs without changing canonical source offsets.

`NSTextView` was useful for this spike because it supplied immediate native editing, selection, accessibility, and rendering with little code. It is not yet proven sufficient for the final hybrid editor. Open questions include exact hidden-syntax layout, composed-text/IME lifecycle control, fine-grained selection mapping in projected text, custom inline widgets, block-level layout, and performance in large documents.

## Editing-path limitations

The delegate intercepts `NSTextView.shouldChangeTextIn`, converts the UTF-16 selection range to UTF-8 byte offsets, applies the edit in Rust, and then refreshes the text view from canonical source. This validates the core-authority path, but it is intentionally coarse:

- every edit refreshes the full string;
- selection restoration is byte-offset based only and does not yet preserve affinity or grapheme-level nuances;
- undo is a simple inverse-transaction stack with no grouping/coalescing/redo;
- paste shortcuts, full application menus, and IME composition are not implemented;
- browser/Web IME problems are irrelevant here, but native IME behavior remains unproven and must be designed against AppKit text-input APIs.

Synthetic GUI Unicode typing and Cmd+V paste were unreliable in the automation environment because the spike has no full menu/IME integration. Non-ASCII conversion and Unicode insertion are therefore covered by the executable self-test rather than claimed as GUI evidence.

## Build and verification commands

```bash
# Rust core and FFI contract
cd core
cargo test
cargo fmt --check
cargo clippy --all-targets -- -D warnings

# Swift/AppKit spike
cd platform/macos-spike
./Scripts/build-and-test.sh
./.build/debug/macos-spike --self-test

# Manual GUI evidence
./.build/debug/macos-spike
```

## Next recommended step

The next spike should focus on the text-layout boundary rather than app features: replace attribute-only delimiter hiding with a small custom TextKit layout/projection surface, while keeping the same Rust core ABI. In parallel, define native IME and marked-text behavior tests before expanding Markdown coverage.
