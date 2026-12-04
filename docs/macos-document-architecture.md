# macOS Markdown document architecture spike

## Decision: adopt `NSDocument` for the single-document spike

`NSDocument` is suitable for the custom TextKit surface when its responsibility is limited to file/lifecycle ownership. The document does not replace the Rust editing core and does not own visual projection, IME, selection, or undo behavior. The phase-49 spike therefore adopts `NSDocument` rather than continuing the temporary surface-owned document model.

## Ownership boundary

- `MarkdownDocument` (`NSDocument`) owns file URL, last-saved canonical bytes, UTF-8 validation, safe-write lifecycle, and the single window controller.
- `MarkdownDocument` embeds one `CustomTextKitInputSurface` as its editor view.
- The surface owns live editing state: Rust `CoreDocument`, projection, composition, selection, and native undo manager.
- Rust `core.serialize()` is the only editable canonical truth. `lastSavedCanonical` is immutable save baseline metadata, not a second editable document model.
- Surface menu actions are a responder-chain adapter that delegate Open/Save lifecycle work to the document. This is necessary in the narrow spike because the surface is first responder; it does not mean the surface owns file state.
- Open in this single-document spike intentionally replaces the current document contents after the existing fail-safe dirty check. Replacement clears undo, composition, selection, and transaction state. A future multi-document implementation should instead create a separate document through `NSDocumentController`.

## Lifecycle details

- Loading uses `read(from:ofType:)`, rejects invalid UTF-8, validates the decoded source by constructing a Rust core, then installs a fresh core into the editor.
- Saving uses `writeSafely(to:ofType:for:)` with `NSSaveOperation`, and `data(ofType:)` serializes the live Rust canonical bytes exactly.
- Dirty state overrides `isDocumentEdited` as exact comparison between current canonical bytes and last-saved canonical bytes. Undoing back to the saved bytes therefore makes the document clean.
- Empty documents are valid unbound documents; saving one requires an explicit path.
- Automated evidence runs the real single-document window/controller hierarchy headlessly. Menu actions are real responder routing; panel paths remain scripted in the probe.

## Migration notes for future product shell

- Multi-document creation, Open Recent, and window reuse belong to `NSDocumentController`.
- Autosave, versions, and duplication belong to `NSDocument` once change-count integration is designed for the custom undo manager.
- File watching, conflict resolution, and external-change handling belong to the document layer, not the surface.
- Unsaved-changes prompts belong to window/document close and Open replacement workflows, not keyboard or input handling. In the phase-50 spike, `MarkdownDocument` owns the decision routing. Dirty close and dirty Open replacement resolve Save / Don't Save / Cancel through the document before any replacement or close occurs. Close routing uses the document's `canClose` integration rather than a custom window delegate. Cancel preserves the open document unchanged; Don't Save permits close/replacement; Save writes canonical bytes first and only proceeds when the write succeeds. Headless evidence uses scripted decision injection, while real interactive runs fall back to a document-owned `NSAlert`.
- Formal file browser/sidebar state belongs to the product shell above document controllers.
- The custom surface must not grow file-system ownership beyond responder adaptation.

## Current evidence level and gaps

Machine evidence proves the surface is embedded in one `MarkdownDocument` window controller, open/save byte-exactness, invalid UTF-8 rejection, dirty transitions across edit/undo/redo/save, empty-document save, document replacement clearing undo state, and safe-write failure preserving the prior file. It also proves the document-owned unsaved decision matrix: dirty Open cancel/no-mutation, discard/replacement, save-then-replacement, save-failure/no-replacement; dirty close cancel/no-close, discard/close-without-write, save/write-then-close, save-failure/no-close; and clean close/direct close. Decision routing is real `NSDocument` close/Open integration; alert responses and panel paths are scripted in headless evidence. Remaining gaps are `NSDocumentController` multi-document integration, real GUI panel/alert automation, autosave/version semantics, exact standard `canClose` delegate-callback parity, file watching, conflict resolution, and formal shell UI.
