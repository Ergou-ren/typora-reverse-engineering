import AppKit

final class EditorController: NSObject, NSTextViewDelegate {
    private let core: CoreDocument
    private weak var textView: NSTextView?
    private weak var statusLabel: NSTextField?
    private var undoStack: [CoreEditInverse] = []
    private var applyingCoreUpdate = false

    init(core: CoreDocument) {
        self.core = core
    }

    func install(textView: NSTextView, statusLabel: NSTextField) {
        self.textView = textView
        self.statusLabel = statusLabel
        textView.delegate = self
        refreshFromCore(caretUTF8Offset: 0)
    }

    private func applyProjectionAttributes(caretUTF8Offset: Int?) {
        guard let textView, let storage = textView.textStorage else { return }
        let canonical = core.serialize()
        let selectedRange = textView.selectedRange()
        let attributed = NSMutableAttributedString(string: canonical)
        let fullRange = NSRange(location: 0, length: canonical.utf16.count)
        let baseFont = NSFont.monospacedSystemFont(ofSize: 13, weight: .regular)
        let boldFont = NSFont.monospacedSystemFont(ofSize: 13, weight: .bold)
        let hiddenFont = NSFont.monospacedSystemFont(ofSize: 0.1, weight: .regular)
        attributed.addAttributes([
            .font: baseFont,
            .foregroundColor: NSColor.labelColor,
        ], range: fullRange)

        for span in core.projectionSpans(caretUTF8Offset: caretUTF8Offset) {
            guard let range = try? utf16Range(forUTF8Range: span.start, end: span.end, in: canonical) else { continue }
            switch (span.role, span.visibility) {
            case (2, _):
                attributed.addAttributes([
                    .font: boldFont,
                    .foregroundColor: NSColor.labelColor,
                ], range: range)
            case (1, 1), (3, 1):
                attributed.addAttributes([
                    .font: hiddenFont,
                    .foregroundColor: NSColor.clear,
                ], range: range)
            case (1, 2), (3, 2):
                attributed.addAttributes([
                    .font: baseFont,
                    .foregroundColor: NSColor.systemOrange,
                ], range: range)
            default:
                break
            }
        }

        applyingCoreUpdate = true
        storage.setAttributedString(attributed)
        textView.selectedRange = selectedRange
        applyingCoreUpdate = false
    }

    private func refreshFromCore(caretUTF8Offset: Int) {
        guard let textView else { return }
        let canonical = core.serialize()
        applyingCoreUpdate = true
        textView.string = canonical
        applyingCoreUpdate = false
        if let utf16Caret = try? utf16Offset(forUTF8Offset: caretUTF8Offset, in: canonical) {
            textView.selectedRange = NSRange(location: utf16Caret, length: 0)
        }
        applyProjectionAttributes(caretUTF8Offset: caretUTF8Offset)
        statusLabel?.stringValue = "canonical UTF-8 bytes: \(canonical.utf8.count), undo transactions: \(undoStack.count)"
    }

    func textView(_ textView: NSTextView, shouldChangeTextIn affectedCharRange: NSRange, replacementString: String?) -> Bool {
        guard !applyingCoreUpdate else { return true }
        let replacement = replacementString ?? ""
        do {
            let canonical = core.serialize()
            let start = try utf8Offset(forUTF16Offset: affectedCharRange.location, in: canonical)
            let end = try utf8Offset(forUTF16Offset: affectedCharRange.location + affectedCharRange.length, in: canonical)
            let inverse = try core.applyEdit(start: start, end: end, replacement: replacement)
            undoStack.append(inverse)
            refreshFromCore(caretUTF8Offset: start + replacement.utf8.count)
        } catch {
            statusLabel?.stringValue = "edit rejected: \(error)"
        }
        return false
    }

    func textViewDidChangeSelection(_ notification: Notification) {
        guard !applyingCoreUpdate, let textView else { return }
        let canonical = core.serialize()
        let caret = (try? utf8Offset(forUTF16Offset: textView.selectedRange().location, in: canonical)) ?? 0
        applyProjectionAttributes(caretUTF8Offset: caret)
    }

    @objc func undoCoreTransaction() {
        guard let inverse = undoStack.popLast() else {
            statusLabel?.stringValue = "no core transaction to undo"
            return
        }
        do {
            _ = try core.applyEdit(start: inverse.start, end: inverse.end, replacement: inverse.replacement)
            refreshFromCore(caretUTF8Offset: inverse.start)
        } catch {
            statusLabel?.stringValue = "undo rejected: \(error)"
        }
    }
}

final class SpikeAppDelegate: NSObject, NSApplicationDelegate {
    private var window: NSWindow?
    private var controller: EditorController?

    func applicationDidFinishLaunching(_ notification: Notification) {
        do {
            let core = try CoreDocument(source: spikeInitialDocument)
            let controller = EditorController(core: core)
            self.controller = controller

            let contentView = NSView(frame: NSRect(x: 0, y: 0, width: 780, height: 520))
            let scrollView = NSScrollView(frame: NSRect(x: 20, y: 58, width: 740, height: 442))
            scrollView.hasVerticalScroller = true
            scrollView.borderType = .lineBorder
            let textView = NSTextView(frame: NSRect(x: 0, y: 0, width: 740, height: 442))
            textView.isRichText = true
            textView.usesFontPanel = false
            textView.isAutomaticQuoteSubstitutionEnabled = false
            textView.isAutomaticDashSubstitutionEnabled = false
            textView.isAutomaticTextReplacementEnabled = false
            scrollView.documentView = textView

            let undoButton = NSButton(frame: NSRect(x: 20, y: 16, width: 170, height: 28))
            undoButton.title = "Undo core transaction"
            undoButton.bezelStyle = .rounded
            undoButton.target = controller
            undoButton.action = #selector(EditorController.undoCoreTransaction)

            let statusLabel = NSTextField(labelWithString: "")
            statusLabel.frame = NSRect(x: 205, y: 20, width: 555, height: 20)
            statusLabel.lineBreakMode = .byTruncatingTail

            contentView.addSubview(scrollView)
            contentView.addSubview(undoButton)
            contentView.addSubview(statusLabel)

            let window = NSWindow(
                contentRect: NSRect(x: 120, y: 120, width: 780, height: 520),
                styleMask: [.titled, .closable, .miniaturizable, .resizable],
                backing: .buffered,
                defer: false
            )
            window.title = "Rust core/AppKit native editor spike"
            window.contentView = contentView
            window.makeKeyAndOrderFront(nil)
            self.window = window

            controller.install(textView: textView, statusLabel: statusLabel)
            NSApp.activate(ignoringOtherApps: true)
        } catch {
            let alert = NSAlert()
            alert.messageText = "Failed to start native spike"
            alert.informativeText = String(describing: error)
            alert.runModal()
            NSApp.terminate(nil)
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }
}
