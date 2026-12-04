import AppKit

final class ProjectedTextView: NSTextView {
    weak var inputController: EditorController?

    override func setMarkedText(_ string: Any, selectedRange: NSRange, replacementRange: NSRange) {
        inputController?.beginMarkedText(replacementRange: replacementRange)
        super.setMarkedText(string, selectedRange: selectedRange, replacementRange: replacementRange)
    }

    override func unmarkText() {
        let cancel = inputController?.shouldCancelMarkedTextOnUnmark() == true
        super.unmarkText()
        if cancel {
            inputController?.cancelMarkedText()
        }
    }

    override func insertText(_ string: Any, replacementRange: NSRange) {
        if inputController?.beginMarkedTextCommit(string) == true {
            super.insertText(string, replacementRange: replacementRange)
            inputController?.finishMarkedTextCommit()
            return
        }
        super.insertText(string, replacementRange: replacementRange)
    }
}

enum ProbeSelectionDirection: String {
    case none, forward, backward
}

final class EditorController: NSObject, NSTextViewDelegate {
    private struct CompositionState {
        let canonicalStart: Int
        let canonicalEnd: Int
    }

    private let core: CoreDocument
    private weak var textView: NSTextView?
    private weak var statusLabel: NSTextField?
    private var undoStack: [CoreEditInverse] = []
    private var applyingCoreUpdate = false
    private var currentCaretCanonical = 0
    private var currentSelectionCanonical: (start: Int, end: Int)?
    private var currentVisualText = ""
    private var selectionDirection: ProbeSelectionDirection = .none
    private var lastVisualSelection: NSRange?
    private var compositionState: CompositionState?
    private var markedCommitInProgress = false
    private var markedCommitCaret = 0
    private var probeEvents: [String] = []

    init(core: CoreDocument) {
        self.core = core
    }

    func install(textView: NSTextView, statusLabel: NSTextField) {
        self.textView = textView
        self.statusLabel = statusLabel
        textView.delegate = self
        if let projectedView = textView as? ProjectedTextView {
            projectedView.inputController = self
        }
        renderFromCore(caretUTF8Offset: 0, selectionCanonical: (0, 0))
    }

    private func visualUTF16Offset(forVisualUTF8Offset offset: Int, in visual: String) -> Int {
        (try? utf16Offset(forUTF8Offset: offset, in: visual)) ?? 0
    }

    private func visualNSRange(start: Int, end: Int, in visual: String) -> NSRange? {
        try? utf16Range(forUTF8Range: start, end: end, in: visual)
    }

    private func renderFromCore(caretUTF8Offset: Int, selectionCanonical: (start: Int, end: Int)? = nil) {
        guard let textView else { return }
        currentCaretCanonical = caretUTF8Offset
        currentSelectionCanonical = selectionCanonical
        let visual = core.projectedText(caretUTF8Offset: caretUTF8Offset)
        if let damage = measureVisualDamage(before: currentVisualText, after: visual) {
            probeEvents.append("visual-damage utf8:\(damage.start) before-end:\(damage.beforeEnd) after-end:\(damage.afterEnd)")
        }
        currentVisualText = visual

        let attributed = NSMutableAttributedString(string: visual)
        let fullRange = NSRange(location: 0, length: visual.utf16.count)
        let baseFont = NSFont.monospacedSystemFont(ofSize: 13, weight: .regular)
        let boldFont = NSFont.monospacedSystemFont(ofSize: 13, weight: .bold)
        attributed.addAttributes([
            .font: baseFont,
            .foregroundColor: NSColor.labelColor,
        ], range: fullRange)

        for span in core.projectionSpans(caretUTF8Offset: caretUTF8Offset) {
            guard span.visual_end > span.visual_start,
                  let range = visualNSRange(start: span.visual_start, end: span.visual_end, in: visual)
            else { continue }
            switch span.role {
            case 2:
                attributed.addAttributes([
                    .font: boldFont,
                    .foregroundColor: NSColor.labelColor,
                ], range: range)
            case 1 where span.visibility == 2, 3 where span.visibility == 2:
                attributed.addAttributes([
                    .font: baseFont,
                    .foregroundColor: NSColor.systemOrange,
                ], range: range)
            case 4:
                attributed.addAttributes([
                    .foregroundColor: NSColor.secondaryLabelColor,
                ], range: range)
            default:
                break
            }
        }

        applyingCoreUpdate = true
        textView.textStorage?.setAttributedString(attributed)
        applyingCoreUpdate = false

        let visualUTF8Caret = (try? core.visualOffset(forCanonicalOffset: caretUTF8Offset, caretUTF8Offset: caretUTF8Offset)) ?? 0
        let utf16Caret = visualUTF16Offset(forVisualUTF8Offset: visualUTF8Caret, in: visual)
        var selected = NSRange(location: utf16Caret, length: 0)
        if let selectionCanonical {
            let start = (try? core.visualOffset(forCanonicalOffset: selectionCanonical.start, caretUTF8Offset: caretUTF8Offset)) ?? visualUTF8Caret
            let end = (try? core.visualOffset(forCanonicalOffset: selectionCanonical.end, caretUTF8Offset: caretUTF8Offset)) ?? visualUTF8Caret
            let utf16Start = visualUTF16Offset(forVisualUTF8Offset: start, in: visual)
            let utf16End = visualUTF16Offset(forVisualUTF8Offset: end, in: visual)
            selected = NSRange(location: min(utf16Start, utf16End), length: abs(utf16End - utf16Start))
        }
        applyingCoreUpdate = true
        textView.selectedRange = selected
        lastVisualSelection = selected
        applyingCoreUpdate = false
        updateStatus()
    }

