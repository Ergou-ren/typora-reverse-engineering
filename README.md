# typora-reverse-engineering

**Pica** is a Markdown workbench for technical writers on Apple silicon Macs.

[中文上手指南](docs/user-guide.md) · [第三方软件声明](app/THIRD_PARTY_NOTICES.txt) · [下载 Pica v0.9.0-alpha.1](https://github.com/Ergou-ren/typora-reverse-engineering/releases/tag/v0.9.0-alpha.1)

## Project background

Clean-room reverse-engineering research, behavior specifications, and controlled experiment harness for recreating Typora-like Markdown editing.

This repository records externally observable behavior, interoperability requirements, and controlled experiments. It is not a distribution of Typora and must not contain copied proprietary implementation, themes, icons, text assets, license logic, or activation bypass material.

## Product direction

The product is a writing-first workbench for technical writers, built with **Tauri 2 + Rust backend + React + CodeMirror 6**, macOS first. The earlier "native macOS + Rust shared core" route is superseded. See [ADR 0001: product direction and desktop stack](docs/adr/0001-desktop-stack-and-product-direction.md) for the decision, performance budget, and the status of every existing asset.

Contributors should read the [development guide](docs/development-guide.md) and the [roadmap](docs/roadmap.md) before starting work.

- `app/` — Pica desktop application, including the editor, readers, diagrams and data tables.

  User-level files in the app config dir: `keybindings.json` is a
  hand-edited contract ([ADR 0002](docs/adr/0002-commands-and-keybindings.md)); **`settings.json`
  is not** — it is an internal versioned format written only by the app
  (validation drops unknown keys and invalid values silently), and the
  preferences window is its supported editor. Same for `session.json` in
  the app data dir (ADR 0004 §2.8).
- `prototype/` — frozen Electron/Milkdown behavior reference.
- `core/`, `platform/macos-spike/` — archived native-route experiments.
- Behavior specifications (R03–R10), `spec/`, `fixtures/`, and `evidence/` remain the acceptance reference for the new editor.

The milestone and findings below are kept as research history. Implementation recommendations in them that conflict with ADR 0001 (for example the ProseMirror source-preserving document tree) are superseded; the observed Typora behavior is still valid.

## Research milestones

Completed **R03: hybrid/source mode synchronization behavior**, **R04: input-time transformation rules**, **R05: caret/selection behavior rules**, **R06: undo/redo consistency rules**, **R09: table editing behavior**, **R10: image insertion/resource paths**, the first-pass clean-room document model design, a runnable **P0 structured-editor architecture prototype**, canonical block identity tracking, the first R03 round-trip regression matrix, the first custom input-transformation batch, the first active inline-delimiter expansion layer, a tested inline-token position-model proof of concept, a browser-verified single-paragraph `mdSyntax` integration spike, controlled inline-delimiter deletion rules, a Milkdown schema-migration architecture decision, and the first token-editor transaction matrix.

Key artifacts:

- [ADR 0001: product direction and desktop stack](docs/adr/0001-desktop-stack-and-product-direction.md)
- [Development guide (开发规约)](docs/development-guide.md)
- [Roadmap (路线图)](docs/roadmap.md)
- [Clean-room feature and UI behavior specification](docs/clean-room-spec.md)
- [Global reverse-engineering roadmap](docs/reverse-engineering-roadmap.md)
- [R03 mode synchronization matrix](docs/r03-mode-sync-matrix.md)
- [R03 bounded static evidence index](docs/r03-static-evidence-index.md)
- [R05 caret and selection behavior rules](docs/r05-cursor-selection-rules.md)
- [R05 bounded static evidence index](docs/r05-static-evidence-index.md)
- [R06 undo/redo consistency rules](docs/r06-undo-redo-rules.md)
- [R06 bounded static evidence index](docs/r06-static-evidence-index.md)
- [R04 input-time transformation matrix](docs/r04-input-transform-matrix.md)
- [R04 bounded static evidence index](docs/r04-static-evidence-index.md)
- [Clean-room document model design](docs/document-model-design.md)
- [R09 table editing behavior](docs/table-editing.md)
- [R10 image insertion and resource-path behavior](docs/image-path-rules.md)
- [P0 editor prototype architecture assessment](docs/p0-editor-prototype.md)
- [Source preservation adapter](docs/source-preservation-adapter.md)
- [Canonical block identity and transaction-aware preservation](docs/canonical-block-identity.md)
- [Round-trip regression matrix](docs/roundtrip-regression-matrix.md)
- [Input-time transformation implementation](docs/input-transformation-implementation.md)
- [Inline delimiter expansion implementation](docs/inline-expansion-implementation.md)
- [Inline token document model proof of concept](docs/inline-token-model.md)
- [Single-paragraph inline token integration spike](docs/single-paragraph-token-spike.md)
- [Inline delimiter deletion behavior rules](docs/delimiter-deletion-rules.md)
- [Milkdown schema migration investigation](docs/milkdown-schema-migration-investigation.md)
- [Token editor transaction matrix](docs/token-transaction-matrix.md)
- [Workbench UI design specification](docs/workbench-ui-design.md)
- [Workbench shell HTML prototype](design/workbench-shell.html)
- [Runnable P0 prototype](prototype/)
- [Controlled Markdown fixtures](fixtures/)
- [macOS controlled experiment harness](experiments/)
- [Screenshot evidence](evidence/screenshots/)

## Historical research findings

- Typora macOS 1.14.16 is a native Cocoa/WebKit hybrid application, not Electron.
- Hybrid mode is structured rich-text editing over Markdown, not a separate Markdown editor plus preview.
- Entering source mode without edits preserves controlled source text exactly across valid, malformed, inline, and long-line fixtures.
- Malformed inline Markdown is preserved literally; an unclosed fenced code block can still become an interactive code block.
- Hybrid edits are asynchronously synchronized. In controlled tests, switching modes after 0.2–1.0 seconds lost a simple edit, while waiting 1.2 seconds preserved it. Explicit save preserved the edit even at 0.2 seconds and protected it across an immediate mode switch.
- Undo crosses modes for simple edits; redo did not cross modes in the tested sequences.
- Source mode is a CodeMirror-based editor surface with soft wrapping, line numbers, whitespace display, active-line styling, bracket pairing, and Markdown-list indentation behavior.
- Caret mapping includes hidden Markdown delimiter positions and cannot be implemented as simple visible-text offset mapping.
- Inline delimiters are hidden by default but revealed for the active/local inline construct; block-level markers remain structural and are not revealed as editable source text in hybrid mode.
- In simple inline cases, arrow-key caret movement follows source offsets through hidden delimiters. Block-content start has special asymmetric clamping behavior.
- Selections did not survive mode switches in controlled single-line tests; they collapsed to the right/end boundary.
- Undo is asymmetric across modes: hybrid mode exposes global document undo, while source-mode undo remains local to source edits. After returning to hybrid, undo is LIFO across edit origins.
- Redo works in the same mode/surface but did not cross a mode switch; saving does not clear hybrid undo history.
- Typed Markdown is not equivalent to reparsing final Markdown after every keystroke: Enter is a structural commit boundary, headings convert late, while lists/quotes and complete inline constructs transform live.
- Recommended architecture: a source-preserving structured Markdown document tree with separate hybrid/source projections, explicit position mapping, transactional input transformations, and split global/source-local undo.
- Inline math, highlight, subscript, superscript, autolink, emoji, strict parsing, and extended pairing are preference-sensitive behavior areas.
- Tables are rectangular structured objects with per-column alignment metadata; structural row/column commands, row-major Tab navigation, end-of-table row creation, and pipe escaping are externally observable requirements.
- Images are semantic expandable objects with distinct parse/resolution states; paste behavior differs for image data vs file references, and tested copy/move operations rewrite destinations to absolute paths.
- The P0 prototype validates ProseMirror as a plausible structured canonical tree and demonstrates asymmetric source-local vs hybrid-global undo using a replace transaction.
- Canonical block identity tracking now uses ProseMirror object identity as conservative stable block identity: untouched valid, malformed, inline, and long-line R03 fixtures round-trip byte-for-byte, and localized edits keep unrelated top-level blocks clean while semantic/LCS alignment remains a fallback.
- The prototype now has a custom input-transformation layer: ATX headings and horizontal rules use Enter as a structural boundary, simple typed links/images become structured inline objects, and newly created bullets/horizontal rules serialize with hyphen-oriented Markdown spelling.
- The prototype now visually expands active inline delimiters for bold, italic, inline code, strikethrough, and links without mutating document content.
- A standalone inline-token proof of concept now models hidden Markdown delimiters as real logical caret stops and validates the R05 strong/link/code mapping examples.
- A raw-ProseMirror single-paragraph spike now proves real per-character `mdSyntax` nodes can be traversed by arrow keys, expanded only while active, serialized exactly, retokenized after delimiter deletion, and restored by undo.
- Controlled Typora probes show Backspace/Delete removes individual hidden delimiter characters rather than unwrapping the whole inline construct; remaining source is then reinterpreted according to the surviving token structure.
- Schema investigation rejects a simple additive Milkdown `mdSyntax` migration: correct implementation requires a token-authoritative inline editing layer that owns parsing, serialization, input, deletion, and undo semantics.
- The token-editor transaction matrix now shows delimiter-run-aware typed strong/link input can become real syntax nodes, remain literal while incomplete, and undo as a coherent input unit after a history gap; paste, nesting, and multi-paragraph scaling remain open.

## Repository layout

```text
docs/       behavior specifications, roadmap, evidence-backed matrices
experiments/ controlled macOS/Typora probe scripts
fixtures/    controlled Markdown inputs used by probes
app/         Pica desktop app built with Tauri 2, React and CodeMirror 6
prototype/   frozen Electron/Milkdown behavior reference
core/        archived Rust Markdown core (native route, superseded)
platform/    archived Swift/AppKit spike (native route, superseded)
spec/        platform-independent behavior cases
design/      UI design prototypes
evidence/    screenshots and other retained evidence artifacts
```

## Experiment harness status

The scripts in `experiments/` are evidence-preserving research artifacts, not a polished portable test suite. They were run on a macOS VM with Typora installed at `/Users/devin/Applications/Typora.app` and controlled files under `/Users/devin/repos/typora-ui-demo`.

Use them primarily to understand the probe methodology. Before rerunning, review the hard-coded paths and close unrelated Typora windows. Do not use them against documents that matter.

## Legal and clean-room boundary

This project is for lawful interoperability research and independent reimplementation planning. It does not analyze or bypass Typora licensing/activation. Implementation work should use the behavior specifications and independently written code rather than copying Typora resources or proprietary implementation details.

## License

Copyright (c) 2026-2027 Ergou-ren.

**Pica** is licensed under the **[PolyForm Noncommercial License 1.0.0](LICENSE)** (`PolyForm-Noncommercial-1.0.0`), as recorded in [ADR 0007](docs/adr/0007-project-license.md).

- **Noncommercial use**: Free to use, modify, and redistribute for personal, educational, research, and other noncommercial purposes under the terms of [`LICENSE`](LICENSE).
- **Commercial use**: Any commercial use requires a separate written commercial license from the copyright holder (`Ergou-ren`).
- **Third-party software**: Pica bundles permissive third-party dependencies along with approved exceptions (`elkjs` under `EPL-2.0` and `libgit2` under `GPL-2.0-only WITH GCC-exception-2.0`). See [`app/THIRD_PARTY_NOTICES.txt`](app/THIRD_PARTY_NOTICES.txt) for upstream notices and source availability.
