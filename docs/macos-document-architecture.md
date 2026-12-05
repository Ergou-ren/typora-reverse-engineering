# macOS Markdown document architecture spike

> **已被取代（2026-12-05）**：本文档属于"macOS 原生 + Rust 共享核心"路线，该路线已被 [ADR 0001](adr/0001-desktop-stack-and-product-direction.md) 取代，仅作为历史记录保留。

## Decision: adopt `NSDocument` for the single-document spike

`NSDocument` is suitable for the custom TextKit surface when its responsibility is limited to file/lifecycle ownership. The document does not replace the Rust editing core and does not own visual projection, IME, selection, or undo behavior. The phase-49 spike therefore adopts `NSDocument` rather than continuing the temporary surface-owned document model.

## Ownership boundary

- `MarkdownDocument` (`NSDocument`) owns file URL, last-saved canonical bytes, UTF-8 validation, safe-write lifecycle, and the single window controller.
- `MarkdownDocument` embeds one `CustomTextKitInputSurface` as its editor view.
- The surface owns live editing state: Rust `CoreDocument`, projection, composition, selection, and native undo manager.
- Rust `core.serialize()` is the only editable canonical truth. `lastSavedCanonical` is immutable save baseline metadata, not a second editable document model.
- Surface menu actions are a responder-chain adapter that delegate Open/Save lifecycle work to the document. This is necessary in the narrow spike because the surface is first responder; it does not mean the surface owns file state.
- Normal user-facing `Open…` now creates an independent `MarkdownDocument`, registers it in `NSDocumentController.shared`, and gives it its own window controller/surface/undo manager. Opening another file does not prompt to discard the current dirty document because the current document is not replaced. Programmatic `loadMarkdownDocument(from:)` remains an explicit fixture/regression API for replacement semantics; it is not user-facing Open. `New` creates an independent unbound empty document.
- Duplicate-open policy: opening the same standardized file URL again focuses the existing document's window and editor surface, does not create a second controller entry, and does not overwrite dirty in-memory bytes.

## Lifecycle details

- Loading uses `read(from:ofType:)`, rejects invalid UTF-8, validates the decoded source by constructing a Rust core, then installs a fresh core into the editor.
- Saving uses `writeSafely(to:ofType:for:)` with `NSSaveOperation`, and `data(ofType:)` serializes the live Rust canonical bytes exactly.
- Dirty state overrides `isDocumentEdited` as exact comparison between current canonical bytes and last-saved canonical bytes. Undoing back to the saved bytes therefore makes the document clean.
- Empty documents are valid unbound documents; saving one requires an explicit path.
- Automated evidence runs the real single-document window/controller hierarchy headlessly. Menu actions are real responder routing; panel paths remain scripted in the probe.

## Migration notes for future product shell

- Multi-document creation, Open Recent, and window reuse belong to `NSDocumentController`. The phase-51 spike uses `NSDocumentController.shared` for document registration and lifetime tracking. It does not use a custom subclass or `openDocument(withContentsOf:)` because the standalone spike executable has no Info.plist document-type registration; documents are therefore constructed as `MarkdownDocument` and explicitly added to the shared controller. This is sufficient architecture evidence for independent document objects/window controllers, but duplicate-open policy and Open Recent remain future shell behavior.
- Autosave, versions, and duplication belong to `NSDocument` once change-count integration is designed for the custom undo manager.
- File watching, conflict resolution, and external-change handling belong to the document layer, not the surface.
- Unsaved-changes prompts belong to window/document close and Open replacement workflows, not keyboard or input handling. In the phase-50 spike, `MarkdownDocument` owns the decision routing. Dirty close and explicit programmatic replacement resolve Save / Don't Save / Cancel through the document before any replacement or close occurs. Normal multi-document Open does not use that prompt because it does not replace the current document. Close routing uses the document's `canClose` integration rather than a custom window delegate; `canClose` reports the decision through the standard delegate callback and does not close itself directly. Cancel preserves the open document unchanged; Don't Save permits close/replacement; Save writes canonical bytes first and only proceeds when the write succeeds. Headless evidence uses scripted decision injection, while real interactive runs fall back to a document-owned `NSAlert`.
- Formal file browser/sidebar state belongs to the product shell above document controllers.
- The custom surface must not grow file-system ownership beyond responder adaptation.

## Current evidence level and gaps

Machine evidence proves the surface is embedded in one `MarkdownDocument` window controller, open/save byte-exactness, invalid UTF-8 rejection, dirty transitions across edit/undo/redo/save, empty-document save, document replacement clearing undo state, and safe-write failure preserving the prior file. It also proves the document-owned unsaved decision matrix: dirty Open cancel/no-mutation, discard/replacement, save-then-replacement, save-failure/no-replacement; dirty close cancel/no-close, discard/close-without-write, save/write-then-close, save-failure/no-close; and clean close/direct close. Decision routing is real `NSDocument` close/Open integration; alert responses and panel paths are scripted in headless evidence. Remaining gaps are Open Recent/document-type registration, real GUI panel/alert automation, autosave/version semantics, file watching, conflict resolution, and formal shell UI.