    private func updateStatus() {
        let canonical = core.serialize()
        statusLabel?.stringValue = "canonical UTF-8 bytes: \(canonical.utf8.count), visual UTF-16 chars: \(currentVisualText.utf16.count), undo transactions: \(undoStack.count)"
    }

    private func canonicalRange(forVisualRange range: NSRange, in visual: String) throws -> (start: Int, end: Int) {
        let visualStart = try utf8Offset(forUTF16Offset: range.location, in: visual)
        let visualEnd = try utf8Offset(forUTF16Offset: range.location + range.length, in: visual)
        let range = try core.canonicalRange(forVisualStart: visualStart, visualEnd: visualEnd, caretUTF8Offset: currentCaretCanonical)
        return (min(range.start, range.end), max(range.start, range.end))
    }

    func textView(_ textView: NSTextView, shouldChangeTextIn affectedCharRange: NSRange, replacementString: String?) -> Bool {
        guard !applyingCoreUpdate else { return true }
        if compositionState != nil || markedCommitInProgress {
            return true
        }
        let replacement = replacementString ?? ""
        do {
            let visual = textView.string
            let range = try canonicalRange(forVisualRange: affectedCharRange, in: visual)
            let inverse = try core.applyEdit(start: range.start, end: range.end, replacement: replacement)
            probeEvents.append("edit \(range.start)-\(range.end) replacement=\(replacement.debugDescription) inverse=\(inverse.start)-\(inverse.end):\(inverse.replacement.debugDescription)")
            undoStack.append(inverse)
            renderFromCore(caretUTF8Offset: range.start + replacement.utf8.count, selectionCanonical: (range.start + replacement.utf8.count, range.start + replacement.utf8.count))
        } catch {
            statusLabel?.stringValue = "edit rejected: \(error)"
        }
        return false
    }

