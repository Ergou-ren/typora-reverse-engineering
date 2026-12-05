# macOS native editor spike

> **已被取代（2026-12-05）**：本文档属于"macOS 原生 + Rust 共享核心"路线，该路线已被 [ADR 0001](adr/0001-desktop-stack-and-product-direction.md) 取代，仅作为历史记录保留。

## Scope

`platform/macos-spike/` is a deliberately small architecture-validation spike, not a product app shell. It verifies this vertical path:

Rust shared core → C ABI → handwritten Swift wrapper → projected AppKit text storage → visual UTF-16/canonical UTF-8 mapping → core byte-range insert/delete/replace → reprojection → inverse-transaction undo → programmatic marked-text commit.

It does not use Qt, WebKit, WKWebView, Electron, or a browser DOM. It does not implement Terminal/Todo/Calendar/Remote modules or a complete editor UI.

## Layout

- `core/`: Rust shared core, source-covering projection, C ABI exports, FFI contract tests.
- `platform/macos-spike/Sources/CTyporaCore/`: C header and SwiftPM system-library module map.
- `platform/macos-spike/Sources/macos-spike/`: handwritten Swift wrapper, UTF offset conversion, projected `NSTextView` spike, custom TextKit/NSView prototype, and command-line integration self-test.
- `platform/macos-spike/Scripts/build-and-test.sh`: builds the Rust static library, relinks the Swift executable against it, and runs the command-line self-test.
- `evidence/macos-native-spike/`: automated UI probe log, copy/accessibility evidence, and historical screenshots.

## FFI and projection contract

The ABI now exposes:

- opaque document create/parse/free;
- canonical serialization;
- byte-range insert/delete/replace through `typora_core_document_apply_edit` and convenience wrappers;
- inverse edit range plus inverse replacement bytes for minimal undo;
- caret-dependent projected visual text;
- source-covering projection span count/write queries;
- canonical↔visual point mapping;
- visual-range→canonical-edit-range mapping with idle-hidden strong ownership expansion.

Strings are UTF-8 bytes passed as pointer plus length, never NUL-only C strings. Span canonical and visual end offsets are exclusive UTF-8 byte offsets. Visual offsets refer to the projected text for the same caret state. Document pointers and returned byte buffers have explicit ownership and exact-once free functions.

The detailed projection, affinity, hidden-syntax ownership, IME, and text-surface route analysis is in `docs/native-projection-architecture.md`.

## What the spike proves

The command-line integration test (`macos-spike --self-test`) validates:

1. Rust FFI canonical roundtrip for the initial document containing `# Title`, a paragraph, `hello **bold**`, a list item, and Chinese/emoji text.
2. UTF-16/AppKit-style offsets map to UTF-8 byte offsets correctly around ASCII, CJK, and emoji; reverse conversion also works.
3. Idle projected visual text omits `**`; caret-expanded projection contains it intentionally.
4. Visual UTF-16 endpoints map through visual UTF-8 to canonical UTF-8 for insert/delete/replace.
5. Selecting all visible strong content expands the canonical edit range to own hidden delimiters instead of leaving dangling syntax.
6. Core inverse transactions restore exact canonical source and visual projection.
7. A minimal custom TextKit/NSView input surface can own projected text and marked-text callbacks explicitly.

The automated UI probe (`macos-spike --ui-probe <log>`) validates ordinary editing plus phase-15 IME/affinity/damage cases:

- idle `NSTextView` visual storage is `# Title\n\nParagraph text.\nhello bold\n- item\n中文 😄 text` and contains no `**`;
- idle `accessibilityValue()` and pasteboard copy also contain no `**`;
- caret entry into strong content reprojects storage/accessibility to include `**bold**` intentionally;
- multi-stage `setMarkedText` remains visual marked text rather than canonical content, while cancellation does not pollute canonical source;
- committing `insertText` creates exactly one core transaction in end/middle/strong/Unicode-adjacent scenarios, preserves canonical Markdown, reprojects visual text, and inverse undo restores both canonical and visual states;
- narrow visual-damage application, post-cancellation ordinary-input regression, keyboard forward/backward direction, real Pinyin lifecycle evidence, and the mouse-direction limitation are logged as architecture evidence.

Authoritative evidence: `evidence/macos-native-spike/projection-ui-probe.log` and `evidence/macos-native-spike/gui-evidence.log`.

## Remaining limitations

This is still a spike:

- every edit/selection-driven reprojection refreshes the full visual string;
- selection direction, anchor affinity, and grapheme-level caret behavior are not final;
- real macOS Pinyin composition/commit/cancellation is now evidenced in `evidence/macos-native-spike/real-ime-probe.log`; input-method-generated complex replacement ranges remain unproven because observed events use `NSNotFound`;
- undo has no grouping/coalescing/redo;
- paste shortcuts and full application menus are absent;
- block-level layout, inline widgets, accessibility customization, scrolling performance, and fine-grained TextKit damage are absent;
- the custom TextKit surface is only a minimal input/projection prototype, not a working editor.

`NSTextView` is provisionally retained for the next narrow iteration because it exposed real copy/accessibility/edit/marked-text behavior quickly. It is not yet accepted as final architecture. The decision matrix and custom TextKit comparison are in `docs/native-projection-architecture.md`.

## Build and verification commands

```bash
# Rust core and FFI contract
cd core
cargo test
cargo fmt --check
cargo clippy --all-targets -- -D warnings

# Swift/AppKit spike; also runs command-line integration self-test
cd platform/macos-spike
./Scripts/build-and-test.sh

# Automated UI probe
./.build/debug/macos-spike --ui-probe /tmp/macos-spike-ui-probe.log

# Manual GUI
./.build/debug/macos-spike
```

## Next recommended step

Do not add app modules or broad Markdown features yet. The next native spike should test real IME sequences, selection direction/affinity, deletion/copy ownership around hidden syntax, and incremental/fine-grained reprojection. If `NSTextView` fights those semantics, promote the custom TextKit surface to the main line.