    func textViewDidChangeSelection(_ notification: Notification) {
        guard !applyingCoreUpdate, compositionState == nil, let textView else { return }
        let visual = textView.string
        guard visual == currentVisualText else { return }
        do {
            let visualSelection = textView.selectedRange()
            if visualSelection == lastVisualSelection {
                return
            }
            let previousDirection = selectionDirection
            if visualSelection.length == 0 {
                selectionDirection = .none
            } else if let previous = lastVisualSelection {
                let visualEndLocation = visualSelection.location + visualSelection.length
                let previousEndLocation = previous.location + previous.length
                if visualSelection.location == previous.location && visualEndLocation != previousEndLocation {
                    selectionDirection = .forward
                } else if visualEndLocation == previousEndLocation && visualSelection.location != previous.location {
                    selectionDirection = .backward
                } else if visualSelection.length >= previous.length {
                    selectionDirection = .forward
                }
            } else {
                selectionDirection = .forward
            }
            let activeVisualLocation = selectionDirection == .backward
                ? visualSelection.location
                : visualSelection.location + visualSelection.length
            let visualStart = try utf8Offset(forUTF16Offset: visualSelection.location, in: visual)
            let visualEnd = try utf8Offset(forUTF16Offset: visualSelection.location + visualSelection.length, in: visual)
            let visualActive = try utf8Offset(forUTF16Offset: activeVisualLocation, in: visual)
            let canonicalStart = try core.canonicalOffset(forVisualOffset: visualStart, caretUTF8Offset: currentCaretCanonical)
            let canonicalEnd = try core.canonicalOffset(forVisualOffset: visualEnd, caretUTF8Offset: currentCaretCanonical)
            let canonicalActive = try core.canonicalOffset(forVisualOffset: visualActive, caretUTF8Offset: currentCaretCanonical)
            let selection = (min(canonicalStart, canonicalEnd), max(canonicalStart, canonicalEnd))
            let selectionChanged = currentSelectionCanonical?.start != selection.0 || currentSelectionCanonical?.end != selection.1
            if selectionChanged || canonicalActive != currentCaretCanonical || selectionDirection != previousDirection {
                renderFromCore(caretUTF8Offset: canonicalActive, selectionCanonical: (start: selection.0, end: selection.1))
            }
        } catch {
            statusLabel?.stringValue = "selection mapping rejected: \(error)"
        }
    }

    func beginMarkedText(replacementRange: NSRange) {
        guard compositionState == nil, let textView else { return }
        let range = replacementRange.location == NSNotFound ? textView.selectedRange() : replacementRange
        do {
            let canonical = try canonicalRange(forVisualRange: range, in: textView.string)
            compositionState = CompositionState(canonicalStart: canonical.start, canonicalEnd: canonical.end)
            probeEvents.append("begin-marked \(canonical.start)-\(canonical.end)")
        } catch {
            probeEvents.append("begin-marked-rejected:\(error)")
            statusLabel?.stringValue = "marked text range rejected: \(error)"
        }
    }

    func shouldCancelMarkedTextOnUnmark() -> Bool {
        compositionState != nil && !markedCommitInProgress
    }

    func cancelMarkedText() {
        guard compositionState != nil else { return }
        probeEvents.append("cancel-marked \(compositionState?.canonicalStart ?? -1)-\(compositionState?.canonicalEnd ?? -1)")
        compositionState = nil
        renderFromCore(caretUTF8Offset: currentCaretCanonical, selectionCanonical: (currentCaretCanonical, currentCaretCanonical))
    }

    func beginMarkedTextCommit(_ value: Any) -> Bool {
        guard let state = compositionState else { return false }
        let replacement: String
        if let attributed = value as? NSAttributedString {
            replacement = attributed.string
        } else if let string = value as? String {
            replacement = string
        } else {
            replacement = String(describing: value)
        }
        do {
            let inverse = try core.applyEdit(start: state.canonicalStart, end: state.canonicalEnd, replacement: replacement)
            probeEvents.append("commit-marked \(state.canonicalStart)-\(state.canonicalEnd) replacement=\(replacement.debugDescription) inverse=\(inverse.start)-\(inverse.end):\(inverse.replacement.debugDescription)")
            undoStack.append(inverse)
            compositionState = nil
            markedCommitCaret = state.canonicalStart + replacement.utf8.count
            markedCommitInProgress = true
        } catch {
            compositionState = nil
            renderFromCore(caretUTF8Offset: currentCaretCanonical)
            statusLabel?.stringValue = "marked text commit rejected: \(error)"
        }
        return true
    }

    func finishMarkedTextCommit() {
        guard markedCommitInProgress else { return }
        markedCommitInProgress = false
        renderFromCore(caretUTF8Offset: markedCommitCaret, selectionCanonical: (markedCommitCaret, markedCommitCaret))
    }

    @objc func undoCoreTransaction() {
        guard let inverse = undoStack.popLast() else {
            statusLabel?.stringValue = "no core transaction to undo"
            return
        }
        do {
            probeEvents.append("undo-apply \(inverse.start)-\(inverse.end):\(inverse.replacement.debugDescription)")
            _ = try core.applyEdit(start: inverse.start, end: inverse.end, replacement: inverse.replacement)
            renderFromCore(caretUTF8Offset: inverse.start, selectionCanonical: (inverse.start, inverse.start))
        } catch {
            statusLabel?.stringValue = "undo rejected: \(error)"
        }
    }

    func probeVisualText() -> String {
        textView?.string ?? ""
    }

    func probeAccessibilityValue() -> String {
        (textView?.accessibilityValue() as? String) ?? "<nil>"
    }

    func probeCanonicalText() -> String {
        core.serialize()
    }

    func probeMoveCaretInsideBold() {
        guard let textView, let range = textView.string.range(of: "bold") else { return }
        let utf16Location = textView.string.utf16.distance(from: textView.string.utf16.startIndex, to: range.lowerBound) + 1
        textView.selectedRange = NSRange(location: utf16Location, length: 0)
    }

    func probeCopyAll() -> String? {
        guard let textView else { return nil }
        let pasteboard = NSPasteboard.general
        let old = pasteboard.string(forType: .string)
        let oldSelection = textView.selectedRange()
        textView.selectAll(nil)
        textView.copy(nil)
        let copied = pasteboard.string(forType: .string)
        if let old {
            pasteboard.clearContents()
            pasteboard.setString(old, forType: .string)
        }
        textView.selectedRange = oldSelection
        return copied
    }

    func probeMoveCaretToEnd() {
        textView?.selectedRange = NSRange(location: textView?.string.utf16.count ?? 0, length: 0)
    }

    func probeSelectionDirection() -> String {
        selectionDirection.rawValue
    }

    func probeStatus() -> String {
        statusLabel?.stringValue ?? ""
    }

    func drainProbeEvents() -> [String] {
        let events = probeEvents
        probeEvents.removeAll()
        return events
    }
}

final class SpikeAppDelegate: NSObject, NSApplicationDelegate {
    private var window: NSWindow?
    private var controller: EditorController?
    var uiProbePath: String?

    func applicationDidFinishLaunching(_ notification: Notification) {
        do {
            let core = try CoreDocument(source: spikeInitialDocument)
            let controller = EditorController(core: core)
            self.controller = controller

            let contentView = NSView(frame: NSRect(x: 0, y: 0, width: 780, height: 520))
            let scrollView = NSScrollView(frame: NSRect(x: 20, y: 58, width: 740, height: 442))
            scrollView.hasVerticalScroller = true
            scrollView.borderType = .lineBorder
            let textView = ProjectedTextView(frame: NSRect(x: 0, y: 0, width: 740, height: 442))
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
            window.title = "Rust core/AppKit projected editor spike"
            window.contentView = contentView
            window.makeKeyAndOrderFront(nil)
            self.window = window

            controller.install(textView: textView, statusLabel: statusLabel)
            NSApp.activate(ignoringOtherApps: true)
            if uiProbePath != nil {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in
                    self?.runUIProbeStep1()
                }
            }
        } catch {
            let alert = NSAlert()
            alert.messageText = "Failed to start native spike"
            alert.informativeText = String(describing: error)
            alert.runModal()
            NSApp.terminate(nil)
        }
    }

    private func writeProbeLine(_ line: String) {
        guard let path = uiProbePath else { return }
        let data = (line + "\n").data(using: .utf8)!
        if let handle = FileHandle(forWritingAtPath: path) {
            handle.seekToEndOfFile()
            handle.write(data)
            try? handle.close()
        } else {
            try? data.write(to: URL(fileURLWithPath: path))
        }
    }

    private func runUIProbeStep1() {
        guard let controller else { return }
        if let path = uiProbePath { try? FileManager.default.removeItem(atPath: path) }
        writeProbeLine("initial-visual=\(controller.probeVisualText().debugDescription)")
        writeProbeLine("initial-accessibility=\(controller.probeAccessibilityValue().debugDescription)")
        writeProbeLine("initial-copy=\((controller.probeCopyAll() ?? "<nil>").debugDescription)")
        controller.probeMoveCaretInsideBold()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in
            self?.runUIProbeStep2()
        }
    }

    private func runUIProbeStep2() {
        guard let controller, let window, let textView = window.contentView?.subviews.compactMap({ ($0 as? NSScrollView)?.documentView as? ProjectedTextView }).first else { return }
        writeProbeLine("expanded-visual=\(controller.probeVisualText().debugDescription)")
        writeProbeLine("expanded-accessibility=\(controller.probeAccessibilityValue().debugDescription)")
        writeProbeLine("expanded-copy=\((controller.probeCopyAll() ?? "<nil>").debugDescription)")
        controller.probeMoveCaretToEnd()
        textView.insertText("X", replacementRange: textView.selectedRange())
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in
            self?.runUIProbeStep2b()
        }
    }

    private func runUIProbeStep2b() {
        guard let controller, let window, let textView = window.contentView?.subviews.compactMap({ ($0 as? NSScrollView)?.documentView as? ProjectedTextView }).first else { return }
        writeProbeLine("ascii-insert-visual=\(controller.probeVisualText().debugDescription)")
        writeProbeLine("ascii-insert-canonical=\(controller.probeCanonicalText().debugDescription)")
        textView.deleteBackward(nil)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in
            self?.runUIProbeStep2c()
        }
    }

    private func runUIProbeStep2c() {
        guard let controller, let window, let textView = window.contentView?.subviews.compactMap({ ($0 as? NSScrollView)?.documentView as? ProjectedTextView }).first else { return }
        writeProbeLine("ascii-delete-visual=\(controller.probeVisualText().debugDescription)")
        writeProbeLine("ascii-delete-canonical=\(controller.probeCanonicalText().debugDescription)")
        controller.probeMoveCaretToEnd()
        textView.setMarkedText("z", selectedRange: textView.selectedRange(), replacementRange: textView.selectedRange())
        textView.setMarkedText("zh", selectedRange: textView.selectedRange(), replacementRange: textView.markedRange())
        textView.setMarkedText("zhong", selectedRange: textView.selectedRange(), replacementRange: textView.markedRange())
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in
            self?.runUIProbeStep3()
        }
    }

    private func runUIProbeStep3() {
        guard let controller, let window, let textView = window.contentView?.subviews.compactMap({ ($0 as? NSScrollView)?.documentView as? ProjectedTextView }).first else { return }
        writeProbeLine("marked-visual=\(controller.probeVisualText().debugDescription)")
        textView.insertText("中", replacementRange: textView.selectedRange())
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in
            self?.runUIProbeStep4()
        }
    }

    private func runUIProbeStep4() {
        guard let controller else { return }
        writeProbeLine("committed-visual=\(controller.probeVisualText().debugDescription)")
        writeProbeLine("committed-canonical=\(controller.probeCanonicalText().debugDescription)")
        writeProbeLine("status=\(controller.probeStatus().debugDescription)")
        for event in controller.drainProbeEvents() { writeProbeLine("event=\(event)") }
        controller.undoCoreTransaction()
        writeProbeLine("undo-visual=\(controller.probeVisualText().debugDescription)")
        writeProbeLine("undo-canonical=\(controller.probeCanonicalText().debugDescription)")
        for event in controller.drainProbeEvents() { writeProbeLine("undo-event=\(event)") }
        writeProbeLine("undo-status=\(controller.probeStatus().debugDescription)")
        runIMECancellationAndMiddleProbe(controller: controller)
    }


    private func runIMECancellationAndMiddleProbe(controller: EditorController) {
        guard let window, let textView = window.contentView?.subviews.compactMap({ ($0 as? NSScrollView)?.documentView as? ProjectedTextView }).first else { return }
        controller.probeMoveCaretToEnd()
        textView.setMarkedText("cancel", selectedRange: textView.selectedRange(), replacementRange: textView.selectedRange())
        writeProbeLine("cancel-marked-visual=\(controller.probeVisualText().debugDescription)")
        textView.setMarkedText("", selectedRange: textView.selectedRange(), replacementRange: textView.markedRange())
        controller.cancelMarkedText()
        writeProbeLine("cancel-visual=\(controller.probeVisualText().debugDescription)")
        writeProbeLine("cancel-canonical=\(controller.probeCanonicalText().debugDescription)")

        if let paragraph = controller.probeVisualText().range(of: "Paragraph") {
            let visual = controller.probeVisualText()
            let startUTF16 = visual.utf16.distance(from: visual.utf16.startIndex, to: paragraph.lowerBound) + 2
            let replaceRange = NSRange(location: startUTF16, length: 1)
            textView.selectedRange = replaceRange
            textView.setMarkedText("x", selectedRange: replaceRange, replacementRange: replaceRange)
            textView.insertText("X", replacementRange: replaceRange)
        }
        writeProbeLine("middle-commit-visual=\(controller.probeVisualText().debugDescription)")
        writeProbeLine("middle-commit-canonical=\(controller.probeCanonicalText().debugDescription)")

        controller.probeMoveCaretInsideBold()
        controller.textViewDidChangeSelection(Notification(name: Notification.Name("probe-selection")))
        if let bold = controller.probeVisualText().range(of: "bold") {
            let visual = controller.probeVisualText()
            let startUTF16 = visual.utf16.distance(from: visual.utf16.startIndex, to: bold.lowerBound) + 1
            let replaceRange = NSRange(location: startUTF16, length: 1)
            textView.selectedRange = replaceRange
            textView.setMarkedText("z", selectedRange: replaceRange, replacementRange: replaceRange)
            textView.insertText("中", replacementRange: replaceRange)
        }
        writeProbeLine("strong-commit-visual=\(controller.probeVisualText().debugDescription)")
        writeProbeLine("strong-commit-canonical=\(controller.probeCanonicalText().debugDescription)")

        if let emoji = controller.probeVisualText().range(of: "😄") {
            let visual = controller.probeVisualText()
            let caretUTF16 = visual.utf16.distance(from: visual.utf16.startIndex, to: emoji.upperBound)
            textView.selectedRange = NSRange(location: caretUTF16, length: 0)
            controller.textViewDidChangeSelection(Notification(name: Notification.Name("probe-selection")))
        }
        if let emoji = controller.probeVisualText().range(of: "😄") {
            let visual = controller.probeVisualText()
            let caretUTF16 = visual.utf16.distance(from: visual.utf16.startIndex, to: emoji.upperBound)
            let caretRange = NSRange(location: caretUTF16, length: 0)
            textView.selectedRange = caretRange
            textView.setMarkedText("h", selectedRange: caretRange, replacementRange: caretRange)
            textView.insertText("好", replacementRange: caretRange)
        }
        writeProbeLine("unicode-adjacent-commit-visual=\(controller.probeVisualText().debugDescription)")
        writeProbeLine("unicode-adjacent-commit-canonical=\(controller.probeCanonicalText().debugDescription)")

        textView.selectedRange = NSRange(location: 20, length: 0)
        controller.textViewDidChangeSelection(Notification(name: Notification.Name("probe-selection")))
        textView.selectedRange = NSRange(location: 18, length: 2)
        controller.textViewDidChangeSelection(Notification(name: Notification.Name("probe-selection")))
        writeProbeLine("backward-selection-direction=\(controller.probeSelectionDirection())")
        textView.selectedRange = NSRange(location: 18, length: 0)
        controller.textViewDidChangeSelection(Notification(name: Notification.Name("probe-selection")))
        textView.selectedRange = NSRange(location: 18, length: 2)
        controller.textViewDidChangeSelection(Notification(name: Notification.Name("probe-selection")))
        writeProbeLine("forward-selection-direction=\(controller.probeSelectionDirection())")

        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in
            guard let self, let controller = self.controller else { return }
            self.writeProbeLine("final-visual=\(controller.probeVisualText().debugDescription)")
            self.writeProbeLine("final-canonical=\(controller.probeCanonicalText().debugDescription)")
            for event in controller.drainProbeEvents() { self.writeProbeLine("late-event=\(event)") }
            self.writeProbeLine("ui-probe=DONE")
            NSApp.terminate(nil)
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }
}
