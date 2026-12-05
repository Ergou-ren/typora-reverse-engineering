import AppKit

private func inputValueDescription(_ value: Any) -> String {
    if let attributed = value as? NSAttributedString {
        return attributed.string
    }
    if let string = value as? String {
        return string
    }
    return String(describing: value)
}

final class ProjectedTextView: NSTextView {
    weak var inputController: EditorController?

    override func setMarkedText(_ string: Any, selectedRange: NSRange, replacementRange: NSRange) {
        inputController?.noteSurfaceEvent("set-marked value=\(inputValueDescription(string).debugDescription) selected=\(selectedRange.location),\(selectedRange.length) replacement=\(replacementRange.location),\(replacementRange.length) marked=\(markedRange().location),\(markedRange().length)")
        let emptyCancellation = inputController?.isEmptyMarkedTextCancellation(string, replacementRange: replacementRange) == true
        if !emptyCancellation {
            inputController?.beginMarkedText(replacementRange: replacementRange)
        }
        super.setMarkedText(string, selectedRange: selectedRange, replacementRange: replacementRange)
        if emptyCancellation {
            inputController?.cancelMarkedText()
        }
    }

    override func unmarkText() {
        inputController?.noteSurfaceEvent("unmark marked=\(markedRange().location),\(markedRange().length)")
        let cancel = inputController?.shouldCancelMarkedTextOnUnmark() == true
        if cancel {
            let range = markedRange()
            if range.location != NSNotFound && range.length > 0 {
                super.setMarkedText("", selectedRange: selectedRange(), replacementRange: range)
            }
            inputController?.cancelMarkedText()
        }
        super.unmarkText()
    }

    override func insertText(_ string: Any, replacementRange: NSRange) {
        inputController?.noteSurfaceEvent("insert-text value=\(inputValueDescription(string).debugDescription) replacement=\(replacementRange.location),\(replacementRange.length) marked=\(markedRange().location),\(markedRange().length)")
        if inputController?.beginMarkedTextCommit(string) == true {
            super.insertText(string, replacementRange: replacementRange)
            inputController?.finishMarkedTextCommit()
            return
        }
        super.insertText(string, replacementRange: replacementRange)
    }

    override func keyDown(with event: NSEvent) {
        if event.modifierFlags.contains(.shift) {
            switch event.keyCode {
            case 123, 126:
                inputController?.noteSelectionDirectionHint(.backward, source: "keyboard")
            case 124, 125:
                inputController?.noteSelectionDirectionHint(.forward, source: "keyboard")
            default:
                break
            }
        }
        super.keyDown(with: event)
    }

    override func mouseDown(with event: NSEvent) {
        super.mouseDown(with: event)
        inputController?.noteMouseSelectionAnchor(selectedRange().location)
        inputController?.noteSurfaceEvent("mouse-down anchor=\(selectedRange().location)")
    }

    override func mouseDragged(with event: NSEvent) {
        let point = convert(event.locationInWindow, from: nil)
        let activeIndex = characterIndexForInsertion(at: point)
        inputController?.noteMouseDraggedSelection(activeIndex: activeIndex)
        inputController?.noteSurfaceEvent("mouse-drag active=\(activeIndex)")
        super.mouseDragged(with: event)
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
    private var selectionDirectionSource = "programmatic-heuristic"
    private var pendingDirectionHint: (direction: ProbeSelectionDirection, source: String)?
    private var mouseSelectionAnchor: Int?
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
        let damage = measureVisualDamage(before: currentVisualText, after: visual)
        if let damage {
            probeEvents.append("visual-damage utf8:\(damage.start) before-end:\(damage.beforeEnd) after-end:\(damage.afterEnd)")
        }

        let baseFont = NSFont.monospacedSystemFont(ofSize: 13, weight: .regular)
        let boldFont = NSFont.monospacedSystemFont(ofSize: 13, weight: .bold)
        let spans = core.projectionSpans(caretUTF8Offset: caretUTF8Offset)

        applyingCoreUpdate = true
        if let storage = textView.textStorage {
            var mode = "narrow"
            var editRange = NSRange(location: 0, length: storage.length)
            var replacement = visual
            var utf16Start = 0
            var utf16BeforeEnd = storage.length
            let storageMatchesModel = textView.string == currentVisualText
            if storageMatchesModel && visual == currentVisualText {
                mode = "no-content-change"
                probeEvents.append("applied-visual-damage mode:no-content-change canonical-caret:\(caretUTF8Offset)")
                editRange = NSRange(location: 0, length: 0)
                replacement = ""
            } else if storageMatchesModel, let damage {
                do {
                    utf16Start = try utf16Offset(forUTF8Offset: damage.start, in: currentVisualText)
                    utf16BeforeEnd = try utf16Offset(forUTF8Offset: damage.beforeEnd, in: currentVisualText)
                    let utf16AfterEnd = try utf16Offset(forUTF8Offset: damage.afterEnd, in: visual)
                    editRange = NSRange(location: utf16Start, length: utf16BeforeEnd - utf16Start)
                    replacement = try utf8Slice(visual, start: damage.start, end: damage.afterEnd)
                    probeEvents.append("applied-visual-damage mode:narrow canonical-caret:\(caretUTF8Offset) utf8:\(damage.start)-\(damage.beforeEnd)->\(damage.afterEnd) utf16:\(utf16Start)-\(utf16BeforeEnd)->\(utf16AfterEnd)")
                } catch {
                    mode = "full-conversion-fallback"
                }
            } else {
                mode = storageMatchesModel ? "full-no-damage" : "full-storage-diverged"
            }
            if mode.hasPrefix("full-") {
                probeEvents.append("applied-visual-damage mode:\(mode) canonical-caret:\(caretUTF8Offset) utf16:0-\(storage.length)")
                editRange = NSRange(location: 0, length: storage.length)
                replacement = visual
            }
            storage.beginEditing()
            if mode != "no-content-change" {
                storage.replaceCharacters(in: editRange, with: replacement)
            }
            let fullRange = NSRange(location: 0, length: visual.utf16.count)
            storage.setAttributes([
                .font: baseFont,
                .foregroundColor: NSColor.labelColor,
            ], range: fullRange)
            for span in spans {
                guard span.visual_end > span.visual_start,
                      let range = visualNSRange(start: span.visual_start, end: span.visual_end, in: visual)
                else { continue }
                switch span.role {
                case 2:
                    storage.addAttributes([
                        .font: boldFont,
                        .foregroundColor: NSColor.labelColor,
                    ], range: range)
                case 1 where span.visibility == 2, 3 where span.visibility == 2:
                    storage.addAttributes([
                        .font: baseFont,
                        .foregroundColor: NSColor.systemOrange,
                    ], range: range)
                case 4:
                    storage.addAttributes([
                        .foregroundColor: NSColor.secondaryLabelColor,
                    ], range: range)
                default:
                    break
                }
            }
            storage.endEditing()
        }
        applyingCoreUpdate = false
        currentVisualText = visual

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
            } else if let hint = pendingDirectionHint {
                selectionDirection = hint.direction
                selectionDirectionSource = hint.source
                pendingDirectionHint = nil
            } else if let previous = lastVisualSelection {
                selectionDirectionSource = "programmatic-heuristic"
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
                selectionDirectionSource = "programmatic-heuristic"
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

    func noteSelectionDirectionHint(_ direction: ProbeSelectionDirection, source: String) {
        pendingDirectionHint = (direction, source)
    }

    func noteMouseSelectionAnchor(_ location: Int) {
        mouseSelectionAnchor = location
    }

    func noteMouseDraggedSelection(activeIndex: Int) {
        guard let anchor = mouseSelectionAnchor else { return }
        noteSelectionDirectionHint(activeIndex < anchor ? .backward : .forward, source: "mouse")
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

    func noteSurfaceEvent(_ event: String) {
        probeEvents.append("surface-\(event)")
    }

    func isEmptyMarkedTextCancellation(_ value: Any, replacementRange: NSRange) -> Bool {
        guard compositionState != nil else { return false }
        let string: String
        if let attributed = value as? NSAttributedString {
            string = attributed.string
        } else if let plain = value as? String {
            string = plain
        } else {
            string = String(describing: value)
        }
        return string.isEmpty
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

    func probeSelectionDirectionSource() -> String {
        selectionDirectionSource
    }

    func probeTransactionCount() -> Int {
        undoStack.count
    }

    func probeMarkedRange() -> NSRange {
        textView?.markedRange() ?? NSRange(location: NSNotFound, length: 0)
    }

    func probeSelectedRange() -> NSRange {
        textView?.selectedRange() ?? NSRange(location: NSNotFound, length: 0)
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

final class CloseProbeDelegate: NSObject {
    private(set) var receivedShouldClose: [Bool] = []

    @objc(document:shouldClose:contextInfo:)
    func document(_ document: NSDocument, shouldClose: Bool, contextInfo: UnsafeMutableRawPointer?) {
        receivedShouldClose.append(shouldClose)
        if shouldClose {
            document.close()
        }
    }
}

final class SpikeAppDelegate: NSObject, NSApplicationDelegate {
    private var window: NSWindow?
    private var controller: EditorController?
    var uiProbePath: String?
    var realIMEProbePath: String?
    var customUIProbePath: String?
    var customRealIMEProbePath: String?
    private var customSurface: CustomTextKitInputSurface?
    private var customDocument: MarkdownDocument?
    private var customTimer: Timer?
    private var lastCustomFingerprint = ""
    private var realIMEProbeTimer: Timer?
    private var lastRealIMEFingerprint = ""

    func applicationDidFinishLaunching(_ notification: Notification) {
        if customUIProbePath != nil || customRealIMEProbePath != nil {
            startCustomSurfaceMode()
            return
        }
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
            if let realIMEProbePath {
                try? FileManager.default.removeItem(atPath: realIMEProbePath)
                appendProbeLine("real-ime-listener=ready", path: realIMEProbePath)
                realIMEProbeTimer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
                    self?.writeRealIMESnapshot()
                }
            }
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

    private func installCustomSurfaceMenu() {
        let mainMenu = NSMenu()
        let appItem = NSMenuItem()
        mainMenu.addItem(appItem)
        let appMenu = NSMenu()
        appMenu.addItem(withTitle:"Quit",action:#selector(NSApplication.terminate(_:)),keyEquivalent:"q")
        appItem.submenu = appMenu
        let fileItem = NSMenuItem()
        mainMenu.addItem(fileItem)
        let fileMenu = NSMenu(title:"File")
        fileMenu.addItem(withTitle:"New",action:#selector(CustomTextKitInputSurface.newDocument(_:)),keyEquivalent:"n")
        fileMenu.addItem(withTitle:"Open…",action:#selector(CustomTextKitInputSurface.openDocument(_:)),keyEquivalent:"o")
        fileMenu.addItem(withTitle:"Save",action:#selector(CustomTextKitInputSurface.saveDocument(_:)),keyEquivalent:"s")
        fileMenu.addItem(withTitle:"Save As…",action:#selector(CustomTextKitInputSurface.saveDocumentAs(_:)),keyEquivalent:"S")
        fileItem.submenu = fileMenu
        NSApp.mainMenu = mainMenu
    }

    private func startCustomSurfaceMode() {
        installCustomSurfaceMenu()
        do {
            let document = MarkdownDocument()
            try document.installInitialDocument(spikeInitialDocument)
            NSDocumentController.shared.addDocument(document)
            document.makeWindowControllers()
            guard let surface = document.editorSurface,let window = document.windowControllers.first?.window else { throw NSError(domain:"SpikeApp",code:1) }
            customDocument = document
            customSurface = surface
            self.window = window
            NSApp.activate(ignoringOtherApps:true)
            if let path=customUIProbePath {
                try? FileManager.default.removeItem(atPath:path)
                DispatchQueue.main.asyncAfter(deadline:.now()+0.3) { [weak self] in
                    self?.runCustomAutomatedProbe(surface:surface,path:path)
                }
            }
            if let path=customRealIMEProbePath {
                try? FileManager.default.removeItem(atPath:path)
                appendProbeLine("custom-real-ime-listener=ready",path:path)
                customTimer=Timer.scheduledTimer(withTimeInterval:0.25,repeats:true){[weak self]_ in self?.writeCustomSnapshot()}
            }
        } catch { NSApp.terminate(nil) }
    }
    private func writeCustomLine(_ line:String,path:String){appendProbeLine(line,path:path)}
    private func writeCustomState(_ label:String,surface:CustomTextKitInputSurface,path:String){
        let st=surface.probeState()
        writeCustomLine("\(label)-state visual=\(st.visual.debugDescription) canonical=\(st.canonical.debugDescription) anchor=\(st.anchor) active=\(st.active) direction=\(st.direction) transactions=\(st.transactions) marked=\(st.marked.debugDescription) accessibility=\(((surface.accessibilityValue() as? String) ?? "").debugDescription) geometry=\(surface.probeGeometryEvidence())",path:path)
        for e in surface.drainProbeEvents(){writeCustomLine("\(label)-event=\(e)",path:path)}
    }
    private func captureViewPNG(view:NSView,path:String) {
        guard let rep = view.bitmapImageRepForCachingDisplay(in:view.bounds) else { return }
        view.cacheDisplay(in:view.bounds,to:rep)
        if let png = rep.representation(using:.png,properties:[:]) {
            try? png.write(to:URL(fileURLWithPath:path))
        }
    }
    private func runCustomAutomatedProbe(surface:CustomTextKitInputSurface,path:String){
        writeCustomState("initial",surface:surface,path:path)
        writeCustomLine("accessibility-initial \(surface.probeAccessibilityEvidence()) valueHasStrongSyntax=\(((surface.accessibilityValue() as? String) ?? "").contains("**")) valueHasLinkSyntax=\(((surface.accessibilityValue() as? String) ?? "").contains("(dest)")) valueHasCodeSyntax=\(((surface.accessibilityValue() as? String) ?? "").contains("`"))",path:path)
        if let emojiStart = utf16Location(of:"😄") {
            writeCustomLine("accessibility-unicode emojiIndex=\(emojiStart) line=\(surface.accessibilityLine(for:emojiStart)) substring=\((surface.probeAccessibilitySubstring(start:emojiStart,length:2) ?? "").debugDescription) lineRange=\(surface.accessibilityRange(forLine:surface.accessibilityLine(for:emojiStart)).location)-\(NSMaxRange(surface.accessibilityRange(forLine:surface.accessibilityLine(for:emojiStart))))",path:path)
        }
        if let boldRange = surface.probeState().visual.range(of:"bold") {
            let visual = surface.probeState().visual
            let boldStart = visual.utf16.distance(from:visual.utf16.startIndex,to:boldRange.lowerBound)
            surface.probeSetAccessibilitySelection(start:boldStart,length:4)
            writeCustomLine("accessibility-selection \(surface.probeAccessibilityEvidence())",path:path)
            surface.probeAccessibilityReplaceSelection("A")
            writeCustomState("accessibility-full-strong-replace",surface:surface,path:path)
            writeCustomLine("accessibility-after-replace \(surface.probeAccessibilityEvidence())",path:path)
            surface.undo()
        }
        resetIMEFixture("ime-cross-hidden")
        surface.probeSetCaret(0)
        if let boldRange = surface.probeState().visual.range(of:"bold") {
            let visual = surface.probeState().visual
            let boldStart = visual.utf16.distance(from:visual.utf16.startIndex,to:boldRange.lowerBound)
            surface.probeSetSelection(anchor:max(0,boldStart-1),active:boldStart+2,backward:false)
            let crossRange = surface.selectedRange()
            surface.setMarkedText("x",selectedRange:surface.selectedRange(),replacementRange:crossRange)
            writeCustomState("ime-cross-hidden-begin-reject",surface:surface,path:path)
        }
        func invokeNativeUndoKey(redo:Bool) {
            let flags: NSEvent.ModifierFlags = redo ? [.command,.shift] : [.command]
            guard let event = NSEvent.keyEvent(with:.keyDown,location:.zero,modifierFlags:flags,timestamp:0,windowNumber:surface.window?.windowNumber ?? 0,context:nil,characters:redo ? "Z" : "z",charactersIgnoringModifiers:"z",isARepeat:false,keyCode:6) else { return }
            writeCustomLine("native-undo-key source=\(redo ? "Cmd-Shift-Z" : "Cmd-Z")",path:path)
            surface.keyDown(with:event)
        }
        func invokeMenuAction(_ selectorName:String,title:String,label:String,validator:CustomTextKitInputSurface? = nil)->Bool {
            let item = NSMenuItem(title:title,action:Selector(selectorName),keyEquivalent:"")
            let enabled = (validator ?? surface).validateUserInterfaceItem(item)
            writeCustomLine("menu-validation \(label) action=\(selectorName) enabled=\(enabled)",path:path)
            var delivered = false
            if enabled,let action = item.action {
                delivered = NSApp.sendAction(action,to:nil,from:item)
            }
            writeCustomLine("menu-action \(label) action=\(selectorName) delivered=\(delivered)",path:path)
            return enabled && delivered
        }
        func invokeMenuUndoRedo(redo:Bool,label:String)->Bool {
            let item = NSMenuItem(title:redo ? "Redo" : "Undo",action:Selector(redo ? "redo:" : "undo:"),keyEquivalent:redo ? "Z" : "z")
            let enabled = surface.validateUserInterfaceItem(item)
            writeCustomLine("menu-validation \(label) action=\(redo ? "redo" : "undo") enabled=\(enabled) canUndo=\(surface.undoManager?.canUndo == true) canRedo=\(surface.undoManager?.canRedo == true)",path:path)
            var delivered = false
            if enabled,let action = item.action {
                delivered = NSApp.sendAction(action,to:nil,from:item)
            }
            writeCustomLine("menu-action \(label) action=\(redo ? "redo" : "undo") delivered=\(delivered) firstResponderIsSurface=\(surface.window?.firstResponder === surface)",path:path)
            return enabled && delivered
        }
        func invokeKey(_ keyCode:UInt16,shift:Bool=false,command:Bool=false,option:Bool=false) {
            var flags: NSEvent.ModifierFlags = []
            if shift { flags.insert(.shift) }
            if command { flags.insert(.command) }
            if option { flags.insert(.option) }
            guard let event = NSEvent.keyEvent(with:.keyDown,location:.zero,modifierFlags:flags,timestamp:0,windowNumber:surface.window?.windowNumber ?? 0,context:nil,characters:"",charactersIgnoringModifiers:"",isARepeat:false,keyCode:keyCode) else { return }
            surface.keyDown(with:event)
        }
        func invokeArrowKey(left:Bool,shift:Bool=false) { invokeKey(left ? 123 : 124,shift:shift) }
        func utf16Location(of needle:String,upperBound:Bool=false)->Int?{
            let visual = surface.probeState().visual
            guard let range = visual.range(of:needle) else { return nil }
            return visual.utf16.distance(from:visual.utf16.startIndex,to:upperBound ? range.upperBound : range.lowerBound)
        }
        func resetIMEFixture(_ label:String) {
            let ok = surface.probeReset(source:spikeInitialDocument)
            let state = surface.probeState()
            writeCustomLine("\(label)-baseline-reset ok=\(ok) canonicalMatches=\(state.canonical == spikeInitialDocument) visualHasIdleHidden=\(!state.visual.contains("**") && !state.visual.contains("(dest)"))",path:path)
        }
        var assertionFailures = 0
        func assertProbe(_ condition:Bool,_ label:String) {
            if condition { writeCustomLine("ASSERT-PASS \(label)",path:path) } else { assertionFailures += 1; writeCustomLine("ASSERT-FAIL \(label)",path:path) }
        }
        func resetScenario(_ label:String) {
            resetIMEFixture(label)
            writeCustomLine("SCENARIO \(label)",path:path)
        }
        if let boldRange = surface.probeState().visual.range(of:"bold") {
            let visual = surface.probeState().visual
            let boldStart = visual.utf16.distance(from:visual.utf16.startIndex,to:boldRange.lowerBound)
            let boldEnd = boldStart + 4
            func copyEvidence(_ label:String) {
                surface.copy(nil)
                let copied = NSPasteboard.general.string(forType:.string) ?? ""
                writeCustomLine("\(label)-copy=\(copied.debugDescription) probe-copy=\((surface.probeCopySelection() ?? "").debugDescription) pasteboard=\(surface.probePasteboardEvidence()) accessibility=\(((surface.accessibilityValue() as? String) ?? "").debugDescription)",path:path)
            }
            func restoreIfChanged(_ before:String) {
                if surface.probeState().canonical != before { surface.undo() }
                surface.probeSetCaret(0)
            }

            surface.probeSetSelection(anchor:boldStart,active:boldEnd,backward:false)
            writeCustomState("full-strong-selection",surface:surface,path:path)
            copyEvidence("full-strong")
            var before = surface.probeState().canonical
            surface.probeDeleteSelection()
            writeCustomState("full-strong-delete",surface:surface,path:path)
            restoreIfChanged(before)
            writeCustomState("full-strong-delete-undo",surface:surface,path:path)

            surface.probeSetSelection(anchor:boldStart + 1,active:boldEnd,backward:false)
            writeCustomState("partial-end-strong-selection",surface:surface,path:path)
            copyEvidence("partial-end-strong")
            before = surface.probeState().canonical
            surface.probeDeleteSelection()
            writeCustomState("partial-end-strong-delete",surface:surface,path:path)
            restoreIfChanged(before)
            writeCustomState("partial-end-strong-delete-undo",surface:surface,path:path)

            surface.probeSetSelection(anchor:boldStart + 1,active:boldEnd - 1,backward:false)
            writeCustomState("partial-inner-selection-before-reprojection",surface:surface,path:path)
            surface.probeReprojectAtActive()
            writeCustomState("partial-inner-selection-after-reprojection",surface:surface,path:path)
            copyEvidence("partial-inner-reprojected")
            surface.probeSetCaret(0)

            surface.probeSetSelection(anchor:max(0,boldStart - 2),active:min(visual.utf16.count,boldStart + 2),backward:false)
            writeCustomState("cross-hidden-selection",surface:surface,path:path)
            surface.probeClearPasteboard()
            copyEvidence("cross-hidden")
            surface.probeSetPlainPasteboard("X")
            surface.paste(nil)
            writeCustomState("cross-hidden-paste-reject",surface:surface,path:path)
            before = surface.probeState().canonical
            surface.probeDeleteSelection()
            writeCustomState("cross-hidden-delete",surface:surface,path:path)
            restoreIfChanged(before)
            writeCustomState("cross-hidden-delete-undo",surface:surface,path:path)
        }
        if let codeRange = surface.probeState().visual.range(of:"code") {
            let visual = surface.probeState().visual
            let codeStart = visual.utf16.distance(from:visual.utf16.startIndex,to:codeRange.lowerBound)
            let codeEnd = codeStart + 4
            surface.probeSetSelection(anchor:codeStart,active:codeEnd,backward:false)
            writeCustomState("full-inline-code-selection",surface:surface,path:path)
            writeCustomLine("full-inline-code-copy=\((surface.probeCopySelection() ?? "").debugDescription)",path:path)
            let before = surface.probeState().canonical
            surface.probeDeleteSelection()
            writeCustomState("full-inline-code-delete",surface:surface,path:path)
            if surface.probeState().canonical != before { surface.undo() }
            writeCustomState("full-inline-code-delete-undo",surface:surface,path:path)
        }
        if let linkRange = surface.probeState().visual.range(of:"link") {
            let visual = surface.probeState().visual
            let linkStart = visual.utf16.distance(from:visual.utf16.startIndex,to:linkRange.lowerBound)
            surface.probeSetSelection(anchor:linkStart,active:linkStart+4,backward:false)
            writeCustomState("full-link-label-selection",surface:surface,path:path)
            surface.copy(nil)
            writeCustomLine("full-link-copy pasteboard=\(surface.probePasteboardEvidence())",path:path)
        }
        if surface.probeState().visual.contains("code") {
            surface.probeSetCaret(0)
            let visual = surface.probeState().visual
            let codeRange = visual.range(of:"code")!
            let codeStart = visual.utf16.distance(from:visual.utf16.startIndex,to:codeRange.lowerBound)
            surface.probeSetSelection(anchor:codeStart,active:codeStart+4,backward:false)
            surface.copy(nil)
            writeCustomLine("inline-code-internal-copy pasteboard=\(surface.probePasteboardEvidence())",path:path)
            surface.probeSetCaret(surface.probeVisualUTF16Length())
            surface.paste(nil)
            writeCustomState("inline-code-internal-paste",surface:surface,path:path)
            surface.undo()
        }
        surface.probeSetPlainPasteboard("plain **literal**")
        surface.probeSetCaret(surface.probeVisualUTF16Length())
        surface.paste(nil)
        writeCustomState("plain-text-fallback-paste",surface:surface,path:path)
        surface.undo()
        if let boldRange = surface.probeState().visual.range(of:"bold") {
            let visual = surface.probeState().visual
            let boldStart = visual.utf16.distance(from:visual.utf16.startIndex,to:boldRange.lowerBound)
            surface.probeSetSelection(anchor:boldStart,active:boldStart+4,backward:false)
            surface.probeCutSelection()
            writeCustomState("full-strong-cut",surface:surface,path:path)
            writeCustomLine("full-strong-cut pasteboard=\(surface.probePasteboardEvidence())",path:path)
            surface.paste(nil)
            writeCustomState("full-strong-cut-paste-roundtrip",surface:surface,path:path)
            surface.undo()
            surface.undo()
            writeCustomState("full-strong-cut-paste-undo",surface:surface,path:path)
        }
        surface.probeClearPasteboard()
        writeCustomLine("undo-architecture \(surface.probeUndoEvidence())",path:path)
        surface.probeSetCaret(surface.probeVisualUTF16Length())
        surface.insertText("U",replacementRange:NSRange(location:NSNotFound,length:0))
        writeCustomState("undo-native-insert",surface:surface,path:path)
        invokeNativeUndoKey(redo:false)
        writeCustomState("undo-native-insert-undo",surface:surface,path:path)
        invokeNativeUndoKey(redo:true)
        writeCustomState("undo-native-insert-redo",surface:surface,path:path)
        invokeNativeUndoKey(redo:false)

        let endForDelete = surface.probeVisualUTF16Length()
        surface.probeSetSelection(anchor:endForDelete-1,active:endForDelete,backward:false)
        surface.probeDeleteSelection()
        writeCustomState("undo-native-selection-delete",surface:surface,path:path)
        invokeNativeUndoKey(redo:false)
        writeCustomState("undo-native-selection-delete-undo",surface:surface,path:path)
        invokeNativeUndoKey(redo:true)
        writeCustomState("undo-native-selection-delete-redo",surface:surface,path:path)
        invokeNativeUndoKey(redo:false)

        if let boldRange = surface.probeState().visual.range(of:"bold") {
            let visual = surface.probeState().visual
            let boldStart = visual.utf16.distance(from:visual.utf16.startIndex,to:boldRange.lowerBound)
            surface.probeSetSelection(anchor:boldStart,active:boldStart+4,backward:false)
            surface.probeDeleteSelection()
            writeCustomState("undo-hidden-full-strong-delete",surface:surface,path:path)
            invokeNativeUndoKey(redo:false)
            writeCustomState("undo-hidden-full-strong-delete-undo",surface:surface,path:path)
            invokeNativeUndoKey(redo:true)
            writeCustomState("undo-hidden-full-strong-delete-redo",surface:surface,path:path)
            invokeNativeUndoKey(redo:false)
        }

        let endForCut = surface.probeVisualUTF16Length()
        surface.probeSetSelection(anchor:endForCut-1,active:endForCut,backward:false)
        surface.probeCutSelection()
        writeCustomState("undo-native-cut",surface:surface,path:path)
        surface.paste(nil)
        writeCustomState("undo-native-cut-paste",surface:surface,path:path)
        invokeNativeUndoKey(redo:false)
        writeCustomState("undo-native-cut-paste-undo",surface:surface,path:path)
        invokeNativeUndoKey(redo:true)
        writeCustomState("undo-native-cut-paste-redo",surface:surface,path:path)
        invokeNativeUndoKey(redo:false)
        invokeNativeUndoKey(redo:false)

        surface.probeSetCaret(surface.probeVisualUTF16Length())
        surface.setMarkedText("zh",selectedRange:surface.selectedRange(),replacementRange:NSRange(location:NSNotFound,length:0))
        surface.insertText("中",replacementRange:surface.markedRange())
        writeCustomState("undo-native-ime-commit",surface:surface,path:path)
        invokeNativeUndoKey(redo:false)
        writeCustomState("undo-native-ime-undo",surface:surface,path:path)
        invokeNativeUndoKey(redo:true)
        writeCustomState("undo-native-ime-redo",surface:surface,path:path)
        invokeNativeUndoKey(redo:false)

        for boundary in ["start","end"] {
            guard let boldStart = utf16Location(of:"bold"), let boldEnd = utf16Location(of:"bold",upperBound:true) else { continue }
            surface.probeSetCaret(boundary == "start" ? boldStart : boldEnd)
            writeCustomState("strong-\(boundary)-boundary-caret",surface:surface,path:path)
            surface.setMarkedText("z",selectedRange:surface.selectedRange(),replacementRange:NSRange(location:NSNotFound,length:0))
            writeCustomState("strong-\(boundary)-boundary-marked",surface:surface,path:path)
            surface.insertText("中",replacementRange:surface.markedRange())
            writeCustomState("strong-\(boundary)-boundary-commit",surface:surface,path:path)
            surface.undo()
            surface.probeSetCaret(0)
        }
        surface.probeSetCaret(53)
        surface.insertText("X",replacementRange:NSRange(location:NSNotFound,length:0))
        writeCustomState("insert",surface:surface,path:path)
        surface.undo()
        writeCustomState("undo",surface:surface,path:path)
        if let bold=surface.probeState().visual.range(of:"bold") {
            let loc=surface.probeState().visual.utf16.distance(from:surface.probeState().visual.utf16.startIndex,to:bold.lowerBound)+1
            surface.probeSetCaret(loc)
        }
        if let bold=surface.probeState().visual.range(of:"bold") {
            let loc=surface.probeState().visual.utf16.distance(from:surface.probeState().visual.utf16.startIndex,to:bold.lowerBound)+1
            surface.probeSetCaret(loc)
        }
        writeCustomState("inside-strong",surface:surface,path:path)
        surface.setMarkedText("z",selectedRange:surface.selectedRange(),replacementRange:NSRange(location:NSNotFound,length:0))
        surface.setMarkedText("zh",selectedRange:surface.selectedRange(),replacementRange:surface.markedRange())
        writeCustomState("marked",surface:surface,path:path)
        surface.insertText("中",replacementRange:surface.markedRange())
        writeCustomState("commit",surface:surface,path:path)
        surface.setMarkedText("x",selectedRange:surface.selectedRange(),replacementRange:NSRange(location:NSNotFound,length:0))
        surface.setMarkedText("",selectedRange:surface.selectedRange(),replacementRange:surface.markedRange())
        surface.insertText("1",replacementRange:NSRange(location:NSNotFound,length:0))
        writeCustomState("cancel-post-input",surface:surface,path:path)
        surface.setMarkedText("x",selectedRange:surface.selectedRange(),replacementRange:NSRange(location:NSNotFound,length:0))
        surface.insertText("中",replacementRange:NSRange(location:0,length:1))
        writeCustomState("unsupported-replacement-reject",surface:surface,path:path)

        resetIMEFixture("ime-notfound")
        surface.probeSetCaret(surface.probeVisualUTF16Length())
        surface.setMarkedText("n",selectedRange:surface.selectedRange(),replacementRange:NSRange(location:NSNotFound,length:0))
        surface.setMarkedText("ni",selectedRange:surface.selectedRange(),replacementRange:NSRange(location:NSNotFound,length:0))
        writeCustomState("ime-notfound-update",surface:surface,path:path)
        surface.insertText("你",replacementRange:NSRange(location:NSNotFound,length:0))
        writeCustomState("ime-notfound-commit",surface:surface,path:path)
        surface.undo()

        resetIMEFixture("ime-virtual")
        surface.probeSetCaret(surface.probeVisualUTF16Length())
        surface.setMarkedText("n",selectedRange:surface.selectedRange(),replacementRange:NSRange(location:NSNotFound,length:0))
        let virtualUpdateRange = surface.markedRange()
        surface.setMarkedText("ni",selectedRange:surface.selectedRange(),replacementRange:virtualUpdateRange)
        writeCustomState("ime-virtual-update",surface:surface,path:path)
        surface.insertText("你",replacementRange:surface.markedRange())
        writeCustomState("ime-virtual-commit",surface:surface,path:path)
        surface.undo()

        resetIMEFixture("ime-document-replacement")
        let replaceEnd = surface.probeVisualUTF16Length()
        surface.probeSetSelection(anchor:replaceEnd-1,active:replaceEnd,backward:false)
        let documentReplacementRange = surface.selectedRange()
        surface.setMarkedText("xx",selectedRange:surface.selectedRange(),replacementRange:documentReplacementRange)
        writeCustomState("ime-document-replacement-start",surface:surface,path:path)
        surface.insertText("y",replacementRange:documentReplacementRange)
        writeCustomState("ime-document-replacement-commit",surface:surface,path:path)
        surface.undo()

        resetIMEFixture("ime-outside")
        surface.probeSetCaret(surface.probeVisualUTF16Length())
        surface.setMarkedText("n",selectedRange:surface.selectedRange(),replacementRange:NSRange(location:NSNotFound,length:0))
        surface.setMarkedText("bad",selectedRange:surface.selectedRange(),replacementRange:NSRange(location:0,length:1))
        writeCustomState("ime-outside-update-reject",surface:surface,path:path)
        surface.insertText("你",replacementRange:NSRange(location:NSNotFound,length:0))
        writeCustomState("ime-outside-commit-after-reject",surface:surface,path:path)
        surface.undo()

        if let emoji = surface.probeState().visual.range(of:"😄") {
            let visual = surface.probeState().visual
            let emojiEnd = visual.utf16.distance(from:visual.utf16.startIndex,to:emoji.upperBound)
            surface.probeSetCaret(emojiEnd)
            writeCustomState("emoji-adjacent-caret",surface:surface,path:path)
            surface.setMarkedText("z",selectedRange:surface.selectedRange(),replacementRange:NSRange(location:NSNotFound,length:0))
            surface.setMarkedText("zh",selectedRange:surface.selectedRange(),replacementRange:surface.markedRange())
            writeCustomState("emoji-adjacent-marked",surface:surface,path:path)
            surface.insertText("中",replacementRange:surface.markedRange())
            writeCustomState("emoji-adjacent-commit",surface:surface,path:path)
        }
        surface.probeSetCaret(20)
        surface.probeExtendSelection(18,backward:true)
        writeCustomState("backward-selection",surface:surface,path:path)
        writeCustomLine("backward-copy=\((surface.probeCopySelection() ?? "").debugDescription)",path:path)
        surface.probeDeleteSelection()
        writeCustomState("delete-selection",surface:surface,path:path)

        if let emojiStart = utf16Location(of:"😄"), let emojiEnd = utf16Location(of:"😄",upperBound:true) {
            surface.probeSetCaret(emojiEnd)
            surface.probeDeleteBackward()
            writeCustomState("emoji-backward-delete",surface:surface,path:path)
            surface.undo()
            if let emojiStartAgain = utf16Location(of:"😄") {
                surface.probeSetCaret(emojiStartAgain)
                surface.probeDeleteForward()
                writeCustomState("emoji-forward-delete",surface:surface,path:path)
                surface.undo()
            }
            _ = emojiStart
        }

        surface.probeSetCaret(surface.probeVisualUTF16Length())
        surface.probePaste("e\u{301}")
        writeCustomState("paste-combining",surface:surface,path:path)
        surface.setMarkedText("z",selectedRange:surface.selectedRange(),replacementRange:NSRange(location:NSNotFound,length:0))
        surface.setMarkedText("zh",selectedRange:surface.selectedRange(),replacementRange:surface.markedRange())
        writeCustomState("combining-adjacent-marked",surface:surface,path:path)
        surface.insertText("中",replacementRange:surface.markedRange())
        writeCustomState("combining-adjacent-commit",surface:surface,path:path)

        if let paragraph = utf16Location(of:"Paragraphext"), let hello = utf16Location(of:"hello") {
            surface.probeSetSelection(anchor:paragraph+2,active:hello+2,backward:false)
            writeCustomState("multiline-selection",surface:surface,path:path)
            surface.copy(nil)
            writeCustomLine("multiline-copy=\((NSPasteboard.general.string(forType:.string) ?? "").debugDescription) pasteboard=\(surface.probePasteboardEvidence())",path:path)
            let before = surface.probeState().canonical
            surface.probeDeleteBackward()
            writeCustomState("multiline-delete-backspace",surface:surface,path:path)
            if surface.probeState().canonical != before { surface.undo() }
            writeCustomState("multiline-delete-undo",surface:surface,path:path)
        }

        surface.probeSetCaret(surface.probeVisualUTF16Length())
        surface.probePaste("\n" + (1...32).map{"line \($0)"}.joined(separator:"\n"))
        writeCustomState("sizing-long-content",surface:surface,path:path)
        writeCustomLine("scroll-initial \(surface.probeViewportEvidence())",path:path)
        writeCustomLine("scroll-middle-result \(surface.probeScrollTo(y:160))",path:path)
        let middleHit = surface.probeViewportCharacterIndex(x:24,y:24)
        writeCustomLine("scroll-middle-hit viewport x=24 y=24 index=\(middleHit) visualUTF16Length=\(surface.probeVisualUTF16Length())",path:path)
        surface.probeViewportMouseDown(x:24,y:24)
        writeCustomState("scroll-middle-mouse-down",surface:surface,path:path)
        surface.probeViewportMouseDrag(x:180,y:64)
        writeCustomState("scroll-middle-mouse-drag-selection",surface:surface,path:path)
        writeCustomLine("scroll-middle-drag-copy=\((surface.probeCopySelection() ?? "").debugDescription)",path:path)
        if let scrollView = surface.enclosingScrollView {
            captureViewPNG(view:scrollView,path:"/tmp/custom-scrolled-selection.png")
            writeCustomLine("scroll-middle-selection-screenshot=/tmp/custom-scrolled-selection.png",path:path)
        }
        surface.probeViewportMouseDown(x:24,y:24)
        surface.setMarkedText("z",selectedRange:surface.selectedRange(),replacementRange:NSRange(location:NSNotFound,length:0))
        writeCustomState("scroll-middle-marked",surface:surface,path:path)
        surface.insertText("中",replacementRange:surface.markedRange())
        writeCustomState("scroll-middle-ime-commit",surface:surface,path:path)
        surface.undo()
        writeCustomLine("scroll-bottom-result \(surface.probeScrollTo(y:420))",path:path)
        let bottomHit = surface.probeViewportCharacterIndex(x:24,y:24)
        writeCustomLine("scroll-bottom-hit viewport x=24 y=24 index=\(bottomHit)",path:path)
        writeCustomLine("viewport-resize-result \(surface.probeResizeViewport(width:620,height:300))",path:path)
        let resizedHit = surface.probeViewportCharacterIndex(x:24,y:24)
        writeCustomLine("viewport-resize-hit x=24 y=24 index=\(resizedHit)",path:path)
        surface.undo()
        writeCustomState("sizing-long-content-undo",surface:surface,path:path)
        resetScenario("isolated-hidden-clipboard")
        surface.probeSetCaret(0)
        if let boldRange = surface.probeState().visual.range(of:"bold") {
            let visual = surface.probeState().visual
            let start = visual.utf16.distance(from:visual.utf16.startIndex,to:boldRange.lowerBound)
            surface.probeSetSelection(anchor:start,active:start+4,backward:false)
            surface.copy(nil)
            assertProbe(NSPasteboard.general.string(forType:.string) == "bold","full-strong-plain-payload")
            assertProbe(NSPasteboard.general.string(forType:canonicalMarkdownPasteboardType) == "**bold**","full-strong-canonical-payload")
        }
        resetScenario("isolated-inline-code-link-payloads")
        surface.probeSetCaret(0)
        if let codeRange = surface.probeState().visual.range(of:"code") {
            let visual = surface.probeState().visual
            let start = visual.utf16.distance(from:visual.utf16.startIndex,to:codeRange.lowerBound)
            surface.probeSetSelection(anchor:start,active:start+4,backward:false)
            surface.copy(nil)
            assertProbe(NSPasteboard.general.string(forType:canonicalMarkdownPasteboardType) == "`code`","inline-code-canonical-payload")
        }
        if let linkRange = surface.probeState().visual.range(of:"link") {
            let visual = surface.probeState().visual
            let start = visual.utf16.distance(from:visual.utf16.startIndex,to:linkRange.lowerBound)
            surface.probeSetSelection(anchor:start,active:start+4,backward:false)
            surface.copy(nil)
            assertProbe(NSPasteboard.general.string(forType:canonicalMarkdownPasteboardType) == "[link](dest)","link-canonical-payload")
        }
        resetScenario("isolated-cross-hidden-fail-closed")
        surface.probeSetCaret(0)
        let crossBaseline = surface.probeState().canonical
        if let boldRange = surface.probeState().visual.range(of:"bold") {
            let visual = surface.probeState().visual
            let start = visual.utf16.distance(from:visual.utf16.startIndex,to:boldRange.lowerBound)
            surface.probeSetSelection(anchor:max(0,start-1),active:start+2,backward:false)
            surface.copy(nil)
            assertProbe(NSPasteboard.general.string(forType:canonicalMarkdownPasteboardType) == nil,"cross-hidden-copy-no-canonical-payload")
            surface.probeSetPlainPasteboard("X")
            surface.paste(nil)
            assertProbe(surface.probeState().canonical == crossBaseline,"cross-hidden-paste-no-mutation")
            surface.probeDeleteSelection()
            assertProbe(surface.probeState().canonical == crossBaseline,"cross-hidden-delete-no-mutation")
        }
        resetScenario("isolated-undo-redo-byte-exact")
        let undoBaseline = surface.probeState().canonical
        surface.probeSetCaret(surface.probeVisualUTF16Length())
        surface.insertText("U",replacementRange:NSRange(location:NSNotFound,length:0))
        let inserted = surface.probeState().canonical
        surface.undo()
        assertProbe(surface.probeState().canonical == undoBaseline,"ordinary-insert-undo-byte-exact")
        surface.redo()
        assertProbe(surface.probeState().canonical == inserted,"ordinary-insert-redo-byte-exact")
        resetScenario("isolated-typing-coalescing")
        let typingBaseline = surface.probeState().canonical
        let typingBaselineCaret = surface.probeVisualUTF16Length()
        surface.probeSetCaret(typingBaselineCaret)
        for character in ["a","b","c"] { surface.insertText(character,replacementRange:NSRange(location:NSNotFound,length:0)) }
        let typedABC = surface.probeState().canonical
        surface.undo()
        assertProbe(surface.probeState().canonical == typingBaseline,"typing-abc-single-undo-byte-exact")
        assertProbe(surface.probeState().anchor == typingBaselineCaret,"typing-abc-undo-restores-pre-caret")
        surface.redo()
        assertProbe(surface.probeState().canonical == typedABC,"typing-abc-single-redo-byte-exact")
        assertProbe(surface.probeState().anchor == surface.probeVisualUTF16Length(),"typing-abc-redo-restores-post-caret")

        resetScenario("isolated-typing-unicode-coalescing")
        let unicodeBaseline = surface.probeState().canonical
        let unicodeBaselineCaret = surface.probeVisualUTF16Length()
        surface.probeSetCaret(unicodeBaselineCaret)
        surface.insertText("中",replacementRange:NSRange(location:NSNotFound,length:0))
        surface.insertText("😄",replacementRange:NSRange(location:NSNotFound,length:0))
        let typedUnicode = surface.probeState().canonical
        surface.undo()
        assertProbe(surface.probeState().canonical == unicodeBaseline,"typing-unicode-single-undo-byte-exact")
        assertProbe(surface.probeState().anchor == unicodeBaselineCaret,"typing-unicode-undo-restores-pre-caret")
        surface.redo()
        assertProbe(surface.probeState().canonical == typedUnicode,"typing-unicode-single-redo-byte-exact")
        assertProbe(surface.probeState().anchor == unicodeBaselineCaret + 3,"typing-unicode-redo-restores-post-caret")

        resetScenario("isolated-typing-boundaries")
        surface.probeSetCaret(surface.probeVisualUTF16Length())
        surface.insertText("x",replacementRange:NSRange(location:NSNotFound,length:0))
        surface.insertText(" ",replacementRange:NSRange(location:NSNotFound,length:0))
        surface.insertText("y",replacementRange:NSRange(location:NSNotFound,length:0))
        surface.undo()
        assertProbe(surface.probeState().canonical.hasSuffix("x "),"typing-whitespace-breaks-unit")
        surface.undo()
        assertProbe(surface.probeState().canonical.hasSuffix("x"),"typing-whitespace-itself-separate-unit")

        resetScenario("isolated-typing-movement-boundary")
        surface.probeSetCaret(surface.probeVisualUTF16Length())
        surface.insertText("a",replacementRange:NSRange(location:NSNotFound,length:0))
        surface.probeSetCaret(0)
        surface.probeSetCaret(surface.probeVisualUTF16Length())
        surface.insertText("b",replacementRange:NSRange(location:NSNotFound,length:0))
        surface.undo()
        assertProbe(surface.probeState().canonical.hasSuffix("a"),"typing-movement-breaks-coalescing")
        resetScenario("isolated-menu-empty-history")
        let emptyMenuBaseline = surface.probeState().canonical
        assertProbe(!invokeMenuUndoRedo(redo:false,label:"empty-undo"),"menu-empty-undo-disabled-noop")
        assertProbe(!invokeMenuUndoRedo(redo:true,label:"empty-redo"),"menu-empty-redo-disabled-noop")
        assertProbe(surface.probeState().canonical == emptyMenuBaseline,"menu-empty-noop-byte-exact")

        resetScenario("isolated-menu-typing-undo-redo")
        surface.probeSetCaret(surface.probeVisualUTF16Length())
        surface.insertText("m",replacementRange:NSRange(location:NSNotFound,length:0))
        surface.insertText("n",replacementRange:NSRange(location:NSNotFound,length:0))
        let menuTyped = surface.probeState().canonical
        assertProbe(invokeMenuUndoRedo(redo:false,label:"typing-undo"),"menu-typing-undo-delivered")
        assertProbe(surface.probeState().canonical == spikeInitialDocument,"menu-typing-undo-byte-exact")
        assertProbe(invokeMenuUndoRedo(redo:true,label:"typing-redo"),"menu-typing-redo-delivered")
        assertProbe(surface.probeState().canonical == menuTyped,"menu-typing-redo-byte-exact")

        resetScenario("isolated-menu-redo-invalidation")
        surface.probeSetCaret(surface.probeVisualUTF16Length())
        surface.insertText("a",replacementRange:NSRange(location:NSNotFound,length:0))
        surface.undo()
        surface.insertText("b",replacementRange:NSRange(location:NSNotFound,length:0))
        let invalidationState = surface.probeState().canonical
        assertProbe(!(surface.undoManager?.canRedo ?? false),"typing-after-undo-clears-redo-enablement")
        assertProbe(!invokeMenuUndoRedo(redo:true,label:"invalidated-redo"),"menu-invalidated-redo-disabled-noop")
        assertProbe(surface.probeState().canonical == invalidationState,"menu-invalidated-redo-document-unchanged")

        resetScenario("isolated-menu-paste-undo-redo")
        surface.probeSetCaret(surface.probeVisualUTF16Length())
        surface.probeSetPlainPasteboard("XY")
        surface.paste(nil)
        let menuPasted = surface.probeState().canonical
        assertProbe(invokeMenuUndoRedo(redo:false,label:"paste-undo"),"menu-paste-undo-delivered")
        assertProbe(surface.probeState().canonical == spikeInitialDocument,"menu-paste-undo-byte-exact")
        assertProbe(invokeMenuUndoRedo(redo:true,label:"paste-redo"),"menu-paste-redo-delivered")
        assertProbe(surface.probeState().canonical == menuPasted,"menu-paste-redo-byte-exact")

        resetScenario("isolated-menu-delete-undo-redo")
        surface.probeSetCaret(0)
        if let boldRange = surface.probeState().visual.range(of:"bold") {
            let visual = surface.probeState().visual
            let boldStart = visual.utf16.distance(from:visual.utf16.startIndex,to:boldRange.lowerBound)
            surface.probeSetSelection(anchor:boldStart,active:boldStart+4,backward:false)
            surface.probeDeleteSelection()
            let menuDeleted = surface.probeState().canonical
            assertProbe(invokeMenuUndoRedo(redo:false,label:"delete-undo"),"menu-delete-undo-delivered")
            assertProbe(surface.probeState().canonical == spikeInitialDocument,"menu-delete-undo-byte-exact")
            assertProbe(invokeMenuUndoRedo(redo:true,label:"delete-redo"),"menu-delete-redo-delivered")
            assertProbe(surface.probeState().canonical == menuDeleted,"menu-delete-redo-byte-exact")
        }

        resetScenario("isolated-direct-manager-undo")
        surface.probeSetCaret(surface.probeVisualUTF16Length())
        surface.insertText("a",replacementRange:NSRange(location:NSNotFound,length:0))
        surface.insertText("b",replacementRange:NSRange(location:NSNotFound,length:0))
        let directTyped = surface.probeState().canonical
        surface.undoManager?.undo()
        assertProbe(surface.probeState().canonical == spikeInitialDocument,"direct-manager-undo-flushes-typing")
        surface.undoManager?.redo()
        assertProbe(surface.probeState().canonical == directTyped,"direct-manager-redo-byte-exact")

        resetScenario("isolated-paste-not-coalesced")
        surface.probeSetCaret(surface.probeVisualUTF16Length())
        surface.insertText("a",replacementRange:NSRange(location:NSNotFound,length:0))
        surface.probeSetPlainPasteboard("b")
        surface.paste(nil)
        surface.undo()
        assertProbe(surface.probeState().canonical.hasSuffix("a"),"paste-single-character-not-coalesced")

        resetScenario("isolated-undo-caret-ordinary-insert")
        let ordinaryBaselineCaret = surface.probeVisualUTF16Length()
        surface.probeSetCaret(ordinaryBaselineCaret)
        surface.insertText("X",replacementRange:NSRange(location:NSNotFound,length:0))
        surface.undo()
        assertProbe(surface.probeState().anchor == ordinaryBaselineCaret,"ordinary-insert-undo-pre-caret")
        surface.redo()
        assertProbe(surface.probeState().anchor == ordinaryBaselineCaret + 1,"ordinary-insert-redo-post-caret")

        resetScenario("isolated-undo-caret-paste")
        let pasteBaselineCaret = surface.probeVisualUTF16Length()
        surface.probeSetCaret(pasteBaselineCaret)
        surface.probeSetPlainPasteboard("XY")
        surface.paste(nil)
        surface.undo()
        assertProbe(surface.probeState().anchor == pasteBaselineCaret,"paste-undo-pre-caret")
        surface.redo()
        assertProbe(surface.probeState().anchor == pasteBaselineCaret + 2,"paste-redo-post-caret")

        resetScenario("isolated-undo-caret-ime")
        let imeBaselineCaret = surface.probeVisualUTF16Length()
        surface.probeSetCaret(imeBaselineCaret)
        surface.setMarkedText("n",selectedRange:surface.selectedRange(),replacementRange:NSRange(location:NSNotFound,length:0))
        surface.insertText("你",replacementRange:NSRange(location:NSNotFound,length:0))
        surface.undo()
        assertProbe(surface.probeState().anchor == imeBaselineCaret,"ime-undo-pre-caret")
        surface.redo()
        assertProbe(surface.probeState().anchor == imeBaselineCaret + 1,"ime-redo-post-caret")

        resetScenario("isolated-undo-backward-selection-delete")
        surface.probeSetCaret(0)
        if let boldRange = surface.probeState().visual.range(of:"bold") {
            let visual = surface.probeState().visual
            let boldStart = visual.utf16.distance(from:visual.utf16.startIndex,to:boldRange.lowerBound)
            surface.probeSetSelection(anchor:boldStart+4,active:boldStart,backward:true)
            let backwardBaseline = surface.probeState().canonical
            surface.probeDeleteSelection()
            surface.undo()
            let st = surface.probeState()
            assertProbe(st.canonical == backwardBaseline && st.anchor == boldStart + 6 && st.active == boldStart + 2 && st.direction == "backward","backward-delete-undo-restores-selection-direction")
            surface.redo()
            assertProbe(!surface.probeState().canonical.contains("**bold**"),"backward-delete-redo-byte-exact")
        }

        resetScenario("isolated-undo-paste-replacement-selection")
        surface.probeSetCaret(0)
        if let boldRange = surface.probeState().visual.range(of:"bold") {
            let visual = surface.probeState().visual
            let boldStart = visual.utf16.distance(from:visual.utf16.startIndex,to:boldRange.lowerBound)
            surface.probeSetSelection(anchor:boldStart,active:boldStart+4,backward:false)
            let pasteBaseline = surface.probeState().canonical
            surface.probeSetPlainPasteboard("X")
            surface.paste(nil)
            surface.undo()
            let st = surface.probeState()
            assertProbe(st.canonical == pasteBaseline && st.anchor == boldStart + 2 && st.active == boldStart + 6 && st.direction == "forward","paste-replacement-undo-restores-selection")
            surface.redo()
            assertProbe(surface.probeState().canonical.contains("hello X"),"paste-replacement-redo-byte-exact")
            assertProbe(surface.probeState().anchor == boldStart + 1,"paste-replacement-redo-post-caret")
        }

        resetScenario("isolated-undo-hidden-strong-caret")
        surface.probeSetCaret(0)
        if let boldRange = surface.probeState().visual.range(of:"bold") {
            let visual = surface.probeState().visual
            let boldStart = visual.utf16.distance(from:visual.utf16.startIndex,to:boldRange.lowerBound)
            surface.probeSetSelection(anchor:boldStart,active:boldStart+4,backward:false)
            let hiddenBaseline = surface.probeState().canonical
            surface.probeDeleteSelection()
            surface.undo()
            let st = surface.probeState()
            assertProbe(st.canonical == hiddenBaseline && st.anchor == boldStart + 2 && st.active == boldStart + 6 && st.direction == "forward","hidden-strong-undo-restores-forward-selection")
            surface.redo()
            assertProbe(!surface.probeState().canonical.contains("**bold**"),"hidden-strong-redo-deletes-construct")
            assertProbe(surface.probeState().anchor == boldStart && surface.probeState().active == boldStart,"hidden-strong-redo-deletion-caret")
        }

        resetScenario("isolated-arrow-movement-breaks-typing")
        surface.probeSetCaret(surface.probeVisualUTF16Length())
        surface.insertText("a",replacementRange:NSRange(location:NSNotFound,length:0))
        invokeArrowKey(left:true)
        invokeArrowKey(left:false)
        surface.insertText("b",replacementRange:NSRange(location:NSNotFound,length:0))
        surface.undo()
        assertProbe(surface.probeState().canonical.hasSuffix("a"),"arrow-movement-breaks-typing-unit")

        resetScenario("isolated-keyboard-unicode-grapheme")
        if let zhStart = utf16Location(of:"中") {
            surface.probeSetCaret(zhStart)
            let noMutationCount = surface.probeState().transactions
            invokeArrowKey(left:false)
            assertProbe(surface.probeState().active == zhStart + 1,"keyboard-unicode-after-chinese-index")
            invokeArrowKey(left:false)
            assertProbe(surface.probeState().active == zhStart + 2,"keyboard-unicode-after-second-chinese-index")
            if let emojiStart = utf16Location(of:"😄") {
                surface.probeSetCaret(emojiStart)
                invokeArrowKey(left:false)
                assertProbe(surface.probeState().active == emojiStart + 2,"keyboard-unicode-after-emoji-index")
                invokeArrowKey(left:true)
                assertProbe(surface.probeState().active == emojiStart,"keyboard-unicode-before-emoji-index")
            }
            assertProbe(surface.probeState().transactions == noMutationCount,"keyboard-movement-no-transaction")
        }

        assertProbe(surface.probeReset(source:"ab\ncd\nef"),"keyboard-multiline-fixture-reset")
        writeCustomLine("SCENARIO isolated-keyboard-vertical-lines",path:path)
        surface.probeSetCaret(1)
        invokeKey(125)
        assertProbe(surface.probeState().active == 4,"keyboard-down-first-line-index")
        invokeKey(125)
        assertProbe(surface.probeState().active == 7,"keyboard-down-second-line-index")
        invokeKey(126)
        assertProbe(surface.probeState().active == 4,"keyboard-up-second-line-index")
        invokeKey(126)
        assertProbe(surface.probeState().active == 1,"keyboard-up-first-line-index")

        writeCustomLine("SCENARIO isolated-keyboard-line-document-home-end",path:path)
        surface.probeSetCaret(4)
        invokeKey(115)
        assertProbe(surface.probeState().active == 3,"keyboard-home-line-start-index")
        invokeKey(119)
        assertProbe(surface.probeState().active == 5,"keyboard-end-line-end-index")
        invokeKey(126,command:true)
        assertProbe(surface.probeState().active == 0,"keyboard-cmd-up-document-start-index")
        invokeKey(125,command:true)
        assertProbe(surface.probeState().active == 8,"keyboard-cmd-down-document-end-index")

        writeCustomLine("SCENARIO isolated-keyboard-shift-direction",path:path)
        surface.probeSetCaret(0)
        invokeKey(124,shift:true)
        invokeKey(124,shift:true)
        assertProbe(surface.probeState().anchor == 0 && surface.probeState().active == 2 && surface.probeState().direction == "forward","keyboard-shift-right-forward-selection")
        surface.probeSetCaret(5)
        invokeKey(123,shift:true)
        invokeKey(123,shift:true)
        assertProbe(surface.probeState().anchor == 5 && surface.probeState().active == 3 && surface.probeState().direction == "backward","keyboard-shift-left-backward-selection")

        resetScenario("isolated-keyboard-hidden-boundaries")
        surface.probeSetCaret(0)
        if let boldStart = utf16Location(of:"bold"),let linkStart = utf16Location(of:"link"),let codeStart = utf16Location(of:"code") {
            let initialCount = surface.probeState().transactions
            surface.probeSetCaret(max(0,boldStart-1))
            var indexes:[Int]=[]
            for _ in 0..<8 { invokeArrowKey(left:false); indexes.append(surface.probeState().active) }
            writeCustomLine("keyboard-hidden-strong-indexes=\(indexes)",path:path)
            assertProbe(indexes == [33,34,35,36,37,38,39,36],"keyboard-hidden-strong-index-matrix")
            surface.probeSetCaret(max(0,linkStart-1))
            var linkIndexes:[Int]=[]
            for _ in 0..<5 { invokeArrowKey(left:false); linkIndexes.append(surface.probeState().active) }
            writeCustomLine("keyboard-hidden-link-indexes=\(linkIndexes)",path:path)
            assertProbe(linkIndexes == [44,45,46,47,48],"keyboard-hidden-link-index-matrix")
            surface.probeSetCaret(max(0,codeStart-1))
            var codeIndexes:[Int]=[]
            for _ in 0..<5 { invokeArrowKey(left:false); codeIndexes.append(surface.probeState().active) }
            writeCustomLine("keyboard-hidden-code-indexes=\(codeIndexes)",path:path)
            assertProbe(codeIndexes == [52,53,54,55,48],"keyboard-hidden-code-index-matrix")
            assertProbe(surface.probeState().transactions == initialCount,"keyboard-hidden-movement-no-transaction")
        }

        resetScenario("isolated-keyboard-ime-movement-cancels")
        surface.probeSetCaret(surface.probeVisualUTF16Length())
        surface.setMarkedText("n",selectedRange:surface.selectedRange(),replacementRange:NSRange(location:NSNotFound,length:0))
        invokeArrowKey(left:true)
        assertProbe(surface.probeState().marked.isEmpty,"keyboard-movement-cancels-ime-composition")

        resetScenario("isolated-inserttext-explicit-ascii")
        surface.insertText("X",replacementRange:NSRange(location:9,length:9))
        let explicitASCII = surface.probeState().canonical
        assertProbe(explicitASCII.contains("X text."),"inserttext-explicit-ascii-replaced")
        surface.undo()
        assertProbe(surface.probeState().canonical == spikeInitialDocument,"inserttext-explicit-ascii-undo")
        surface.redo()
        assertProbe(surface.probeState().canonical == explicitASCII,"inserttext-explicit-ascii-redo")

        resetScenario("isolated-inserttext-explicit-unicode")
        surface.insertText("好",replacementRange:NSRange(location:60,length:2))
        let explicitUnicode = surface.probeState().canonical
        assertProbe(explicitUnicode.contains("中文 好 text"),"inserttext-explicit-unicode-replaced")
        surface.undo()
        assertProbe(surface.probeState().canonical == spikeInitialDocument,"inserttext-explicit-unicode-undo")
        surface.redo()
        assertProbe(surface.probeState().canonical == explicitUnicode,"inserttext-explicit-unicode-redo")

        resetScenario("isolated-inserttext-explicit-rejections")
        let rejectionBaseline = surface.probeState().canonical
        let rejectionCount = surface.probeState().transactions
        surface.insertText("X",replacementRange:NSRange(location:30,length:3))
        assertProbe(surface.probeState().canonical == rejectionBaseline && surface.probeState().transactions == rejectionCount,"inserttext-cross-hidden-rejected")
        surface.insertText("X",replacementRange:NSRange(location:999,length:2))
        assertProbe(surface.probeState().canonical == rejectionBaseline && surface.probeState().transactions == rejectionCount,"inserttext-invalid-range-noop")

        assertProbe(surface.probeReset(source:"ab"),"inserttext-coalescing-fixture-reset")
        writeCustomLine("SCENARIO isolated-inserttext-explicit-breaks-typing",path:path)
        surface.probeSetCaret(2)
        surface.insertText("x",replacementRange:NSRange(location:NSNotFound,length:0))
        surface.insertText("y",replacementRange:NSRange(location:2,length:0))
        surface.undo()
        assertProbe(surface.probeState().canonical == "abx","inserttext-explicit-breaks-prior-typing")

        assertProbe(surface.probeReset(source:"one two! 中文😄x"),"word-fixture-reset")
        writeCustomLine("SCENARIO isolated-keyboard-word-movement",path:path)
        surface.probeSetCaret(0)
        var wordIndexes:[Int]=[]
        for _ in 0..<6 { invokeKey(124,option:true); wordIndexes.append(surface.probeState().active) }
        writeCustomLine("word-forward-indexes=\(wordIndexes)",path:path)
        assertProbe(wordIndexes.count == 6 && wordIndexes.first! > 0 && wordIndexes.last! >= wordIndexes.first!,"keyboard-word-forward-deterministic")
        surface.probeSetCaret(surface.probeVisualUTF16Length())
        invokeKey(123,option:true)
        let wordBack = surface.probeState().active
        writeCustomLine("word-back-index=\(wordBack)",path:path)
        assertProbe(wordBack < surface.probeVisualUTF16Length(),"keyboard-word-backward-moves")
        surface.probeSetCaret(4)
        invokeKey(124,shift:true,option:true)
        assertProbe(surface.probeState().direction == "forward" && surface.probeState().active > 4,"keyboard-option-shift-forward-selection")
        invokeKey(123,shift:true,option:true)
        assertProbe(surface.probeState().active == 9 && surface.probeState().direction == "forward","keyboard-option-shift-backward-deterministic")
        surface.probeSetCaret(surface.probeVisualUTF16Length())
        invokeKey(123,shift:true,option:true)
        assertProbe(surface.probeState().active == 13 && surface.probeState().direction == "backward","keyboard-option-shift-backward-selection")

        writeCustomLine("SCENARIO isolated-keyboard-word-deletion",path:path)
        surface.probeSetCaret(surface.probeVisualUTF16Length())
        let beforeDelete = surface.probeState().canonical
        invokeKey(51,option:true)
        let afterDelete = surface.probeState().canonical
        writeCustomLine("word-delete-before=\(beforeDelete.debugDescription) after=\(afterDelete.debugDescription)",path:path)
        assertProbe(afterDelete.count < beforeDelete.count,"keyboard-option-backspace-deletes")
        surface.undo()
        assertProbe(surface.probeState().canonical == beforeDelete,"keyboard-option-backspace-undo-byte-exact")
        surface.redo()
        assertProbe(surface.probeState().canonical == afterDelete,"keyboard-option-backspace-redo-byte-exact")

        resetScenario("isolated-keyboard-word-hidden-strong")
        if let boldStart = utf16Location(of:"bold") {
            surface.probeSetCaret(boldStart+4)
            invokeKey(51,option:true)
            assertProbe(!surface.probeState().canonical.contains("**bold**"),"keyboard-option-backspace-full-strong-atomic")
            surface.undo()
            assertProbe(surface.probeState().canonical == spikeInitialDocument,"keyboard-option-hidden-undo-byte-exact")
        }

        resetScenario("isolated-document-lifecycle")
        let lifecycleInput = "/tmp/typora-phase47-input.md"
        let lifecycleOutput = "/tmp/typora-phase47-output.md"
        let lifecycleEditedOutput = "/tmp/typora-phase47-edited.md"
        let lifecycleEmptyOutput = "/tmp/typora-phase47-empty.md"
        for file in [lifecycleInput,lifecycleOutput,lifecycleEditedOutput,lifecycleEmptyOutput] { try? FileManager.default.removeItem(atPath:file) }
        let lifecycleSource = "# Title  \r\n\r\nhello **bold**\n中文 😄  \n\n"
        try? Data(lifecycleSource.utf8).write(to:URL(fileURLWithPath:lifecycleInput))
        var loadError = ""
        do { try surface.loadMarkdownDocument(from:lifecycleInput) } catch { loadError = String(describing:error) }
        writeCustomLine("document-load \(surface.probeDocumentEvidence()) error=\(loadError)",path:path)
        writeCustomLine("document-architecture owner=\(surface.document == nil ? "none" : "MarkdownDocument") windowControllers=\(surface.document?.windowControllers.count ?? 0)",path:path)
        assertProbe(surface.document != nil && (surface.document?.windowControllers.count ?? 0) == 1,"document-nsdocument-owner-window-controller")
        assertProbe(loadError.isEmpty && surface.probeState().canonical == lifecycleSource,"document-load-exact-canonical")
        assertProbe(surface.probeDocumentEvidence().contains("dirty=false"),"document-load-clean")
        var saveError = ""
        do { try surface.saveMarkdownDocument(to:lifecycleOutput) } catch { saveError = String(describing:error) }
        let roundtripBytes = (try? Data(contentsOf:URL(fileURLWithPath:lifecycleOutput))) ?? Data()
        assertProbe(saveError.isEmpty && roundtripBytes == Data(lifecycleSource.utf8),"document-no-edit-save-byte-identical")
        surface.probeSetCaret(surface.probeVisualUTF16Length())
        surface.insertText("Z",replacementRange:NSRange(location:NSNotFound,length:0))
        assertProbe(surface.probeDocumentEvidence().contains("dirty=true"),"document-edit-dirty")
        surface.undo()
        assertProbe(surface.probeDocumentEvidence().contains("dirty=false"),"document-undo-to-saved-clean")
        surface.redo()
        assertProbe(surface.probeDocumentEvidence().contains("dirty=true"),"document-redo-dirty")
        do { try surface.saveMarkdownDocument(to:lifecycleEditedOutput) } catch { saveError = String(describing:error) }
        let editedBytes = (try? Data(contentsOf:URL(fileURLWithPath:lifecycleEditedOutput))) ?? Data()
        assertProbe(editedBytes == Data((lifecycleSource + "Z").utf8),"document-edit-save-byte-exact")
        let readonlyDirectory = "/tmp/typora-phase47-readonly"
        let readonlyTarget = readonlyDirectory + "/locked.md"
        try? FileManager.default.removeItem(atPath:readonlyDirectory)
        try? FileManager.default.createDirectory(atPath:readonlyDirectory,withIntermediateDirectories:true)
        try? Data("original".utf8).write(to:URL(fileURLWithPath:readonlyTarget))
        try? FileManager.default.setAttributes([.posixPermissions:0o444],ofItemAtPath:readonlyTarget)
        try? FileManager.default.setAttributes([.posixPermissions:0o555],ofItemAtPath:readonlyDirectory)
        var failureCaught = false
        do { try surface.saveMarkdownDocument(to:readonlyTarget) } catch { failureCaught = true }
        let afterFailure = (try? Data(contentsOf:URL(fileURLWithPath:readonlyTarget))) ?? Data()
        try? FileManager.default.setAttributes([.posixPermissions:0o755],ofItemAtPath:readonlyDirectory)
        try? FileManager.default.setAttributes([.posixPermissions:0o644],ofItemAtPath:readonlyTarget)
        try? FileManager.default.removeItem(atPath:readonlyDirectory)
        writeCustomLine("document-save-failure caught=\(failureCaught)",path:path)
        assertProbe(failureCaught && afterFailure == Data("original".utf8),"document-save-failure-preserves-target")
        let invalidUTF8Path = "/tmp/typora-phase47-invalid.md"
        try? Data([0xff,0xfe]).write(to:URL(fileURLWithPath:invalidUTF8Path))
        var invalidUTF8Rejected = false
        do { try surface.loadMarkdownDocument(from:invalidUTF8Path) } catch { invalidUTF8Rejected = true }
        assertProbe(invalidUTF8Rejected,"document-invalid-utf8-rejected")
        try? FileManager.default.removeItem(atPath:invalidUTF8Path)

        do {
            try surface.newEmptyMarkdownDocument()
            try surface.saveMarkdownDocument(to:lifecycleEmptyOutput)
        } catch { }
        let emptyBytes = (try? Data(contentsOf:URL(fileURLWithPath:lifecycleEmptyOutput))) ?? Data([1])
        assertProbe(emptyBytes.count == 0,"document-empty-save-zero-bytes")

        resetScenario("isolated-menu-document-open-save")
        let menuInput = "/tmp/typora-phase48-menu-input.md"
        let menuOther = "/tmp/typora-phase48-menu-other.md"
        let menuSaveAs = "/tmp/typora-phase48-save-as.md"
        for file in [menuInput,menuOther,menuSaveAs] { try? FileManager.default.removeItem(atPath:file) }
        let menuSource = "menu **bold**\n中文 😄\n"
        try? Data(menuSource.utf8).write(to:URL(fileURLWithPath:menuInput))
        try? Data("other".utf8).write(to:URL(fileURLWithPath:menuOther))
        let openStartCount = NSDocumentController.shared.documents.count
        surface.probeOpenPanelPath = menuInput
        surface.probeSavePanelPath = nil
        assertProbe(invokeMenuAction("openDocument:",title:"Open…",label:"document-open-independent"),"menu-open-action-delivered")
        let markdownDocs = { NSDocumentController.shared.documents.compactMap { $0 as? MarkdownDocument } }
        guard let menuDocument = markdownDocs().first(where:{ $0.fileURL?.path == menuInput }),let menuSurface = menuDocument.editorSurface,let menuWindow = menuDocument.windowControllers.first?.window else {
            assertProbe(false,"menu-open-independent-document-created")
            return
        }
        assertProbe(menuDocument !== surface.document,"menu-open-creates-independent-document")
        assertProbe(surface.probeState().canonical == spikeInitialDocument,"menu-open-does-not-replace-current-document")
        assertProbe(menuSurface.probeState().canonical == menuSource,"menu-open-canonical-exact")
        assertProbe(menuSurface.probeState().transactions == 0 && !(menuSurface.undoManager?.canUndo ?? true),"menu-open-new-document-clean-undo-state")
        assertProbe(NSDocumentController.shared.documents.count == openStartCount + 1,"menu-open-controller-count-increases")

        menuWindow.makeKeyAndOrderFront(nil)
        menuWindow.makeFirstResponder(menuSurface)
        menuSurface.probeSetCaret(menuSurface.probeVisualUTF16Length())
        menuSurface.insertText("M",replacementRange:NSRange(location:NSNotFound,length:0))
        assertProbe(menuDocument.isDocumentEdited,"menu-save-enabled-after-edit")
        assertProbe(invokeMenuAction("saveDocument:",title:"Save",label:"document-save",validator:menuSurface),"menu-save-action-delivered")
        let menuSavedBytes = (try? Data(contentsOf:URL(fileURLWithPath:menuInput))) ?? Data()
        assertProbe(menuSavedBytes == Data((menuSource + "M").utf8),"menu-save-byte-exact")
        let cleanSaveItem = NSMenuItem(title:"Save",action:#selector(CustomTextKitInputSurface.saveDocument(_:)),keyEquivalent:"s")
        assertProbe(!menuSurface.validateUserInterfaceItem(cleanSaveItem),"menu-save-disabled-when-clean")

        menuSurface.insertText("N",replacementRange:NSRange(location:NSNotFound,length:0))
        let dirtyMenuCanonical = menuSurface.probeState().canonical
        menuSurface.probeOpenPanelPath = menuOther
        assertProbe(invokeMenuAction("openDocument:",title:"Open…",label:"document-open-while-dirty",validator:menuSurface),"menu-open-dirty-action-delivered")
        guard let otherDocument = markdownDocs().first(where:{ $0.fileURL?.path == menuOther }),let otherSurface = otherDocument.editorSurface,let otherWindow = otherDocument.windowControllers.first?.window else {
            assertProbe(false,"menu-open-dirty-created-independent-document")
            return
        }
        assertProbe(menuSurface.probeState().canonical == dirtyMenuCanonical,"menu-open-dirty-current-document-unchanged")
        assertProbe(menuDocument.lastUnsavedDecision == "not-requested","menu-open-dirty-no-unsaved-prompt")
        assertProbe(otherDocument !== menuDocument && otherSurface.probeState().canonical == "other","menu-open-dirty-independent-canonical")

        menuSurface.probeOpenPanelPath = menuOther
        menuWindow.makeKeyAndOrderFront(nil)
        menuWindow.makeFirstResponder(menuSurface)
        let duplicateCount = NSDocumentController.shared.documents.count
        assertProbe(invokeMenuAction("openDocument:",title:"Open…",label:"document-open-duplicate",validator:menuSurface),"menu-open-duplicate-action-delivered")
        let duplicateMatches = markdownDocs().filter { $0.fileURL?.path == menuOther }
        writeCustomLine("menu-open-duplicate countBefore=\(duplicateCount) countAfter=\(NSDocumentController.shared.documents.count) firstResponderIsExisting=\(otherWindow.firstResponder === otherSurface)",path:path)
        assertProbe(NSDocumentController.shared.documents.count == duplicateCount && duplicateMatches.count == 1,"menu-open-duplicate-no-new-document")
        assertProbe(otherWindow.firstResponder === otherSurface,"menu-open-duplicate-focuses-existing-document")

        menuWindow.makeKeyAndOrderFront(nil)
        menuWindow.makeFirstResponder(menuSurface)
        menuSurface.probeSavePanelPath = menuSaveAs
        assertProbe(invokeMenuAction("saveDocumentAs:",title:"Save As…",label:"document-save-as",validator:menuSurface),"menu-save-as-action-delivered")
        assertProbe((try? Data(contentsOf:URL(fileURLWithPath:menuSaveAs))) == Data(menuSurface.probeState().canonical.utf8),"menu-save-as-byte-exact")
        surface.probeOpenPanelPath = nil
        surface.probeSavePanelPath = nil
        menuSurface.probeOpenPanelPath = nil
        menuSurface.probeSavePanelPath = nil
        otherDocument.close()
        menuDocument.close()

        resetScenario("isolated-accessibility-hidden-contract")
        let accessibilityValue = (surface.accessibilityValue() as? String) ?? ""
        assertProbe(!accessibilityValue.contains("**") && !accessibilityValue.contains("(dest)") && !accessibilityValue.contains("`"),"accessibility-idle-hidden-nonleak")
        assertProbe(surface.probeSettabilityEvidence() == "selectedTextSettable=true selectedTextRangeSettable=true","accessibility-settability-advertised")
        if let boldRange = surface.probeState().visual.range(of:"bold") {
            let visual = surface.probeState().visual
            let start = visual.utf16.distance(from:visual.utf16.startIndex,to:boldRange.lowerBound)
            surface.probeSetCaret(0)
            surface.probeSetAccessibilitySelection(start:max(0,start-1),length:3)
            let rejectedBaseline = surface.probeState().canonical
            surface.probeAccessibilityReplaceSelection("X")
            assertProbe(surface.probeState().canonical == rejectedBaseline,"accessibility-cross-hidden-reject-no-mutation")
        }
        resetScenario("isolated-ime-range-classification")
        surface.probeSetCaret(surface.probeVisualUTF16Length())
        surface.setMarkedText("n",selectedRange:surface.selectedRange(),replacementRange:NSRange(location:NSNotFound,length:0))
        surface.setMarkedText("ni",selectedRange:surface.selectedRange(),replacementRange:surface.markedRange())
        assertProbe(surface.probeState().marked == "ni","ime-virtual-update-marked-state")
        surface.insertText("你",replacementRange:surface.markedRange())
        assertProbe(surface.probeState().canonical.hasSuffix("你"),"ime-virtual-commit-canonical")
        surface.undo()

        resetScenario("isolated-ime-composition-caret-selection")
        surface.probeSetCaret(surface.probeVisualUTF16Length())
        let baselineTransactionCount = surface.probeState().transactions
        surface.setMarkedText("abcd",selectedRange:NSRange(location:2,length:0),replacementRange:NSRange(location:NSNotFound,length:0))
        let asciiCaretEvidence = surface.probeMarkedSelectionEvidence()
        writeCustomLine("ime-composition-ascii-caret \(asciiCaretEvidence)",path:path)
        assertProbe(asciiCaretEvidence.contains("markedSelection=2,0"),"ime-composition-ascii-caret-preserved")
        surface.setMarkedText("abcd",selectedRange:NSRange(location:1,length:2),replacementRange:NSRange(location:NSNotFound,length:0))
        writeCustomLine("ime-composition-nonempty \(surface.probeMarkedSelectionEvidence())",path:path)
        assertProbe(surface.probeState().transactions == baselineTransactionCount,"ime-composition-selection-no-transaction")
        assertProbe(surface.probeMarkedSelectionEvidence().contains("markedSelection=1,2"),"ime-composition-nonempty-selection-preserved")
        surface.insertText("中",replacementRange:NSRange(location:NSNotFound,length:0))
        assertProbe(surface.probeState().transactions == baselineTransactionCount + 1,"ime-composition-commit-exactly-one-transaction")
        assertProbe(surface.probeMarkedSelectionEvidence().contains("markedSelection=0,0"),"ime-composition-commit-clears-selection")

        resetScenario("isolated-ime-composition-unicode-cancel")
        surface.probeSetCaret(surface.probeVisualUTF16Length())
        surface.setMarkedText("中😄x",selectedRange:NSRange(location:3,length:0),replacementRange:NSRange(location:NSNotFound,length:0))
        writeCustomLine("ime-composition-unicode \(surface.probeMarkedSelectionEvidence())",path:path)
        assertProbe(surface.probeMarkedSelectionEvidence().contains("markedSelection=3,0"),"ime-composition-unicode-caret-preserved")
        surface.unmarkText()
        assertProbe(surface.probeState().marked.isEmpty && surface.probeMarkedSelectionEvidence().contains("markedSelection=0,0"),"ime-composition-cancel-clears-selection")
        surface.setMarkedText("abc",selectedRange:NSRange(location:99,length:2),replacementRange:NSRange(location:NSNotFound,length:0))
        assertProbe(surface.probeMarkedSelectionEvidence().contains("markedSelection=3,0"),"ime-composition-invalid-selection-fallback-end")
        surface.unmarkText()

        writeCustomLine("SCENARIO isolated-table-edit-ownership",path:path)
        let tableSource="| a | b |\n| --- | --- |\n| c | d |\n\nafter\n"
        assertProbe(surface.probeReset(source:tableSource),"table-fixture-reset")
        if let aIndex = utf16Location(of:"a") {
            surface.probeSetCaret(aIndex+1)
            surface.insertText("x",replacementRange:NSRange(location:NSNotFound,length:0))
            assertProbe(surface.probeState().canonical.contains("| ax | b |"),"table-cell-edit-byte-exact")
            surface.undo(); assertProbe(surface.probeState().canonical == tableSource,"table-cell-edit-undo-byte-exact")
            surface.redo(); assertProbe(surface.probeState().canonical.contains("| ax | b |"),"table-cell-edit-redo-byte-exact")
            surface.undo()
        }
        if let hyphen = utf16Location(of:"---") {
            surface.probeSetCaret(hyphen+1)
            invokeKey(51)
            assertProbe(surface.probeState().canonical.contains("| -- | --- |"),"table-delimiter-edit-dissolves-gracefully")
            assertProbe(surface.probeState().visual == surface.probeState().canonical,"table-visible-projection-byte-exact")
            surface.undo(); assertProbe(surface.probeState().canonical == tableSource,"table-delimiter-undo-restores-table-bytes")
        }

        writeCustomLine("SCENARIO isolated-table-irregular-absorption-edit",path:path)
        let irregularTable="a | b\n--- | ---\nx | y | z\n# heading\n"
        assertProbe(surface.probeReset(source:irregularTable),"table-irregular-fixture-reset")
        if let xIndex = utf16Location(of:"x") {
            surface.probeSetCaret(xIndex+1)
            surface.insertText("q",replacementRange:NSRange(location:NSNotFound,length:0))
            assertProbe(surface.probeState().canonical.contains("xq | y | z"),"table-irregular-cell-edit-byte-exact")
            assertProbe(surface.probeState().visual == surface.probeState().canonical,"table-irregular-projection-source-visible")
            surface.undo()
            assertProbe(surface.probeState().canonical == irregularTable,"table-irregular-edit-undo-byte-exact")
        }

        writeCustomLine("SCENARIO isolated-table-escaped-pipe-edit",path:path)
        let escapedTable="a \\| b | c\n--- | ---\n"
        assertProbe(surface.probeReset(source:escapedTable),"table-escaped-fixture-reset")
        if let slash = utf16Location(of:"\\") {
            surface.probeSetCaret(slash+1)
            invokeKey(51)
            assertProbe(surface.probeState().canonical == "a | b | c\n--- | ---\n","table-escaped-backslash-delete-byte-exact")
            surface.undo()
            assertProbe(surface.probeState().canonical == escapedTable,"table-escaped-backslash-undo-byte-exact")
        }

        writeCustomLine("SCENARIO isolated-multi-document-controller",path:path)
        let multiAPath = "/tmp/typora-phase51-a.md"
        let multiBPath = "/tmp/typora-phase51-b.md"
        for file in [multiAPath,multiBPath] { try? FileManager.default.removeItem(atPath:file) }
        try? Data("alpha **one**\n".utf8).write(to:URL(fileURLWithPath:multiAPath))
        try? Data("beta `two`\n".utf8).write(to:URL(fileURLWithPath:multiBPath))
        let documentController = NSDocumentController.shared
        let multiStartCount = documentController.documents.count
        surface.probeOpenPanelPath = multiAPath
        assertProbe(invokeMenuAction("openDocument:",title:"Open…",label:"multi-open-a"),"multi-open-a-menu-delivered")
        let markdownDocuments = { documentController.documents.compactMap { $0 as? MarkdownDocument } }
        if let documentA = markdownDocuments().first(where:{ $0.fileURL?.path == multiAPath }),let surfaceA = documentA.editorSurface {
            assertProbe(documentA !== surface.document,"multi-open-a-independent-document")
            assertProbe(surfaceA.probeState().canonical == "alpha **one**\n","multi-a-canonical-exact")
            assertProbe(documentController.documents.count == multiStartCount + 1,"multi-controller-registered-a")

            surfaceA.probeOpenPanelPath = multiBPath
            assertProbe(invokeMenuAction("openDocument:",title:"Open…",label:"multi-open-b"),"multi-open-b-menu-delivered")
            if let documentB = markdownDocuments().first(where:{ $0.fileURL?.path == multiBPath }),let surfaceB = documentB.editorSurface {
                assertProbe(documentB !== documentA && surfaceB !== surfaceA,"multi-open-b-independent-document")
                assertProbe(surfaceB.probeState().canonical == "beta `two`\n","multi-b-canonical-exact")
                assertProbe(documentController.documents.count == multiStartCount + 2,"multi-controller-registered-b")

                surfaceA.probeSetCaret(surfaceA.probeVisualUTF16Length())
                surfaceA.insertText("X",replacementRange:NSRange(location:NSNotFound,length:0))
                assertProbe(documentA.isDocumentEdited && !documentB.isDocumentEdited,"multi-edit-a-dirty-b-clean")
                assertProbe(surfaceA.probeState().transactions == 1 && surfaceB.probeState().transactions == 0,"multi-undo-managers-independent")
                surfaceA.undo()
                assertProbe(!documentA.isDocumentEdited && surfaceB.probeState().canonical == "beta `two`\n","multi-undo-a-does-not-affect-b")

                surfaceA.probeSetCaret(surfaceA.probeVisualUTF16Length())
                surfaceA.insertText("X",replacementRange:NSRange(location:NSNotFound,length:0))
                if let windowA = documentA.windowControllers.first?.window {
                    windowA.makeKeyAndOrderFront(nil)
                    windowA.makeFirstResponder(surfaceA)
                }
                let multiSaveItem = NSMenuItem(title:"Save",action:#selector(CustomTextKitInputSurface.saveDocument(_:)),keyEquivalent:"s")
                let multiSaveEnabled = surfaceA.validateUserInterfaceItem(multiSaveItem)
                let multiSaveDelivered = multiSaveEnabled && NSApp.sendAction(#selector(CustomTextKitInputSurface.saveDocument(_:)),to:nil,from:multiSaveItem)
                writeCustomLine("multi-save-a enabled=\(multiSaveEnabled) delivered=\(multiSaveDelivered) firstResponderIsA=\(documentA.windowControllers.first?.window?.firstResponder === surfaceA)",path:path)
                assertProbe(multiSaveDelivered,"multi-save-a-menu-delivered")
                assertProbe((try? Data(contentsOf:URL(fileURLWithPath:multiAPath))) == Data("alpha **one**\nX".utf8),"multi-save-a-byte-exact")
                assertProbe((try? Data(contentsOf:URL(fileURLWithPath:multiBPath))) == Data("beta `two`\n".utf8),"multi-save-a-leaves-b-file-unchanged")

                surfaceB.probeSetCaret(surfaceB.probeVisualUTF16Length())
                surfaceB.insertText("Y",replacementRange:NSRange(location:NSNotFound,length:0))
                documentB.unsavedDecisionProvider = { .cancel }
                if let windowB = documentB.windowControllers.first?.window {
                    windowB.performClose(nil)
                    assertProbe(windowB.isVisible && documentA.windowControllers.first?.window?.isVisible == true,"multi-close-cancel-only-b-stays-open")
                    documentB.unsavedDecisionProvider = { .discard }
                    windowB.performClose(nil)
                    assertProbe(!windowB.isVisible && documentA.windowControllers.first?.window?.isVisible == true,"multi-close-discard-b-leaves-a-open")
                } else {
                    assertProbe(false,"multi-close-b-window-present")
                }

                let existingBeforeNew = Set(documentController.documents.map { ObjectIdentifier($0) })
                let countBeforeNew = documentController.documents.count
                let newItem = NSMenuItem(title:"New",action:#selector(CustomTextKitInputSurface.newDocument(_:)),keyEquivalent:"n")
                let newDelivered = NSApp.sendAction(#selector(CustomTextKitInputSurface.newDocument(_:)),to:nil,from:newItem)
                let newDocument = documentController.documents.first { !existingBeforeNew.contains(ObjectIdentifier($0)) } as? MarkdownDocument
                writeCustomLine("multi-new delivered=\(newDelivered) countBefore=\(countBeforeNew) countAfter=\(documentController.documents.count)",path:path)
                assertProbe(newDelivered && documentController.documents.count == countBeforeNew + 1,"multi-new-menu-creates-independent-document")
                assertProbe(newDocument != nil && newDocument !== documentA && newDocument?.fileURL == nil && newDocument?.currentCanonical == "","multi-new-unbound-empty-independent")
                newDocument?.close()
                documentA.close()
            } else {
                assertProbe(false,"multi-open-b-created")
            }
        } else {
            assertProbe(false,"multi-open-a-created")
        }
        surface.probeOpenPanelPath = nil

        writeCustomLine("SCENARIO isolated-document-close-prompt",path:path)
        func runCloseCase(_ label:String,decision:UnsavedChangesDecision?,dirty:Bool,saveFailure:Bool=false)->(visible:Bool,bytes:Data,decision:String,delegateIsDocument:Bool){
            let file = "/tmp/typora-phase50-close-\(label).md"
            try? FileManager.default.removeItem(atPath:file)
            try? Data("base".utf8).write(to:URL(fileURLWithPath:file))
            let document = MarkdownDocument()
            try? document.installInitialDocument("base")
            document.makeWindowControllers()
            try? document.loadReplacingContents(from:file)
            guard let closeSurface = document.editorSurface,let closeWindow = document.windowControllers.first?.window else { return (false,Data(),"missing",false) }
            if dirty {
                closeSurface.probeSetCaret(closeSurface.probeVisualUTF16Length())
                closeSurface.insertText("X",replacementRange:NSRange(location:NSNotFound,length:0))
            }
            if saveFailure { document.fileURL = URL(fileURLWithPath:"/tmp/typora-phase50-close-no-dir/out.md") }
            if let decision { document.unsavedDecisionProvider = { decision } }
            let delegateIsDocument = closeWindow.delegate === document
            closeWindow.performClose(nil)
            let bytes = (try? Data(contentsOf:URL(fileURLWithPath:file))) ?? Data()
            writeCustomLine("close-case \(label) visible=\(closeWindow.isVisible) decision=\(document.lastUnsavedDecision) delegateIsDocument=\(delegateIsDocument)",path:path)
            return (closeWindow.isVisible,bytes,document.lastUnsavedDecision,delegateIsDocument)
        }
        let closeCancel = runCloseCase("cancel",decision:.cancel,dirty:true)
        assertProbe(closeCancel.visible && closeCancel.bytes == Data("base".utf8) && closeCancel.decision == "cancel","close-dirty-cancel-preserves-open-document")
        let closeDiscard = runCloseCase("discard",decision:.discard,dirty:true)
        assertProbe(!closeDiscard.visible && closeDiscard.bytes == Data("base".utf8) && closeDiscard.decision == "discard","close-dirty-discard-closes-without-save")
        let closeSave = runCloseCase("save",decision:.save,dirty:true)
        assertProbe(!closeSave.visible && closeSave.bytes == Data("baseX".utf8) && closeSave.decision == "save","close-dirty-save-writes-and-closes")
        let closeFailure = runCloseCase("save-failure",decision:.save,dirty:true,saveFailure:true)
        assertProbe(closeFailure.visible && closeFailure.decision == "save-failed","close-save-failure-keeps-open")
        let closeClean = runCloseCase("clean",decision:nil,dirty:false)
        assertProbe(!closeClean.visible && closeClean.decision == "clean","close-clean-closes-directly")

        writeCustomLine("SCENARIO isolated-document-close-callback-contract",path:path)
        func runCloseCallbackCase(_ label:String,decision:UnsavedChangesDecision,saveFailure:Bool=false)->(visible:Bool,bytes:Data,decision:String,callbacks:[Bool],invocations:Int){
            let file = "/tmp/typora-phase52-callback-\(label).md"
            try? FileManager.default.removeItem(atPath:file)
            try? Data("base".utf8).write(to:URL(fileURLWithPath:file))
            let document = MarkdownDocument()
            try? document.installInitialDocument("base")
            document.makeWindowControllers()
            try? document.loadReplacingContents(from:file)
            if let closeSurface = document.editorSurface {
                closeSurface.probeSetCaret(closeSurface.probeVisualUTF16Length())
                closeSurface.insertText("X",replacementRange:NSRange(location:NSNotFound,length:0))
            }
            if saveFailure { document.fileURL = URL(fileURLWithPath:"/tmp/typora-phase52-callback-no-dir/out.md") }
            document.unsavedDecisionProvider = { decision }
            let delegate = CloseProbeDelegate()
            document.canClose(withDelegate:delegate,shouldClose:#selector(CloseProbeDelegate.document(_:shouldClose:contextInfo:)),contextInfo:nil)
            let visible = document.windowControllers.first?.window?.isVisible ?? false
            let bytes = (try? Data(contentsOf:URL(fileURLWithPath:file))) ?? Data()
            writeCustomLine("close-callback \(label) visible=\(visible) decision=\(document.lastUnsavedDecision) callbacks=\(delegate.receivedShouldClose) invocations=\(document.canCloseInvocationCount)",path:path)
            return (visible,bytes,document.lastUnsavedDecision,delegate.receivedShouldClose,document.canCloseInvocationCount)
        }
        let callbackCancel = runCloseCallbackCase("cancel",decision:.cancel)
        assertProbe(callbackCancel.visible && callbackCancel.callbacks == [false] && callbackCancel.invocations == 1,"close-callback-cancel-false-no-close-no-recursion")
        let callbackDiscard = runCloseCallbackCase("discard",decision:.discard)
        assertProbe(!callbackDiscard.visible && callbackDiscard.bytes == Data("base".utf8) && callbackDiscard.callbacks == [true] && callbackDiscard.invocations == 1,"close-callback-discard-true-close-no-write")
        let callbackSave = runCloseCallbackCase("save",decision:.save)
        assertProbe(!callbackSave.visible && callbackSave.bytes == Data("baseX".utf8) && callbackSave.callbacks == [true] && callbackSave.invocations == 1,"close-callback-save-true-write-close-no-recursion")
        let callbackFailure = runCloseCallbackCase("failure",decision:.save,saveFailure:true)
        assertProbe(callbackFailure.visible && callbackFailure.callbacks == [false] && callbackFailure.invocations == 1,"close-callback-save-failure-false-no-close")

        writeCustomLine("SCENARIO segmented-shadow-undomanager-packaging",path:path)
        let segmentedCases:[(String,String,String)] = [
            ("quote","> **a\n> b**","> "),
            ("nested-quote","> > **a\n> > b**","> > "),
            ("list","- **a\n  b**","- "),
            ("lazy-quote","> **a\nb**","> "),
            ("crlf-quote","> **a\r\n> b**","> "),
            ("unicode-quote","> **中文\n> 粗体**","> "),
            ("trailing-quote","> **a** tail",">  tail"),
            ("trailing-list","- **a** tail","-  tail"),
            ("trailing-root","**a** tail"," tail"),
            ("trailing-unicode","> **中** 粗体",">  粗体"),
            ("trailing-crlf","> **a** tail\r\n",">  tail\r\n"),
        ]
        for (label,source,residual) in segmentedCases {
            assertProbe(surface.probeReset(source:source),"segmented-reset-\(label)")
            if label == "quote" { surface.probeSetSelection(anchor:4,active:5,backward:false) }
            let result = surface.probePerformSegmentedShadowDeletion(partial:false)
            let deletedState = surface.probeState()
            writeCustomLine("segmented-full \(label) result=\(result) canonical=\(deletedState.canonical.debugDescription)",path:path)
            assertProbe(deletedState.canonical == residual,"segmented-delete-residual-\(label)")
            surface.undo()
            let undoState = surface.probeState()
            writeCustomLine("segmented-undo \(label) canonical=\(undoState.canonical.debugDescription) selection=\(undoState.anchor),\(undoState.active),\(undoState.direction)",path:path)
            assertProbe(undoState.canonical == source,"segmented-undo-byteexact-\(label)")
            if label == "quote" {
                assertProbe(deletedState.anchor == 2 && deletedState.active == 2 && deletedState.direction == "none","segmented-delete-fallback-collapsed-caret-quote")
                assertProbe(undoState.anchor == 4 && undoState.active == 5 && undoState.direction == "forward","segmented-undo-selection-restored-quote")
            }
            surface.redo()
            let redoState = surface.probeState()
            writeCustomLine("segmented-redo \(label) canonical=\(redoState.canonical.debugDescription)",path:path)
            assertProbe(redoState.canonical == residual,"segmented-redo-byteexact-\(label)")
        }
        writeCustomLine("SCENARIO segmented-structural-fail-closed",path:path)
        assertProbe(surface.probeReset(source:"> **a\n> b**"),"segmented-reset-partial-planner")
        let partialPlannerStatus = surface.probeSegmentedStructuralDeleteStatus(partial:true)
        writeCustomLine("segmented-structural-status partial=\(partialPlannerStatus)",path:path)
        assertProbe(partialPlannerStatus == -6,"segmented-structural-partial-fail-closed")
        for (label,source) in [
            ("trailing-sibling","> **a** tail"),
            ("mixed-quote-list","> - **a\n>   b**"),
            ("mixed-list-quote","- > **a\n  > b**"),
        ] {
            assertProbe(surface.probeReset(source:source),"segmented-reset-failclosed-\(label)")
            let status = surface.probeSegmentedStructuralDeleteStatus(partial:false)
            writeCustomLine("segmented-structural-status \(label)=\(status)",path:path)
            assertProbe(status <= 0,"segmented-structural-failclosed-\(label)")
        }
        assertProbe(surface.probeReset(source:"> **a\n> b**"),"segmented-reset-partial")
        surface.probeSetSelection(anchor:4,active:5,backward:false)
        let partialResult = surface.probePerformSegmentedShadowDeletion(partial:true)
        let partialDeleted = surface.probeState()
        writeCustomLine("segmented-partial result=\(partialResult) canonical=\(partialDeleted.canonical.debugDescription)",path:path)
        assertProbe(partialDeleted.canonical == "> **\n> b**","segmented-partial-delete-residual")
        surface.undo()
        let partialUndo = surface.probeState()
        assertProbe(partialUndo.canonical == "> **a\n> b**","segmented-partial-undo-byteexact")
        writeCustomLine("segmented-partial-undo canonical=\(partialUndo.canonical.debugDescription) selection=\(partialUndo.anchor),\(partialUndo.active),\(partialUndo.direction)",path:path)
        surface.redo()
        assertProbe(surface.probeState().canonical == "> **\n> b**","segmented-partial-redo-byteexact")
        writeCustomLine("SCENARIO segmented-replacement-transactions",path:path)
        let replacementCases:[(String,String,String,String)] = [
            ("quote","> **a\n> b**","x","> x"),
            ("list","- **a\n  b**","x","- x"),
            ("trailing-root","**a** tail","X","X tail"),
            ("unicode-quote","> **中文\n> 粗体**","x","> x"),
            ("crlf-quote","> **a\r\n> b**","x","> x"),
        ]
        for (label,source,replacement,residual) in replacementCases {
            assertProbe(surface.probeReset(source:source),"replacement-reset-\(label)")
            if label == "quote" { surface.probeSetSelection(anchor:4,active:5,backward:false) }
            let result = surface.probePerformSegmentedShadowReplacement(partial:false,replacement:replacement,flavor:"replace")
            let replaced = surface.probeState()
            writeCustomLine("replacement-full \(label) result=\(result) canonical=\(replaced.canonical.debugDescription)",path:path)
            assertProbe(replaced.canonical == residual,"replacement-residual-\(label)")
            if label == "quote" {
                assertProbe(replaced.anchor == 3 && replaced.active == 3 && replaced.direction == "none","replacement-post-caret-quote")
            }
            surface.undo()
            let undoState = surface.probeState()
            writeCustomLine("replacement-undo \(label) canonical=\(undoState.canonical.debugDescription) selection=\(undoState.anchor),\(undoState.active),\(undoState.direction)",path:path)
            assertProbe(undoState.canonical == source,"replacement-undo-byteexact-\(label)")
            if label == "quote" {
                assertProbe(undoState.anchor == 4 && undoState.active == 5 && undoState.direction == "forward","replacement-undo-selection-restored-quote")
            }
            surface.redo()
            let redoState = surface.probeState()
            writeCustomLine("replacement-redo \(label) canonical=\(redoState.canonical.debugDescription)",path:path)
            assertProbe(redoState.canonical == residual,"replacement-redo-byteexact-\(label)")
        }

        assertProbe(surface.probeReset(source:"> **a\n> b**"),"replacement-reset-partial")
        surface.probeSetSelection(anchor:4,active:5,backward:false)
        let partialReplaceResult = surface.probePerformSegmentedShadowReplacement(partial:true,replacement:"x",flavor:"replace")
        let partialReplaced = surface.probeState()
        writeCustomLine("replacement-partial result=\(partialReplaceResult) canonical=\(partialReplaced.canonical.debugDescription)",path:path)
        assertProbe(partialReplaced.canonical == "> **x\n> b**","replacement-partial-residual")
        surface.undo()
        let replacementPartialUndo = surface.probeState()
        assertProbe(replacementPartialUndo.canonical == "> **a\n> b**" && replacementPartialUndo.anchor == 4 && replacementPartialUndo.active == 5 && replacementPartialUndo.direction == "forward","replacement-partial-undo-selection")
        surface.redo()
        assertProbe(surface.probeState().canonical == "> **x\n> b**","replacement-partial-redo-byteexact")

        assertProbe(surface.probeReset(source:"> **a\n> b**"),"replacement-reset-paste")
        let pasteResult = surface.probePerformSegmentedShadowReplacement(partial:false,replacement:"P",flavor:"paste")
        let pasted = surface.probeState()
        writeCustomLine("replacement-paste result=\(pasteResult) canonical=\(pasted.canonical.debugDescription)",path:path)
        assertProbe(pasted.canonical == "> P","replacement-paste-residual")
        surface.undo()
        assertProbe(surface.probeState().canonical == "> **a\n> b**","replacement-paste-undo-byteexact")
        surface.redo()
        assertProbe(surface.probeState().canonical == "> P","replacement-paste-redo-byteexact")

        assertProbe(surface.probeReset(source:"> **a\n> b**"),"replacement-reset-crossline-guard")
        let crossStatus = surface.probeSegmentedSelectionStatus(partialLength:2)
        let crossResult = surface.probePerformSegmentedShadowReplacement(partial:true,partialLength:2,replacement:"x",flavor:"replace")
        writeCustomLine("replacement-crossline-partial status=\(crossStatus) result=\(crossResult)",path:path)
        assertProbe(crossStatus == -6 && crossResult == "replacement-rejected=-6","replacement-crossline-partial-failclosed")
        assertProbe(surface.probeReset(source:"> - **a\n>   b**"),"replacement-reset-mixed")
        let mixedResult = surface.probePerformSegmentedShadowReplacement(partial:false,replacement:"x",flavor:"replace")
        writeCustomLine("replacement-mixed result=\(mixedResult)",path:path)
        assertProbe(mixedResult == "replacement=no-construct","replacement-mixed-failclosed")

        writeCustomLine("SCENARIO gesture-mode-provenance-matrix",path:path)
        func runProvenanceRow(label:String,prepare:()->Void,expected:String,flavor:String = "replace") {
            assertProbe(surface.probeReset(source:"> **a\n> b**"),"provenance-reset-\(label)")
            prepare()
            let evidence = surface.probeProvenanceEvidence()
            let intentEvidence = surface.probeIntentStatusEvidence()
            _ = surface.probePerformSegmentedShadowReplacement(partial:false,replacement:"x",flavor:flavor)
            let eventMatched = surface.probeEventsContain("custom-segmented-replacement flavor=\(flavor) selectionProvenance=\(expected)")
            writeCustomLine("provenance \(label) evidence=\(evidence) expected=\(expected) eventMatched=\(eventMatched) flavor=\(flavor) intent={\(intentEvidence)}",path:path)
            assertProbe(evidence == "selection=\(expected)" && eventMatched,"provenance-label-\(label)")
            assertProbe(intentEvidence.contains("default=-108") && intentEvidence.contains("structuralLiteral=-108") && intentEvidence.contains("structuralExplicit=1"),"provenance-intent-branch-\(label)")
        }
        runProvenanceRow(label:"programmatic",prepare:{ surface.probeSetSelection(anchor:4,active:5,backward:false) },expected:"programmatic-probe")
        runProvenanceRow(label:"accessibility",prepare:{ surface.probeSetAccessibilitySelection(start:4,length:1) },expected:"accessibility-selection")
        runProvenanceRow(label:"keyboard",prepare:{
            surface.probeSetSelection(anchor:4,active:4,backward:false)
            surface.probeKeyDown(keyCode:124,shift:true)
        },expected:"keyboard-shift-selection")
        runProvenanceRow(label:"mouse",prepare:{
            surface.probeViewportMouseDown(x:36,y:8)
            surface.probeViewportMouseDrag(x:44,y:8)
        },expected:"mouse-drag-selection")
        runProvenanceRow(label:"paste-flavor",prepare:{ surface.probeSetSelection(anchor:4,active:5,backward:false) },expected:"programmatic-probe",flavor:"paste")

        writeCustomLine("SCENARIO structural-intent-design-matrix",path:path)
        let structuralRoutes = [
            "keyboard-one-shot trust=high-explicit-user-action discoverability=low-medium misinvokeRisk=low-medium accessibility=not-sufficient-alone pasteIMEConflict=none lifecycle=one-shot decision=minimum-required",
            "accessibility-action trust=high-explicit-user-action discoverability=medium misinvokeRisk=low accessibility=required pasteIMEConflict=none lifecycle=one-shot decision=minimum-required",
            "context-menu trust=high-explicit-user-action discoverability=high misinvokeRisk=low accessibility=indirect pasteIMEConflict=none lifecycle=one-shot decision=post activation-followup",
            "command-palette trust=high-explicit-user-action discoverability=high misinvokeRisk=low accessibility=indirect pasteIMEConflict=none lifecycle=one-shot decision=post activation-followup",
            "programmatic-api trust=test-only discoverability=none misinvokeRisk=not-user-facing accessibility=not-applicable pasteIMEConflict=none lifecycle=one-shot decision=harness-only",
            "persistent-mode trust=medium discoverability=medium misinvokeRisk=high-latent-state accessibility=mode-complex pasteIMEConflict=high lifecycle=modeful decision=rejected-for-minimum-slice"
        ]
        for route in structuralRoutes { writeCustomLine("structural-route \(route)",path:path) }

        assertProbe(surface.probeReset(source:"**bold**"),"structural-reset-arm")
        surface.probeSetSelection(anchor:0,active:4,backward:false)
        let armKeyboard = surface.probeArmStructuralIntent(entry:"keyboard-one-shot")
        let armedStatus = surface.probeStructuralIntentStatus()
        writeCustomLine("structural-lifecycle armKeyboard=\(armKeyboard) status=\(armedStatus)",path:path)
        assertProbe(armKeyboard == "armed entry=keyboard-one-shot" && armedStatus.contains("intent=armed"),"structural-arm-keyboard")
        surface.probeSetCaret(0)
        let selectionInvalid = surface.probeStructuralIntentStatus()
        writeCustomLine("structural-lifecycle selectionChanged=\(selectionInvalid)",path:path)
        assertProbe(selectionInvalid.contains("invalidated-selection"),"structural-invalidate-selection")
        surface.probeSetSelection(anchor:0,active:4,backward:false)
        _ = surface.probeArmStructuralIntent(entry:"accessibility-action")
        surface.insertText("x",replacementRange:surface.selectedRange())
        let editInvalid = surface.probeStructuralIntentStatus()
        writeCustomLine("structural-lifecycle editChanged=\(editInvalid) canonical=\(surface.probeState().canonical)",path:path)
        assertProbe(editInvalid.contains("invalidated-edit"),"structural-invalidate-edit")
        assertProbe(surface.probeReset(source:"**bold**"),"structural-reset-consume")
        surface.probeSetSelection(anchor:0,active:4,backward:false)
        _ = surface.probeArmStructuralIntent(entry:"context-menu")
        let consumed = surface.probeConsumeStructuralIntent()
        let consumedStatus = surface.probeStructuralIntentStatus()
        let secondConsume = surface.probeConsumeStructuralIntent()
        writeCustomLine("structural-lifecycle consume=\(consumed) status=\(consumedStatus) second=\(secondConsume)",path:path)
        assertProbe(consumed == "consumed-one-shot" && consumedStatus.contains("intent=consumed") && secondConsume.contains("consume-rejected"),"structural-consume-one-shot")
        surface.probeSetCaret(0)
        let collapsedArm = surface.probeArmStructuralIntent(entry:"command-palette")
        let unknownArm = surface.probeArmStructuralIntent(entry:"unknown")
        writeCustomLine("structural-lifecycle collapsedArm=\(collapsedArm) unknownArm=\(unknownArm)",path:path)
        assertProbe(collapsedArm == "arm-rejected=collapsed-selection" && unknownArm == "arm-rejected=unknown-entry","structural-failclosed-arms")

        writeCustomLine("SCENARIO structural-entry-acquisition-matrix",path:path)
        assertProbe(surface.probeReset(source:"> **a\n> b**"),"entry-reset-keyboard")
        surface.probeSetCaret(4)
        surface.probeSetSelection(anchor:4,active:9,backward:false)
        surface.probeKeyDown(keyCode:1,command:true,option:true,characters:"s")
        let keyboardPresence = surface.probeStructuralEntryLeasePresence()
        let keyboardConsume = surface.probeConsumeEntryStructuralIntentLease()
        let keyboardRepeat = surface.probeConsumeEntryStructuralIntentLease()
        writeCustomLine("entry-keyboard presence=\(keyboardPresence) consume=\(keyboardConsume) repeat=\(keyboardRepeat) envelope={\(surface.probeShadowEnvelopeEvidence())} visualLen=\(surface.probeState().visual.utf8.count) visual=\(surface.probeState().visual.replacingOccurrences(of:"\n",with:"\\n"))",path:path)
        assertProbe(keyboardPresence == "lease=active" && keyboardConsume.hasPrefix("consume=") && !keyboardConsume.contains("-") && keyboardRepeat == "consume=-111","entry-keyboard-one-shot")

        assertProbe(surface.probeReset(source:"> **a\n> b**"),"entry-reset-accessibility")
        surface.probeSetCaret(4)
        surface.probeSetSelection(anchor:4,active:9,backward:false)
        let axArm = surface.probeAccessibilityStructuralIntentEntry()
        let axConsume = surface.probeConsumeEntryStructuralIntentLease()
        let axRepeat = surface.probeConsumeEntryStructuralIntentLease()
        writeCustomLine("entry-accessibility arm=\(axArm) consume=\(axConsume) repeat=\(axRepeat) automationEvidence=harness-entry-method-not-os-user-gesture",path:path)
        assertProbe(axArm.hasPrefix("acquired entry=accessibility-action") && axConsume.hasPrefix("consume=") && !axConsume.contains("-") && axRepeat == "consume=-111","entry-accessibility-one-shot")

        assertProbe(surface.probeReset(source:"> **a\n> b**"),"entry-reset-selection-invalid")
        surface.probeSetCaret(4)
        surface.probeSetSelection(anchor:4,active:9,backward:false)
        surface.probeKeyDown(keyCode:1,command:true,option:true,characters:"s")
        surface.probeSetCaret(0)
        let movedConsume = surface.probeConsumeEntryStructuralIntentLease()
        writeCustomLine("entry-selection-moved consume=\(movedConsume)",path:path)
        assertProbe(movedConsume == "consume-rejected=selection-moved-no-ffi-consume","entry-selection-invalidation")

        assertProbe(surface.probeReset(source:"> **a\n> b**"),"entry-reset-collapsed")
        surface.probeSetCaret(4)
        surface.probeKeyDown(keyCode:1,command:true,option:true,characters:"s")
        let collapsedPresence = surface.probeStructuralEntryLeasePresence()
        writeCustomLine("entry-collapsed presence=\(collapsedPresence)",path:path)
        assertProbe(collapsedPresence == "lease=none","entry-collapsed-failclosed")

        assertProbe(surface.probeReset(source:"> **a\n> b**"),"entry-reset-mouse")
        surface.probeViewportMouseDown(x:36,y:8)
        surface.probeViewportMouseDrag(x:44,y:8)
        writeCustomLine("entry-ordinary-mouse presence=\(surface.probeStructuralEntryLeasePresence()) canonical=\(surface.probeState().canonical)",path:path)
        assertProbe(surface.probeStructuralEntryLeasePresence() == "lease=none","entry-mouse-no-lease")

        assertProbe(surface.probeReset(source:"> **a\n> b**"),"entry-reset-keyboard-movement")
        surface.probeSetCaret(4)
        surface.probeKeyDown(keyCode:124,shift:true)
        writeCustomLine("entry-ordinary-keyboard-movement presence=\(surface.probeStructuralEntryLeasePresence()) canonical=\(surface.probeState().canonical)",path:path)
        assertProbe(surface.probeStructuralEntryLeasePresence() == "lease=none","entry-keyboard-movement-no-lease")

        assertProbe(surface.probeReset(source:"> **a\n> b**"),"entry-reset-paste")
        surface.probeSetCaret(4)
        surface.probeSetSelection(anchor:4,active:9,backward:false)
        surface.probePaste("x")
        writeCustomLine("entry-ordinary-paste presence=\(surface.probeStructuralEntryLeasePresence()) canonical=\(surface.probeState().canonical)",path:path)
        assertProbe(surface.probeStructuralEntryLeasePresence() == "lease=none","entry-paste-no-lease")

        assertProbe(surface.probeReset(source:"hello"),"entry-reset-ime")
        surface.probeSetCaret(5)
        surface.setMarkedText("a",selectedRange:NSRange(location:1,length:0),replacementRange:NSRange(location:NSNotFound,length:0))
        surface.insertText("啊",replacementRange:NSRange(location:NSNotFound,length:0))
        writeCustomLine("entry-ordinary-ime presence=\(surface.probeStructuralEntryLeasePresence()) canonical=\(surface.probeState().canonical)",path:path)
        assertProbe(surface.probeStructuralEntryLeasePresence() == "lease=none" && surface.probeState().canonical == "hello啊","entry-ime-no-lease")

        writeCustomLine("SCENARIO structural-intent-lease-ffi-matrix",path:path)
        let leaseRows = surface.probeStructuralIntentLeaseFFIMatrix()
        for row in leaseRows { writeCustomLine("intent-lease \(row)",path:path) }
        assertProbe(leaseRows.count == 8,"intent-lease-row-count")
        assertProbe(leaseRows[0].contains("collapsedNull=true") && leaseRows[0].contains("unknownEntryNull=true"),"intent-lease-arm-rejections")
        assertProbe(leaseRows[1].contains("valid=1") && leaseRows[1].contains("selectionMoved=-112") && leaseRows[1].contains("repeatStructural=-111") && leaseRows[1].contains("validateAfter=-111"),"intent-lease-consume-once")
        assertProbe(leaseRows[2].contains("structuralConsume=") && leaseRows[2].contains("repeat=-111"),"intent-lease-keyboard")
        assertProbe(leaseRows[3].contains("structuralConsume=") && leaseRows[3].contains("repeat=-111"),"intent-lease-accessibility")
        assertProbe(leaseRows[4].contains("invalidate=-112"),"intent-lease-edit-invalidation")
        assertProbe(leaseRows[5].contains("invalidate=-112"),"intent-lease-undo-invalidation")
        assertProbe(leaseRows[6].contains("invalidate=-112"),"intent-lease-redo-invalidation")
        assertProbe(leaseRows[7].contains("legacy=") && leaseRows[7].contains("detailed=") && leaseRows[7].contains("snapshotRelation=independent-no-double-ownership"),"intent-lease-legacy-compat")

        writeCustomLine("SCENARIO accessibility-real-action-gate",path:path)
        assertProbe(surface.probeReset(source:"> **a\n> b**"),"ax-action-reset")
        surface.probeSetCaret(4)
        surface.probeSetSelection(anchor:4,active:9,backward:false)
        let axRealEvidence = surface.probeStructuralAccessibilityActionEvidence()
        let axRealInvoke = surface.probePerformStructuralAccessibilityAction()
        let axRealConsume = surface.probeConsumeEntryStructuralIntentLease()
        writeCustomLine("ax-real-gate \(axRealEvidence) invoke={\(axRealInvoke)} consume=\(axRealConsume) hardGap=no-public-api-to-synthesize-assistive-user-invocation",path:path)
        assertProbe(axRealEvidence.contains("exposed=true") && axRealInvoke.contains("handlerInvoke=true") && axRealConsume == "consume=1","ax-action-object-handler")
        assertProbe(surface.probeAccessibilityEvidence().contains("role="),"ax-existing-behavior-intact")

        writeCustomLine("SCENARIO isolated-vertical-slice-prototype",path:path)
        if let verticalAdapter = try? VerticalSliceAdapter(source:"plain **bold**") {
            let verticalSurface = VerticalSliceSurfaceView(adapter:verticalAdapter)
            let initialDiagnostics = verticalSurface.structuredDiagnostics
            let insertError = verticalSurface.performLiteralInput("x")
            let afterInsert = verticalSurface.structuredDiagnostics
            let staleSnapshotResult: String
            if case .success(let initialSnapshot) = verticalAdapter.acquireSnapshot() {
                _ = verticalSurface.performLiteralInput("y")
                switch verticalAdapter.validateSnapshot(initialSnapshot) {
                case .failure(let error): staleSnapshotResult = error.rawValue
                case .success: staleSnapshotResult = "unexpected-valid"
                }
            } else { staleSnapshotResult = "missing-initial-snapshot" }
            let compositionError = verticalAdapter.cancelComposition().rawValue
            let closeError = verticalAdapter.close().map { $0.rawValue } ?? "success"
            writeCustomLine("vertical-slice initial \(initialDiagnostics)",path:path)
            writeCustomLine("vertical-slice afterInsert error=\(insertError?.rawValue ?? "none") \(afterInsert)",path:path)
            writeCustomLine("vertical-slice lifecycle staleSnapshot=\(staleSnapshotResult) composition=\(compositionError) close=\(closeError) \(verticalAdapter.diagnostics)",path:path)
            assertProbe(insertError == nil && afterInsert.contains("epoch=") && !afterInsert.contains("epoch=0"),"vertical-slice-input-path")
            assertProbe(staleSnapshotResult == "staleSnapshot","vertical-slice-stale-snapshot")
            assertProbe(compositionError == "compositionUnsupported" && closeError == "success","vertical-slice-fail-closed-close")
        } else {
            assertProbe(false,"vertical-slice-init")
        }

        writeCustomLine("SCENARIO isolated-real-window-skeleton",path:path)
        if let realAdapter = try? VerticalSliceAdapter(source:"real") {
            let controller = VerticalSliceWindowController(adapter:realAdapter)
            controller.surface.setCaretForProbe(4)
            let sendProof = controller.dispatchKeyViaSendEvent("z",keyCode:6)
            let postProof = controller.dispatchKeyViaPostEvent("q",keyCode:12)
            writeCustomLine("real-window-dispatch \(sendProof)",path:path)
            writeCustomLine("real-window-dispatch \(postProof)",path:path)
            assertProbe(sendProof.contains("surfaceReceived=true") && sendProof.contains("typedFailure=none"),"real-window-sendevent-dispatch")
            assertProbe(postProof.contains("runloopDrain=true") && postProof.contains("typedFailure="),"real-window-postevent-typed-evidence")
            controller.synthesizeKey("x",keyCode:7)
            controller.synthesizeKey("",keyCode:51)
            controller.synthesizeKey("\n",keyCode:36)
            controller.closeForProbe()
            let realLine = controller.finalDiagnostics
            writeCustomLine("real-window \(realLine)",path:path)
            assertProbe(realLine.contains("canonicalUTF8=4") && realLine.contains("channel=direct-keydown-invocation") && realLine.contains("input-disabled>surface-invalidated>adapter-closed") && realLine.contains("selection=unsupported") && realLine.contains("undoSeam=omitted") && realLine.contains("productionCallSites=0"),"real-window-channel")
        } else { assertProbe(false,"real-window-init") }

        writeCustomLine("SCENARIO undo-runtime-parity-harness",path:path)
        let runtimeParityRows = surface.probeUndoRuntimeParityHarness()
        for row in runtimeParityRows { writeCustomLine("runtime-parity \(row)",path:path) }
        assertProbe(runtimeParityRows.count == 8,"runtime-parity-row-count")
        assertProbe(runtimeParityRows[0].contains("pass=true"),"runtime-parity-exact")
        assertProbe(runtimeParityRows[1].contains("pass=true"),"runtime-parity-clamped")
        assertProbe(runtimeParityRows[2].contains("pass=true"),"runtime-parity-fallback")
        assertProbe(runtimeParityRows[3].contains("pass=true"),"runtime-parity-typing-coalescing")
        assertProbe(runtimeParityRows[4].contains("pass=true"),"runtime-parity-grouping")
        assertProbe(runtimeParityRows[5].contains("pass=true"),"runtime-parity-hidden")
        assertProbe(runtimeParityRows[6].contains("pass=true"),"runtime-parity-ownership")
        assertProbe(runtimeParityRows[7].contains("pass=true"),"runtime-parity-pass")

        writeCustomLine("SCENARIO undo-schema-v2-parity-matrix",path:path)
        let undoSchemaRows = probeUndoTransactionSchemaV2Matrix()
        for row in undoSchemaRows { writeCustomLine("undo-schema-v2 \(row)",path:path) }
        assertProbe(undoSchemaRows.count == 7,"undo-schema-v2-row-count")
        assertProbe(undoSchemaRows[0].contains("pass=true"),"undo-schema-valid")
        assertProbe(undoSchemaRows[1].contains("pass=true"),"undo-schema-structural")
        assertProbe(undoSchemaRows[2].contains("hardFail=true"),"undo-schema-inverse-divergence")
        assertProbe(undoSchemaRows[3].contains("hardFail=true"),"undo-schema-authority")
        assertProbe(undoSchemaRows[4].contains("hardFail=true"),"undo-schema-restoration")
        assertProbe(undoSchemaRows[5].contains("pass=true"),"undo-schema-teardown")
        assertProbe(undoSchemaRows[6].contains("pass=true"),"undo-schema-pass")

        writeCustomLine("SCENARIO undo-metadata-integration-matrix",path:path)
        let undoMetadataRows = probeUndoMetadataIntegrationMatrix()
        for row in undoMetadataRows { writeCustomLine("undo-metadata \(row)",path:path) }
        assertProbe(undoMetadataRows.count == 3,"undo-metadata-row-count")
        assertProbe(undoMetadataRows[0].contains("pass=true"),"undo-metadata-coalescing")
        assertProbe(undoMetadataRows[1].contains("pass=true"),"undo-metadata-undo-redo")
        assertProbe(undoMetadataRows[2].contains("pass=true"),"undo-metadata-pass")

        writeCustomLine("SCENARIO async-registration-lifecycle-matrix",path:path)
        let registrationRows = probeAsyncRegistrationLifecycleMatrix()
        for row in registrationRows { writeCustomLine("registration-lifecycle \(row)",path:path) }
        assertProbe(registrationRows.count == 5,"registration-lifecycle-row-count")
        assertProbe(registrationRows[0].contains("pass=true"),"registration-unregister")
        assertProbe(registrationRows[1].contains("pass=true"),"registration-inflight")
        assertProbe(registrationRows[2].contains("pass=true"),"registration-close-all")
        assertProbe(registrationRows[3].contains("pass=true"),"registration-owner")
        assertProbe(registrationRows[4].contains("pass=true"),"registration-matrix-pass")

        writeCustomLine("SCENARIO registered-surface-operation-wiring",path:path)
        for row in probeRegisteredSurfaceOperationWiring() { writeCustomLine("registered-operation \(row)",path:path); assertProbe(row.contains("pass=true"),"registered-operation-wiring") }

        writeCustomLine("SCENARIO async-callback-registration-skeleton",path:path)
        for row in probeAsyncCallbackRegistrationSkeleton() { writeCustomLine("async-callback \(row)",path:path); assertProbe(row.contains("pass=true"),"async-callback-registration") }

        writeCustomLine("SCENARIO callback-undo-teardown-ownership-matrix",path:path)
        let callbackOwnershipRows = probeCallbackUndoTeardownOwnershipMatrix()
        for row in callbackOwnershipRows { writeCustomLine("callback-ownership \(row)",path:path) }
        assertProbe(callbackOwnershipRows.count == 5,"callback-ownership-row-count")
        assertProbe(callbackOwnershipRows[0].contains("pass=true"),"callback-ordering")
        assertProbe(callbackOwnershipRows[1].contains("hardFail=true"),"callback-reentrancy")
        assertProbe(callbackOwnershipRows[2].contains("noStructuralDoubleOwnership=true"),"undo-grouping-design")
        assertProbe(callbackOwnershipRows[3].contains("release=exactly-once") && callbackOwnershipRows[3].contains("failure=hard-fail"),"teardown-ownership-design")
        assertProbe(callbackOwnershipRows[4].contains("pass=true"),"callback-ownership-pass")

        writeCustomLine("SCENARIO typed-surface-boundary-matrix",path:path)
        let typedSurfaceRows = probeTypedSurfaceBoundaryMatrix()
        for row in typedSurfaceRows { writeCustomLine("typed-surface \(row)",path:path) }
        assertProbe(typedSurfaceRows.count == 9,"typed-surface-row-count")
        assertProbe(typedSurfaceRows[0].contains("failClosed=true"),"typed-surface-edit")
        assertProbe(typedSurfaceRows[1].contains("propagated=true"),"typed-surface-undo-redo")
        assertProbe(typedSurfaceRows[2].contains("cancelNeverAutoCommit=true"),"typed-surface-ime")
        assertProbe(typedSurfaceRows[3].contains("pass=true"),"typed-surface-double")
        assertProbe(typedSurfaceRows[4].contains("hardFail=true"),"typed-surface-unknown")
        assertProbe(typedSurfaceRows[5].contains("hardFail=true"),"typed-surface-epoch")
        assertProbe(typedSurfaceRows[6].contains("failClosed=true") && typedSurfaceRows[6].contains("facadeOnly=true"),"typed-surface-teardown")
        assertProbe(typedSurfaceRows[7].contains("complete=true") && typedSurfaceRows[7].contains("invalidState") && typedSurfaceRows[7].contains("closed"),"typed-surface-catalog")
        assertProbe(typedSurfaceRows[8].contains("pass=true") && typedSurfaceRows[8].contains("productionCallSites=0"),"typed-surface-pass")

        writeCustomLine("SCENARIO concrete-adapter-boundary-matrix",path:path)
        let concreteBoundaryRows = probeConcreteAdapterBoundaryMatrix()
        for row in concreteBoundaryRows { writeCustomLine("concrete-boundary \(row)",path:path) }
        assertProbe(concreteBoundaryRows.count == 8,"concrete-boundary-row-count")
        assertProbe(concreteBoundaryRows[0].contains("oneShot=true"),"concrete-boundary-success")
        assertProbe(concreteBoundaryRows[1].contains("failClosed=true"),"concrete-boundary-edit")
        assertProbe(concreteBoundaryRows[2].contains("propagated=true"),"concrete-boundary-undo-redo")
        assertProbe(concreteBoundaryRows[3].contains("hardFail=true"),"concrete-boundary-epoch")
        assertProbe(concreteBoundaryRows[4].contains("hardFail=true"),"concrete-boundary-unknown")
        assertProbe(concreteBoundaryRows[5].contains("doubleReleasePrevented=true"),"concrete-boundary-release")
        assertProbe(concreteBoundaryRows[6].contains("failClosed=true") && concreteBoundaryRows[6].contains("facadeOnly=true"),"concrete-boundary-teardown")
        assertProbe(concreteBoundaryRows[7].contains("pass=true") && concreteBoundaryRows[7].contains("productionCallSites=0"),"concrete-boundary-pass")

        writeCustomLine("SCENARIO adapter-boundary-contract-matrix",path:path)
        let boundaryRows = probeAdapterBoundaryContractMatrix()
        for row in boundaryRows { writeCustomLine("adapter-boundary \(row)",path:path) }
        assertProbe(boundaryRows.count == 4,"adapter-boundary-row-count")
        assertProbe(boundaryRows[0].contains("initialValid=true") && boundaryRows[0].contains("staleAfterAdvance=true") && boundaryRows[0].contains("staleInputConsume=staleEpoch"),"adapter-boundary-epoch")
        assertProbe(boundaryRows[1].contains("oneShot=true"),"adapter-boundary-input-one-shot")
        assertProbe(boundaryRows[2].contains("teardownAcquireBlocked=true") && boundaryRows[2].contains("teardownFailClosed=true"),"adapter-boundary-lifecycle")
        assertProbe(boundaryRows[3].contains("unknownHardFail=true") && boundaryRows[3].contains("pass=true") && boundaryRows[3].contains("productionCallSites=0"),"adapter-boundary-negative")

        writeCustomLine("SCENARIO projection-epoch-lease-matrix",path:path)
        let epochRows = surface.probeProjectionEpochLeaseMatrix()
        for row in epochRows { writeCustomLine("projection-epoch \(row)",path:path) }
        assertProbe(epochRows.count == 6,"projection-epoch-row-count")
        assertProbe(epochRows[0].contains("beforeSnapshot=") && epochRows[0].contains("beforeIntent=1") && epochRows[0].contains("staleSnapshot=-110") && epochRows[0].contains("staleIntent=-112"),"projection-epoch-advance-stale")
        assertProbe(epochRows[1].contains("snapshot=") && epochRows[1].contains("intent=1"),"projection-epoch-reacquire")
        assertProbe(epochRows[2].contains("staleSnapshot=-110") && epochRows[2].contains("staleIntent=-112") && epochRows[2].contains("epochUnchanged=true"),"projection-epoch-edit-stale")
        assertProbe(epochRows[3].contains("staleSnapshot=-110") && epochRows[3].contains("staleIntent=-112"),"projection-epoch-undo-stale")
        assertProbe(epochRows[4].contains("staleSnapshot=-110") && epochRows[4].contains("staleIntent=-112"),"projection-epoch-redo-stale")
        assertProbe(epochRows[5].contains("legacyParallelArrays=unchanged") && epochRows[5].contains("productionProjection=unchanged"),"projection-epoch-compat")

        writeCustomLine("SCENARIO input-integration-audit-matrix",path:path)
        let integrationRows = surface.probeInputIntegrationAudit()
        for row in integrationRows { writeCustomLine("input-integration \(row)",path:path) }
        assertProbe(integrationRows.count == 7,"input-integration-row-count")
        assertProbe(integrationRows[0].contains("path=ordinary-visual-edit") && integrationRows[0].contains("shadowTransaction=no") && integrationRows[0].contains("canonicalFlavor=yes") && integrationRows[0].contains("literal=1") && integrationRows[0].contains("conservative=ordinary-literal") && integrationRows[0].contains("canonical=**bold**"),"input-integration-paste-gap")
        assertProbe(integrationRows[1].contains("path=ordinary-visual-edit") && integrationRows[1].contains("inputProvenance=nstextinputclient-untrusted") && integrationRows[1].contains("literal=1") && integrationRows[1].contains("canonical=xello"),"input-integration-insert-gap")
        assertProbe(integrationRows[2].contains("inputProvenance=keyboard-command-v") && integrationRows[2].contains("canonical=Zello"),"input-integration-keyboard-paste-provenance")
        assertProbe(integrationRows[3].contains("path=direct-core-single-replacement") && integrationRows[3].contains("prePostSnapshots=yes") && integrationRows[3].contains("conservative=fail-closed") && integrationRows[3].contains("canonical=hello啊"),"input-integration-ime-commit-gap")
        assertProbe(integrationRows[4].contains("documentMutation=no"),"input-integration-ime-cancel")
        assertProbe(integrationRows[5].contains("shadowTransaction=yes") && integrationRows[5].contains("structuralIntent=not-threaded-real-input"),"input-integration-shadow-gap")
        assertProbe(integrationRows[6].contains("fail closed when provenance/intent/snapshot unavailable"),"input-integration-decision")

        writeCustomLine("SCENARIO rendering-mismatch-diagnosis-matrix",path:path)
        let diagnosisRows: [(String,String,Int?)] = [
            ("quote-lf-idle","> **a\n> b**",nil),
            ("quote-lf-expanded","> **a\n> b**",4),
            ("quote-crlf-expanded","> **a\r\n> b**",4),
            ("quote-unicode-expanded","> **中\n> 文**",4),
            ("nested-quote-expanded","> > **a\n> > b**",6),
            ("list-lf-expanded","- **a\n  b**",4),
            ("nested-list-expanded","- - **a\n  - b**",6),
            ("nested-list-idle","- - **a\n  - b**",nil)
        ]
        var diagnosisFailure = false
        for (label,source,caret) in diagnosisRows {
            assertProbe(surface.probeReset(source:source),"diagnosis-reset-\(label)")
            if let caret { surface.probeSetCaret(caret) }
            let evidence = surface.probeRenderingMismatchEvidence(caretUTF8:caret)
            writeCustomLine("diagnosis \(label) \(evidence)",path:path)
            if !evidence.contains("rendererLayer=faithful-consumer") || !evidence.contains("accessibilityLayer=inherits-surface") || !evidence.contains("root=") { diagnosisFailure = true }
        }
        assertProbe(!diagnosisFailure,"diagnosis-layer-matrix")

        writeCustomLine("SCENARIO projection-switch-preflight-dry-run",path:path)
        let preflightRows: [(String,String,Int?)] = [
            ("root-strong-idle","**bold**",nil),
            ("quote-lf-idle","> **a\n> b**",nil),
            ("quote-lf-expanded","> **a\n> b**",4),
            ("quote-crlf-expanded","> **a\r\n> b**",4),
            ("quote-unicode-expanded","> **中\n> 文**",4),
            ("nested-quote-expanded","> > **a\n> > b**",6),
            ("list-lf-expanded","- **a\n  b**",4),
            ("nested-list-excluded","- - **a\n  - b**",6)
        ]
        var preflightFailure = false
        for (label,source,caret) in preflightRows {
            assertProbe(surface.probeReset(source:source),"preflight-reset-\(label)")
            if let caret { surface.probeSetCaret(caret) }
            let evidence = surface.probeProjectionSwitchPreflightEvidence(caretUTF8:caret)
            writeCustomLine("preflight \(label) \(evidence)",path:path)
            if !evidence.contains("snapshotModelEpochRequired=yes") || !evidence.contains("atomicCommit=visualText+attribution+canonicalVisualMapping+selection+geometry+accessibility") || !evidence.contains("partialSwitchDanger=") { preflightFailure = true }
        }
        assertProbe(!preflightFailure,"preflight-atomic-inventory")

        writeCustomLine("SCENARIO atomic-projection-switch-simulation",path:path)
        let atomicRows: [(String,String,Int?,Bool)] = [
            ("quote-lf-idle","> **a\n> b**",nil,true),
            ("quote-lf-expanded","> **a\n> b**",4,true),
            ("quote-crlf-expanded","> **a\r\n> b**",4,true),
            ("quote-unicode-expanded","> **中\n> 文**",4,true),
            ("nested-quote-expanded","> > **a\n> > b**",6,true),
            ("list-lf-expanded","- **a\n  b**",4,true),
            ("nested-list-exclusion","- - **a\n  - b**",6,false)
        ]
        for (label,source,caret,supported) in atomicRows {
            let rows = surface.probeAtomicProjectionSwitchMatrix(source:source,caretUTF8:caret)
            assertProbe(rows.count == 3,"atomic-row-count-\(label)")
            for row in rows { writeCustomLine("atomic \(label) \(row)",path:path) }
            let success = rows[0]
            let cancel = rows[1]
            let failure = rows[2]
            assertProbe(success.contains("mode=success"),"atomic-success-mode-\(label)")
            assertProbe(success.contains("committed=\(supported)") ,"atomic-success-commit-\(label)")
            if supported {
                assertProbe(success.contains("observedStates=2") && success.contains("oldAfterSnapshot=-110") && success.contains("oldAfterIntent=-112") && success.contains("newSnapshot=") && success.contains("newIntent=1"),"atomic-success-coherent-\(label)")
            } else {
                assertProbe(success.contains("observedStates=1") && success.contains("unsupported-before-epoch"),"atomic-unsupported-failclosed-\(label)")
            }
            assertProbe(cancel.contains("mode=cancel") && cancel.contains("committed=false") && cancel.contains("observedStates=1") && cancel.contains("cancel-before-epoch") && cancel.contains("cancelOrFailureNoPartial=true"),"atomic-cancel-\(label)")
            assertProbe(failure.contains("mode=failure") && failure.contains("committed=false") && failure.contains("observedStates=1") && failure.contains("cancelOrFailureNoPartial=true"),"atomic-failure-\(label)")
        }

        writeCustomLine("SCENARIO input-projection-boundary-matrix",path:path)
        let boundaryKinds = [
            "ime-pending-cancel",
            "ime-commit-before",
            "ime-cross-prohibited",
            "paste-before",
            "typing-before",
            "undo-after-boundary",
            "selection-remap-failure"
        ]
        for kind in boundaryKinds {
            _ = surface.probeReset(source:"> **a\n> b**")
            let row = surface.probeInputBoundarySimulation(kind:kind,caretUTF8:4)
            writeCustomLine("input-boundary \(row)",path:path)
            if kind == "ime-cross-prohibited" || kind == "selection-remap-failure" {
                assertProbe(row.contains("boundaryCommitted=false") && row.contains("failClosed=true"),"input-boundary-failclosed-\(kind)")
            } else {
                assertProbe(row.contains("boundaryCommitted=true"),"input-boundary-commit-\(kind)")
            }
        }

        writeCustomLine("SCENARIO projection-controller-contract-matrix",path:path)
        let controllerRows = surface.probeProjectionControllerContractMatrix()
        for row in controllerRows { writeCustomLine("projection-controller \(row)",path:path) }
        assertProbe(controllerRows.count == 3,"projection-controller-row-count")
        assertProbe(controllerRows[0].contains("model=1") && controllerRows[0].contains("epoch=0") && controllerRows[0].contains("unsupportedValidate=-113") && controllerRows[0].contains("sameValidate=-114") && controllerRows[0].contains("explicitValidate=1") && controllerRows[0].contains("explicitCommit=-115") && controllerRows[0].contains("unchangedAfterReject=true") && controllerRows[0].contains("productionUnchanged=true"),"projection-controller-state")
        assertProbe(controllerRows[1].contains("leaseAfterRejectedCommit=") && controllerRows[1].contains("editMutated=true") && controllerRows[1].contains("epochUnchangedByEdit=true") && controllerRows[1].contains("leaseAfterEdit=-110"),"projection-controller-edit-lease")
        assertProbe(controllerRows[2].contains("activation=no") && controllerRows[2].contains("transaction=not-real-switch"),"projection-controller-boundary")

        writeCustomLine("SCENARIO shadow-mapping-remap-matrix",path:path)
        let mappingRows: [(String,String,Int?)] = [
            ("quote-lf-idle","> **a\n> b**",nil),
            ("quote-lf-expanded","> **a\n> b**",4),
            ("quote-crlf-expanded","> **a\r\n> b**",4),
            ("quote-unicode-expanded","> **中\n> 文**",4),
            ("quote-combining-expanded","> **é\n> x**",4),
            ("nested-list-exclusion","- - **a\n  - b**",6)
        ]
        for (label,source,caret) in mappingRows {
            let row = surface.probeMappingRemapMatrixRow(source:source,caretUTF8:caret,label:label)
            writeCustomLine("shadow-mapping \(row)",path:path)
            if caret == nil {
                assertProbe(row.contains("hiddenBoundary3=-116"),"mapping-hidden-failclosed-\(label)")
            } else {
                assertProbe(row.contains("canonical4=1:"),"mapping-expanded-visible-\(label)")
            }
        }
        let epochEvidence = surface.probeMappingEpochEvidence()
        writeCustomLine("shadow-mapping \(epochEvidence)",path:path)
        assertProbe(epochEvidence.contains("leaseAfter=-110") && epochEvidence.contains("discard-mappings-on-epoch-change"),"mapping-epoch-stale")

        writeCustomLine("SCENARIO atomic-transaction-bundle-matrix",path:path)
        let bundleRows: [(String,String,Int?,Bool)] = [
            ("quote-lf-idle","> **a\n> b**",nil,true),
            ("quote-lf-expanded","> **a\n> b**",4,true),
            ("quote-crlf-expanded","> **a\r\n> b**",4,true),
            ("quote-unicode-expanded","> **中\n> 文**",4,true),
            ("nested-quote-expanded","> > **a\n> > b**",6,true),
            ("list-lf-expanded","- **a\n  b**",4,true),
            ("nested-list-exclusion","- - **a\n  - b**",6,false)
        ]
        for (label,source,caret,supported) in bundleRows {
            let row = surface.probeAtomicTransactionBundle(source:source,caretUTF8:caret,injection:"none")
            writeCustomLine("transaction-bundle \(label) \(row)",path:path)
            assertProbe(row.contains("valid=\(supported)") && row.contains("execution=not-executed") && row.contains("partialCommit=false") && row.contains("productionUnchanged=true"),"transaction-bundle-row-\(label)")
        }
        let failureInjections = ["missing-attribution","bad-mapping","selection-remap-failure","accessibility-mismatch"]
        for injection in failureInjections {
            let row = surface.probeAtomicTransactionBundle(source:"> **a\n> b**",caretUTF8:4,injection:injection)
            writeCustomLine("transaction-bundle failure-\(injection) \(row)",path:path)
            assertProbe(row.contains("valid=false") && row.contains(injection) && row.contains("partialCommit=false") && row.contains("execution=not-executed"),"transaction-bundle-failure-\(injection)")
        }

        writeCustomLine("SCENARIO utf16-grapheme-adapter-matrix",path:path)
        let conversionRows: [(String,String,Int?,Int)] = [
            ("quote-ascii-expanded","> **ab\n> cd**",4,4),
            ("quote-cjk-expanded","> **中\n> 文**",4,4),
            ("quote-combining-expanded","> **é\n> x**",4,4),
            ("quote-astral-expanded","> **😄\n> x**",4,4),
            ("quote-crlf-expanded","> **a\r\n> b**",4,4),
            ("quote-hidden-idle","> **a\n> b**",nil,4)
        ]
        for (label,source,caret,canonical) in conversionRows {
            let row = surface.probeUTF16GraphemeMatrix(source:source,caretUTF8:caret,canonical:canonical,label:label)
            writeCustomLine("utf16-grapheme \(row)",path:path)
            assertProbe(row.contains("canonicalToVisual=1:"),"utf16-chain-forward-\(label)")
        }
        for row in surface.probeUTF16GraphemeDirectMatrix() {
            writeCustomLine("utf16-grapheme \(row)",path:path)
        }
        let accessibilityIndexEvidence = surface.probeAccessibilityIndexEvidence()
        writeCustomLine("utf16-grapheme \(accessibilityIndexEvidence)",path:path)
        assertProbe(accessibilityIndexEvidence.contains("selectedRangeUsesAppKitUTF16=yes") && accessibilityIndexEvidence.contains("realATEvidence=missing"),"utf16-accessibility-indexing")

        writeCustomLine("SCENARIO input-boundary-controller-matrix",path:path)
        let boundaryControllerKinds = [
            "pending-cancel",
            "pending-prohibited",
            "ime-commit-finalized",
            "paste-finalized",
            "typing-open",
            "undo-redo-finalized",
            "selection-remap-failure"
        ]
        for kind in boundaryControllerKinds {
            let row = surface.probeInputBoundaryController(kind:kind,caretUTF8:4)
            writeCustomLine("input-controller \(row)",path:path)
            assertProbe(row.contains("controllerCommit=-115"),"input-controller-commit-failclosed-\(kind)")
        }

        writeCustomLine("SCENARIO explicit-replacement-plumbing-matrix",path:path)
        let replacementRows = surface.probeExplicitReplacementPlumbingMatrix()
        for row in replacementRows { writeCustomLine("replacement-plumbing \(row)",path:path) }
        assertProbe(replacementRows.count == 7,"replacement-plumbing-row-count")
        assertProbe(replacementRows[0].contains("literal-fallback") && replacementRows[0].contains("leasePresent=false"),"replacement-paste-literal")
        assertProbe(replacementRows[1].contains("validation=fail-closed") && replacementRows[1].contains("leasePresent=false"),"replacement-insert-failclosed")
        assertProbe(replacementRows[2].contains("validation=fail-closed-boundary"),"replacement-ime-boundary")
        assertProbe(replacementRows[3].contains("transactionCountDelta=0"),"replacement-ime-cancel-none")
        assertProbe(replacementRows[4].contains("structural-ready-unimplemented"),"replacement-valid-lease-branch")
        assertProbe(replacementRows[5].contains("fail-closed-invalid-lease") && replacementRows[5].contains("leaseStatus=-112"),"replacement-stale-lease")
        assertProbe(replacementRows[6].contains("pasteFlavorDoesNotImplyStructural=yes") && replacementRows[6].contains("productionExecution=ordinary-only"),"replacement-contract")

        writeCustomLine("SCENARIO rendering-implementation-preflight-matrix",path:path)
        let renderingPreflightRows: [(String,String,Int?)] = [
            ("quote-lf-idle","> **a\n> b**",nil),
            ("quote-lf-expanded","> **a\n> b**",4),
            ("quote-crlf-expanded","> **a\r\n> b**",4),
            ("quote-unicode-expanded","> **中\n> 文**",4),
            ("nested-quote-expanded","> > **a\n> > b**",6),
            ("list-lf-expanded","- **a\n  b**",4),
            ("nested-list-exclusion","- - **a\n  - b**",6)
        ]
        for (label,source,caret) in renderingPreflightRows {
            let row = surface.probeRenderingImplementationPreflight(source:source,caretUTF8:caret,label:label)
            writeCustomLine("rendering-preflight \(row)",path:path)
            assertProbe(row.contains("execution=not-implemented") && row.contains("orderingRisk="),"rendering-preflight-\(label)")
        }

        writeCustomLine("SCENARIO observability-hooks-matrix",path:path)
        let observabilityRows: [(String,String,Int?)] = [
            ("plain","plain",nil),
            ("quote-lf-idle","> **a\n> b**",nil),
            ("quote-lf-expanded","> **a\n> b**",4),
            ("quote-crlf-expanded","> **a\r\n> b**",4),
            ("quote-unicode-expanded","> **中\n> 文**",4),
            ("nested-quote-expanded","> > **a\n> > b**",6),
            ("list-lf-expanded","- **a\n  b**",4)
        ]
        for (label,source,caret) in observabilityRows {
            let row = surface.probeObservabilityHooksMatrixRow(source:source,caretUTF8:caret,label:label)
            writeCustomLine("observability \(row)",path:path)
            assertProbe(row.contains("missing=none") && row.contains("initialRenderExplicit=true") && row.contains("behavior=instrumentation-only"),"observability-row-\(label)")
        }

        writeCustomLine("SCENARIO epoch-token-matrix",path:path)
        let epochTokenRows = surface.probeEpochTokenMatrix()
        for row in epochTokenRows { writeCustomLine("epoch-token \(row)",path:path) }
        assertProbe(epochTokenRows.count == 4,"epoch-token-row-count")
        assertProbe(epochTokenRows[0].contains("tokenCount=1"),"epoch-token-render-sequence")
        assertProbe(epochTokenRows[1].contains("revisionChanged=true"),"epoch-token-edit")
        assertProbe(epochTokenRows[2].contains("commit=-115") && epochTokenRows[2].contains("tokenUnchanged=true"),"epoch-token-reject")

        writeCustomLine("SCENARIO observer-suppression-matrix",path:path)
        for mode in ["success","reject","cancel","failure"] {
            let row = surface.probeObserverSuppressionSimulation(mode:mode)
            writeCustomLine("observer-suppression \(row)",path:path)
            assertProbe(row.contains("coherent=true") && row.contains("partialVisible=false"),"observer-suppression-\(mode)")
        }

        writeCustomLine("SCENARIO transition-coordinator-version-gate-matrix",path:path)
        let coordinatorRows = surface.probeTransitionCoordinatorMatrix()
        for row in coordinatorRows { writeCustomLine("transition-coordinator \(row)",path:path) }
        assertProbe(coordinatorRows.count == 5,"transition-coordinator-row-count")
        assertProbe(coordinatorRows[0].contains("prepared-not-executed") && coordinatorRows[0].contains("enabled=false"),"transition-coordinator-success")
        assertProbe(coordinatorRows[1].contains("rejected-incomplete-bundle") && coordinatorRows[2].contains("rejected-input-boundary") && coordinatorRows[3].contains("rejected-failure-injected"),"transition-coordinator-rejections")
        assertProbe(coordinatorRows[4].contains("productionCallSites=0") && coordinatorRows[4].contains("storageUnchanged=true") && coordinatorRows[4].contains("canonicalUnchanged=true"),"transition-coordinator-disabled-gate")
        let observerGate = surface.probeObserverVersionGateFeasibility()
        writeCustomLine("transition-coordinator \(observerGate)",path:path)
        assertProbe(observerGate.contains("callbackInvoked=true") && observerGate.contains("suppression=false") && observerGate.contains("hardGap="),"observer-version-gate-feasibility")

        writeCustomLine("SCENARIO layout-accessibility-gating-matrix",path:path)
        let layoutGateRows = surface.probeLayoutAccessibilityVersionGateMatrix()
        for row in layoutGateRows { writeCustomLine("layout-accessibility-gate \(row)",path:path) }
        assertProbe(layoutGateRows.count == 6,"layout-accessibility-row-count")
        assertProbe(layoutGateRows[0].contains("classification=callback-deferrable"),"layout-callback-classification")
        assertProbe(layoutGateRows[1].contains("read-impossible-without-stale-response") && layoutGateRows[2].contains("read-impossible-without-stale-response") && layoutGateRows[3].contains("read-impossible-without-stale-response"),"sync-read-hard-gaps")
        assertProbe(layoutGateRows[5].contains("suppressionNotProven=true") && layoutGateRows[5].contains("synchronousReads=require-precommit-versioned-snapshot"),"atomic-impact-gating")

        writeCustomLine("SCENARIO precommit-snapshot-matrix",path:path)
        for mode in ["success","reject","failure"] {
            let row = surface.probePreCommitSnapshotMatrix(mode:mode)
            writeCustomLine("precommit-snapshot \(row)",path:path)
            assertProbe(row.contains("duringCoherentBefore=true") && row.contains("releaseCoherent=true") && row.contains("partialRead=false"),"precommit-snapshot-\(mode)")
        }

        writeCustomLine("SCENARIO isolated-real-commit-matrix",path:path)
        for mode in ["success","reject","failure"] {
            let row = surface.probeIsolatedRealCommitExecution(mode:mode)
            writeCustomLine("isolated-real-commit \(row)",path:path)
            assertProbe(row.contains("isolatedInstance=true") && row.contains("productionCallSites=0") && row.contains("unchangedOnFailure=true") && row.contains("releaseCoherent=true") && row.contains("partialProviderRead=false"),"isolated-real-commit-\(mode)")
        }

        writeCustomLine("SCENARIO post-commit-validation-matrix",path:path)
        for rowName in ["lf","crlf","unicode"] {
            for mode in ["success","reject","failure"] {
                let row = surface.probePostCommitValidationMatrix(row:rowName,mode:mode)
                writeCustomLine("post-commit-validation \(row)",path:path)
                assertProbe(row.contains("storageOK=true") && row.contains("accessibilityOK=true") && row.contains("layoutOK=true") && row.contains("tokenOK=true") && row.contains("productionCallSites=0"),"post-commit-\(rowName)-\(mode)")
            }
        }

        writeCustomLine("SCENARIO notification-feasibility-matrix",path:path)
        for mode in ["success","reject","failure"] {
            let row = surface.probeAccessibilityCaretNotificationMatrix(mode:mode)
            writeCustomLine("notification-feasibility \(row)",path:path)
            assertProbe(row.contains("orderingOK=true") && row.contains("tokenOK=true") && row.contains("misleadingRejectedPost=false") && row.contains("productionCallSites=0"),"notification-feasibility-\(mode)")
        }

        writeCustomLine("SCENARIO production-path-inventory-matrix",path:path)
        let inventoryRows = surface.probeProductionPathInventoryMatrix()
        for row in inventoryRows { writeCustomLine("production-path-inventory \(row)",path:path) }
        assertProbe(inventoryRows.count == 18,"production-path-inventory-count")
        assertProbe(inventoryRows.contains { $0.contains("classification=unknown") },"production-path-inventory-unknowns")
        assertProbe(inventoryRows.contains { $0.contains("classification=documented-unsafe-currently") },"production-path-inventory-unsafe")
        assertProbe(inventoryRows.allSatisfy { $0.contains("requiredMitigation=") },"production-path-inventory-mitigations")

        writeCustomLine("SCENARIO focus-layout-lifecycle-matrix",path:path)
        let lifecycleRows = surface.probeFocusLayoutLifecycleMatrix()
        for row in lifecycleRows { writeCustomLine("focus-layout-lifecycle \(row)",path:path) }
        assertProbe(lifecycleRows.count == 3,"focus-layout-lifecycle-count")
        assertProbe(lifecycleRows[0].contains("path=focusFirstResponder") && lifecycleRows[1].contains("path=layoutSynchronousReads") && lifecycleRows[2].contains("path=documentLifecycle"),"focus-layout-lifecycle-paths")
        assertProbe(lifecycleRows.allSatisfy { $0.contains("mitigation=") && $0.contains("evidenceGap=") },"focus-layout-lifecycle-gaps")

        writeCustomLine("SCENARIO production-shaped-baseline-matrix",path:path)
        let baselineRow = surface.probeProductionShapedHarnessBaseline()
        writeCustomLine("production-shaped-baseline \(baselineRow)",path:path)
        assertProbe(baselineRow.contains("baselineOK=true") && baselineRow.contains("noTransitionExecuted=true") && baselineRow.contains("productionUnchanged=true") && baselineRow.contains("productionCallSites=0"),"production-shaped-baseline")

        writeCustomLine("SCENARIO controlled-input-baseline-matrix",path:path)
        let inputRows = surface.probeHarnessControlledInputBaseline()
        for row in inputRows { writeCustomLine("controlled-input-baseline \(row)",path:path) }
        assertProbe(inputRows.count == 6,"controlled-input-count")
        assertProbe(inputRows[0].contains("breakVerified=true"),"controlled-typing-boundary")
        assertProbe(inputRows[1].contains("canonicalPaste=true") && inputRows[1].contains("metadataObservable=true"),"controlled-paste")
        assertProbe(inputRows[2].contains("blockVerified=true") && inputRows[2].contains("cancelVerified=true"),"controlled-ime-cancel")
        assertProbe(inputRows[3].contains("commitVerified=true"),"controlled-ime-commit")
        assertProbe(inputRows[4].contains("undoChanged=true") && inputRows[4].contains("redoRestored=true"),"controlled-undo-redo")
        assertProbe(inputRows[5].contains("noProjectionTransition=true") && inputRows[5].contains("productionCallSites=0"),"controlled-input-boundary")

        writeCustomLine("SCENARIO caller-mediation-skeleton-matrix",path:path)
        for mode in ["success","reject","failure"] {
            let row = surface.probeCallerMediationSkeleton(mode:mode)
            writeCustomLine("caller-mediation-skeleton \(row)",path:path)
            assertProbe(row.contains("beforeComplete=true") && row.contains("releaseComplete=true") && row.contains("partialRead=false") && row.contains("productionCallSites=0"),"caller-mediation-\(mode)")
        }

        writeCustomLine("SCENARIO inventory-completeness-gate",path:path)
        let gateRow = surface.probeInventoryCompletenessGate()
        writeCustomLine("inventory-completeness-gate \(gateRow)",path:path)
        assertProbe(gateRow.contains("productionDisabledReady=true") && gateRow.contains("totalPaths=18") && gateRow.contains("productionCallSites=0"),"inventory-gate-layered")

        writeCustomLine("SCENARIO ax-mediation-narrowing",path:path)
        let axRow = surface.probeAXMediationNarrowing()
        writeCustomLine("ax-mediation-narrowing \(axRow)",path:path)
        assertProbe(axRow.contains("axMediationOK=true") && axRow.contains("partial=false") && axRow.contains("productionCallSites=0"),"ax-mediation-narrowing")

        writeCustomLine("SCENARIO focus-callback-narrowing",path:path)
        for mode in ["success","reject","failure"] {
            let row = surface.probeFocusCallbackNarrowing(mode:mode)
            writeCustomLine("focus-callback-narrowing \(row)",path:path)
            assertProbe(row.contains("focusSerialized=true") && row.contains("mediatedProcessingCoherent=true") && row.contains("partial=false"),"focus-callback-\(mode)")
        }

        writeCustomLine("SCENARIO document-lifecycle-narrowing",path:path)
        for mode in ["success","reject","failure"] {
            let row = surface.probeDocumentLifecycleNarrowing(mode:mode)
            writeCustomLine("document-lifecycle-narrowing \(row)",path:path)
            assertProbe(row.contains("revisionCoherent=true") && row.contains("partial=false") && row.contains("productionCallSites=0"),"document-lifecycle-\(mode)")
        }

        writeCustomLine("SCENARIO display-invalidation-narrowing",path:path)
        for rowName in ["lf","unicode"] { for mode in ["success","reject","failure"] {
            let row = surface.probeDisplayInvalidationNarrowing(row:rowName,mode:mode)
            writeCustomLine("display-invalidation-narrowing \(row)",path:path)
            assertProbe(row.contains("partial=false") && row.contains("productionCallSites=0"),"display-invalidation-\(rowName)-\(mode)")
        } }

        writeCustomLine("SCENARIO notification-narrowing",path:path)
        for mode in ["success","reject","failure"] {
            let row = surface.probeNotificationNarrowing(mode:mode)
            writeCustomLine("notification-narrowing \(row)",path:path)
            assertProbe(row.contains("tokenConsistent=true") && row.contains("misleadingRejectedPost=false") && row.contains("productionCallSites=0"),"notification-narrowing-\(mode)")
        }

        writeCustomLine("SCENARIO controlled-projection-transition",path:path)
        for rowName in ["lf","crlf","unicode"] { for mode in ["success","reject","fail-storage","fail-attribution","fail-mapping","fail-notification"] {
            let row = surface.probeControlledProjectionTransition(row:rowName,mode:mode)
            writeCustomLine("controlled-projection-transition \(row)",path:path)
            assertProbe(row.contains("epochOK=true") && row.contains("successMachineVerified=true") && row.contains("partial=false") && row.contains("atomicReject=true") && (!mode.hasPrefix("fail-") && mode != "reject" || row.contains("selectionInvariant=true")) && row.contains("productionCallSites=0"),"controlled-transition-\(rowName)-\(mode)")
        } }

        writeCustomLine("SCENARIO provenance-comparator-artifacts",path:path)
        for row in probeProvenanceComparatorArtifacts() { writeCustomLine("provenance-comparator \(row)",path:path); assertProbe(row.contains("pass=true"),"provenance-comparator") }

        writeCustomLine("SCENARIO single-value-orchestration-locked",path:path)
        for row in probeSingleValueOrchestrationLocked() { writeCustomLine("orchestration-locked \(row)",path:path); assertProbe(row.contains("pass=true"),"orchestration-locked") }

        writeCustomLine("SCENARIO locked-positive-helper-mode",path:path)
        for row in probeLockedPositiveHelperMode() { writeCustomLine("locked-positive \(row)",path:path); assertProbe(row.contains("pass=true"),"locked-positive") }

        writeCustomLine("SCENARIO approval-aware-single-value-harness",path:path)
        for row in probeApprovalAwareSingleValueHarness() { writeCustomLine("approval-harness \(row)",path:path); assertProbe(row.contains("pass=true"),"approval-harness") }

        writeCustomLine("SCENARIO runtime-async-observation",path:path)
        for row in probeRuntimeAsyncObservationHarness() { writeCustomLine("async-observation \(row)",path:path); assertProbe(row.contains("pass=true"),"async-observation") }

        writeCustomLine("SCENARIO runtime-cache-observation",path:path)
        for row in probeRuntimeCacheObservationHarness() { writeCustomLine("cache-observation \(row)",path:path); assertProbe(row.contains("pass=true"),"cache-observation") }

        writeCustomLine("SCENARIO runtime-negative-inquiry-controls",path:path)
        for row in probeRuntimeNegativeInquiryControls() { writeCustomLine("negative-inquiry \(row)",path:path); assertProbe(row.contains("pass=true"),"negative-inquiry") }

        writeCustomLine("SCENARIO async-ordering-comparator",path:path)
        for row in probeAsyncOrderingComparator() { writeCustomLine("async-comparator \(row)",path:path); assertProbe(row.contains("pass=true"),"async-comparator") }

        writeCustomLine("SCENARIO cache-invalidation-comparator",path:path)
        for row in probeCacheInvalidationComparator() { writeCustomLine("cache-comparator \(row)",path:path); assertProbe(row.contains("pass=true"),"cache-comparator") }

        writeCustomLine("SCENARIO comparator-evaluator",path:path)
        for row in probeSingleValueComparatorEvaluator() { writeCustomLine("comparator-evaluator \(row)",path:path); assertProbe(row.contains("pass=true"),"comparator-evaluator") }

        writeCustomLine("SCENARIO lookup-only-helper",path:path)
        for row in probeLookupOnlyHelperSlice() {
            writeCustomLine("lookup-only-helper \(row)",path:path)
            assertProbe(row.contains("pass=true"),"lookup-only-helper")
        }

        writeCustomLine("SCENARIO fixture-metadata-carrier",path:path)
        for row in probeFixtureMetadataCarrierEncoding() {
            writeCustomLine("metadata-carrier \(row)",path:path)
            assertProbe(row.contains("pass=true"),"metadata-carrier")
        }

        writeCustomLine("SCENARIO capability-transport",path:path)
        for row in probeCapabilityTransportFixture() {
            writeCustomLine("capability-transport \(row)",path:path)
            assertProbe(row.contains("pass=true"),"capability-transport")
        }

        writeCustomLine("SCENARIO capability-registry",path:path)
        for row in probeCapabilityRegistry() {
            writeCustomLine("capability-registry \(row)",path:path)
            assertProbe(row.contains("pass=true"),"capability-registry")
        }

        writeCustomLine("SCENARIO independent-helper-permission-workflow",path:path)
        for row in probeIndependentHelperPermissionWorkflow() {
            writeCustomLine("helper-permission \(row)",path:path)
            assertProbe(row.contains("pass=true"),"helper-permission")
        }

        writeCustomLine("SCENARIO permission-trigger-dry-run",path:path)
        for row in probePermissionTriggerDryRun() {
            writeCustomLine("permission-trigger-dry-run \(row)",path:path)
            assertProbe(row.contains("pass=true"),"permission-trigger-dry-run")
        }

        writeCustomLine("SCENARIO disposable-host-assembly-identity",path:path)
        for row in probeDisposableHostAssemblyIdentity() {
            writeCustomLine("host-assembly \(row)",path:path)
            assertProbe(row.contains("pass=true"),"host-assembly")
        }

        writeCustomLine("SCENARIO runtime-inquiry-instrumentation-controls",path:path)
        for row in probeRuntimeInquiryInstrumentationControls() {
            writeCustomLine("runtime-instrumentation \(row)",path:path)
            assertProbe(row.contains("pass=true"),"runtime-instrumentation")
        }

        writeCustomLine("SCENARIO runtime-host-adapter-graph",path:path)
        for row in probeRuntimeFacingHostAdapterGraph() {
            writeCustomLine("runtime-host-adapter \(row)",path:path)
            assertProbe(row.contains("pass=true"),"runtime-host-adapter")
        }

        writeCustomLine("SCENARIO inquiry-logging-schema",path:path)
        for row in probeInquiryLoggingSchema() {
            writeCustomLine("inquiry-logging \(row)",path:path)
            assertProbe(row.contains("pass=true"),"inquiry-logging")
        }

        writeCustomLine("SCENARIO layout-callback-ownership-seam",path:path)
        for row in probeLayoutCallbackOwnershipSeam() {
            writeCustomLine("layout-callback-ownership \(row)",path:path)
            assertProbe(row.contains("pass=true"),"layout-callback-ownership")
        }

        writeCustomLine("SCENARIO notification-publisher-boundary",path:path)
        for row in probeNotificationPublisherBoundary() {
            writeCustomLine("notification-publisher-boundary \(row)",path:path)
            assertProbe(row.contains("pass=true"),"notification-publisher-boundary")
        }

        writeCustomLine("SCENARIO disposable-accessibility-shim-caller",path:path)
        for row in probeDisposableAccessibilityShimCaller() {
            writeCustomLine("accessibility-shim-caller \(row)",path:path)
            assertProbe(row.contains("pass=true"),"accessibility-shim-caller")
        }

        writeCustomLine("SCENARIO shim-caller-prerequisites",path:path)
        for row in probeShimCallerPrerequisites() {
            writeCustomLine("shim-caller-prerequisite \(row)",path:path)
            assertProbe(row.contains("pass=true"),"shim-caller-prerequisite")
        }

        writeCustomLine("SCENARIO fixture-read-shim-delegation",path:path)
        for row in probeFixtureReadShimDelegation() {
            writeCustomLine("fixture-read-shim \(row)",path:path)
            assertProbe(row.contains("pass=true"),"fixture-read-shim-delegation")
        }

        writeCustomLine("SCENARIO versioned-read-facade-di",path:path)
        let readFacadeDI = probeVersionedReadFacadeDI()
        writeCustomLine("versioned-read-facade-di \(readFacadeDI)",path:path)
        assertProbe(readFacadeDI.contains("pass=true") && readFacadeDI.contains("productionCallSites=0"),"versioned-read-facade-di")

        writeCustomLine("SCENARIO disposable-textkit-fixture-slice",path:path)
        for mode in ["success","abort"] {
            let row = probeDisposableTextKitFixtureSlice(mode:mode)
            writeCustomLine("disposable-textkit-slice \(row)",path:path)
            assertProbe(row.contains("pass=true") && row.contains("productionCallSites=0"),"disposable-textkit-slice-\(mode)")
        }

        writeCustomLine("SCENARIO cross-object-fixture-interactions",path:path)
        for row in probeCrossObjectFixtureInteractions() {
            writeCustomLine("cross-object-interaction \(row)",path:path)
            assertProbe(row.contains("pass=true"),"cross-object-fixture-interaction")
        }

        writeCustomLine("SCENARIO fixture-adapter-object-model",path:path)
        for row in probeFixtureAdapterObjectModel() {
            writeCustomLine("fixture-adapter-object-model \(row)",path:path)
            assertProbe(row.contains("pass=true"),"fixture-adapter-object-model")
        }

        writeCustomLine("SCENARIO native-transition-facade-skeleton",path:path)
        for row in probeNativeTransitionFacadeSkeleton() {
            writeCustomLine("native-transition-facade \(row)",path:path)
            assertProbe(row.contains("pass=true"),"native-transition-facade-skeleton")
        }

        writeCustomLine("SCENARIO controlled-transition-facade",path:path)
        for rowName in ["lf","crlf","unicode"] { for mode in ["storage","attribution","selection","success"] {
            let row = surface.probeControlledTransitionFacade(row:rowName,mode:mode)
            writeCustomLine("controlled-transition-facade \(row)",path:path)
            assertProbe(row.contains("facadeOwned=true") && row.contains("residualBypass=0") && row.contains("exhaustiveClosure=false") && row.contains("productionCallSites=0"),"controlled-transition-facade-\(rowName)-\(mode)")
        } }

        writeCustomLine("SCENARIO observer-path-completeness",path:path)
        let observerCompleteness = surface.probeObserverPathCompleteness()
        writeCustomLine(observerCompleteness,path:path)
        assertProbe(observerCompleteness.contains("verdict=hard-architectural-blocker") && observerCompleteness.contains("productionCallSites=0"),"observer-path-completeness-hard-blocker-detected")

        writeCustomLine("SCENARIO versioned-mediation-gate",path:path)
        for rowName in ["lf","crlf","unicode"] {
            let row = surface.probeVersionedMediationGate(row:rowName)
            writeCustomLine("versioned-mediation-gate \(row)",path:path)
            assertProbe(row.contains("gateClosed=true") && row.contains("mixedVisible=false") && row.contains("callbackMixedProcessed=false") && row.contains("partialPostVisible=false") && row.contains("productionCallSites=0"),"versioned-mediation-gate-\(rowName)")
        }

        writeCustomLine("SCENARIO observer-notification-atomicity",path:path)
        let observerNotificationAtomicity = surface.probeTransitionObserverNotificationAtomicity()
        writeCustomLine(observerNotificationAtomicity,path:path)
        assertProbe(observerNotificationAtomicity.contains("hardBlocker=true") && observerNotificationAtomicity.contains("productionCallSites=0"),"observer-notification-atomicity-hard-blocker-detected")

        writeCustomLine("SCENARIO unicode-grapheme-boundary-conversion",path:path)
        for rowName in ["astral","combining","crlf","mixed"] {
            let row = surface.probeUnicodeBoundaryConversion(row:rowName)
            writeCustomLine("unicode-boundary \(row)",path:path)
            assertProbe(row.contains("interiorFailClosed=true") && row.contains("exactBoundaryCompare=true") && row.contains("productionCallSites=0"),"unicode-boundary-\(rowName)")
        }

        writeCustomLine("SCENARIO shadow-rendering-parity-audit",path:path)
        for (label,source,expectIdleEqual) in [
            ("plain-unicode","plain 中文 😄 e\u{0301}\r\nnext",true),
            ("quote-strong","> **a\n> b**",false),
            ("unicode-quote","> **中文\n> 粗体**",false),
            ("crlf-quote","> **a\r\n> b**",false),
        ] {
            assertProbe(surface.probeReset(source:source),"parity-reset-\(label)")
            let idle = surface.probeShadowRenderingParity(caretUTF8Offset:nil)
            let geometry = surface.probeGeometryBoundaryEvidence()
            writeCustomLine("parity-idle \(label) \(idle)",path:path)
            writeCustomLine("parity-geometry \(label) \(geometry)",path:path)
            assertProbe(idle.contains("surfaceEqualsStorage=true") && idle.contains("storageEqualsAccessibility=true"),"parity-storage-accessibility-\(label)")
            assertProbe(idle.contains("shadowEqualsSurface=\(expectIdleEqual)"),"parity-idle-shadow-\(label)")
            assertProbe(geometry.contains("finite=true"),"parity-geometry-finite-\(label)")
        }
        assertProbe(surface.probeReset(source:"> **a\n> b**"),"parity-reset-expanded")
        surface.probeRenderAtCanonicalCaret(4)
        let expanded = surface.probeShadowRenderingParity(caretUTF8Offset:4)
        writeCustomLine("parity-expanded quote-strong \(expanded)",path:path)
        assertProbe(expanded.contains("surfaceEqualsStorage=true") && expanded.contains("storageEqualsAccessibility=true"),"parity-expanded-storage-accessibility")
        assertProbe(expanded.contains("shadowEqualsSurface=true"),"parity-expanded-textual-equality-false-positive")
        surface.probeSetSelection(anchor:4,active:5,backward:false)
        writeCustomLine("parity-expanded-selection \(surface.probeSelectionGeometryEvidence(start:4,length:1)) \(surface.probeAccessibilityEvidence())",path:path)
        assertProbe(surface.probeSelectionGeometryEvidence(start:4,length:1).contains("rects=["),"parity-expanded-selection-geometry")
        assertProbe(surface.probeAccessibilityEvidence().contains("selectedRange=4-5"),"parity-expanded-accessibility-range")
        writeCustomLine("parity-classification idle-mismatch=real-blocker expanded-text-equality=harness-artifact/false-positive storage-accessibility=consistent line-ending-hit=boundary-artifact combining-zero-width=expected",path:path)

        writeCustomLine("SCENARIO shadow-snapshot-lease-stale-matrix",path:path)
        func runSnapshotMutationRow(label:String,prepare:(()->Void)? = nil,mutate:@escaping ()->Void) {
            assertProbe(surface.probeReset(source:"> **a\n> b**"),"snapshot-reset-\(label)")
            prepare?()
            guard let snapshot = surface.probeAcquireShadowSnapshot() else {
                assertProbe(false,"snapshot-acquire-\(label)")
                return
            }
            let selectionRange = surface.probeShadowSnapshotSelectionRange()
            let before = surface.probeShadowSnapshotCounts(snapshot)
            writeCustomLine("snapshot-before \(label) spans=\(before.spans) constructs=\(before.constructs) segmented=\(before.segmented) selection=\(before.selection)",path:path)
            assertProbe(before.spans > 0 && before.constructs > 0 && before.segmented > 0 && before.selection > 0,"snapshot-before-consistent-\(label)")
            mutate()
            let after = surface.probeShadowSnapshotCounts(snapshot,visualRange:selectionRange)
            writeCustomLine("snapshot-after \(label) spans=\(after.spans) constructs=\(after.constructs) segmented=\(after.segmented) selection=\(after.selection)",path:path)
            assertProbe(after.spans == -110 && after.constructs == -110 && after.segmented == -110 && after.selection == -110,"snapshot-stale-\(label)")
            surface.probeReleaseShadowSnapshot(snapshot)
        }
        runSnapshotMutationRow(label:"delete",mutate:{ _ = surface.probePerformSegmentedShadowDeletion(partial:false) })
        runSnapshotMutationRow(label:"replace",mutate:{ _ = surface.probePerformSegmentedShadowReplacement(partial:false,replacement:"x",flavor:"replace") })
        runSnapshotMutationRow(label:"paste",mutate:{ _ = surface.probePerformSegmentedShadowReplacement(partial:false,replacement:"P",flavor:"paste") })
        runSnapshotMutationRow(label:"undo",prepare:{ _ = surface.probePerformSegmentedShadowReplacement(partial:true,replacement:"x",flavor:"replace") },mutate:{ surface.undo() })
        runSnapshotMutationRow(label:"redo",prepare:{
            _ = surface.probePerformSegmentedShadowReplacement(partial:true,replacement:"x",flavor:"replace")
            surface.undo()
        },mutate:{ surface.redo() })

        writeCustomLine("SCENARIO shadow-error-taxonomy-v2",path:path)
        assertProbe(surface.probeReset(source:"> **a\n> b**"),"taxonomy-reset-quote")
        let invalidStatus = surface.probeSegmentedSelectionStatusV2(visualStart:0,visualEnd:Int.max)
        let crosslineDetailed = surface.probeSegmentedSelectionStatusV2(partialLength:2)
        writeCustomLine("taxonomy selection invalid=\(invalidStatus) crossline=\(crosslineDetailed)",path:path)
        assertProbe(invalidStatus == -102,"taxonomy-invalid-visual-range")
        assertProbe(crosslineDetailed == -106,"taxonomy-nonexact-structural-intersection")
        assertProbe(surface.probeReset(source:"> **a** tail"),"taxonomy-reset-trailing")
        let trailingLegacy = surface.probeSegmentedStructuralDeleteStatus(partial:false)
        let trailingDetailed = surface.probeSegmentedStructuralDeleteStatusV2(partial:false)
        writeCustomLine("taxonomy trailing legacy=\(trailingLegacy) detailed=\(trailingDetailed)",path:path)
        assertProbe(trailingLegacy == -6 && trailingDetailed == -107,"taxonomy-nonspanning-planner")
        assertProbe(surface.probeReset(source:"plain"),"taxonomy-reset-plain")
        let plainDetailed = surface.probeSegmentedStructuralDeleteStatusV2(visualStart:0,visualEnd:1)
        writeCustomLine("taxonomy plain detailed=\(plainDetailed)",path:path)
        assertProbe(plainDetailed == -108,"taxonomy-no-construct-unsupported")

        writeCustomLine("SCENARIO selection-restoration-fallback-matrix",path:path)
        func runRestorationRow(
            label:String,
            source:String,
            operation:String,
            partial:Bool = false,
            replacement:String = "",
            residual:String,
            preAnchor:Int,
            preActive:Int,
            backward:Bool,
            expanded:Bool = false,
            expectedRedoCaret:Int
        ) {
            assertProbe(surface.probeReset(source:source),"restore-reset-\(label)")
            var anchor = preAnchor
            var active = preActive
            var expandedCaret:Int? = nil
            if expanded {
                guard let idleEnvelope = surface.probeShadowContentRange(caretUTF8Offset:nil) else {
                    assertProbe(false,"restore-expanded-envelope-idle-\(label)")
                    return
                }
                let caret = idleEnvelope.canonicalStart + 1
                expandedCaret = caret
                surface.probeRenderAtCanonicalCaret(caret)
                guard let expandedEnvelope = surface.probeShadowContentRange(caretUTF8Offset:caret) else {
                    assertProbe(false,"restore-expanded-envelope-expanded-\(label)")
                    return
                }
                anchor = expandedEnvelope.visualStart + 1
                active = expandedEnvelope.visualEnd
            }
            surface.probeSetSelection(anchor:anchor,active:active,backward:backward)
            let result:String
            if operation == "delete" {
                result = surface.probePerformSegmentedShadowDeletion(partial:partial,caretUTF8Offset:expandedCaret)
            } else {
                result = surface.probePerformSegmentedShadowReplacement(partial:partial,replacement:replacement,flavor:operation,caretUTF8Offset:expandedCaret)
            }
            let post = surface.probeState()
            writeCustomLine("restore-forward \(label) op=\(operation) expanded=\(expanded) result=\(result) canonical=\(post.canonical.debugDescription) post=\(post.anchor),\(post.active),\(post.direction)",path:path)
            assertProbe(post.canonical == residual,"restore-forward-byteexact-\(label)")
            assertProbe(post.anchor == expectedRedoCaret && post.active == expectedRedoCaret && post.direction == "none","restore-forward-collapsed-legal-caret-\(label)")
            surface.undo()
            let undo = surface.probeState()
            writeCustomLine("restore-undo \(label) canonical=\(undo.canonical.debugDescription) selection=\(undo.anchor),\(undo.active),\(undo.direction)",path:path)
            assertProbe(undo.canonical == source,"restore-undo-byteexact-\(label)")
            assertProbe(undo.anchor == anchor && undo.active == active && undo.direction == (backward ? "backward" : "forward"),"restore-undo-exact-selection-\(label)")
            surface.redo()
            let redo = surface.probeState()
            writeCustomLine("restore-redo \(label) canonical=\(redo.canonical.debugDescription) selection=\(redo.anchor),\(redo.active),\(redo.direction)",path:path)
            assertProbe(redo.canonical == residual,"restore-redo-byteexact-\(label)")
            assertProbe(redo.anchor == expectedRedoCaret && redo.active == expectedRedoCaret && redo.direction == "none","restore-redo-collapsed-legal-caret-\(label)")
        }

        runRestorationRow(label:"delete-quote-forward",source:"> **a\n> b**",operation:"delete",residual:"> ",preAnchor:4,preActive:5,backward:false,expectedRedoCaret:2)
        runRestorationRow(label:"delete-quote-backward",source:"> **a\n> b**",operation:"delete",residual:"> ",preAnchor:5,preActive:4,backward:true,expectedRedoCaret:2)
        runRestorationRow(label:"replace-quote-forward",source:"> **a\n> b**",operation:"replace",replacement:"x",residual:"> x",preAnchor:4,preActive:5,backward:false,expectedRedoCaret:3)
        runRestorationRow(label:"paste-quote-backward",source:"> **a\n> b**",operation:"paste",replacement:"P",residual:"> P",preAnchor:5,preActive:4,backward:true,expectedRedoCaret:3)
        runRestorationRow(label:"delete-nested-forward",source:"> > **a\n> > b**",operation:"delete",residual:"> > ",preAnchor:4,preActive:5,backward:false,expectedRedoCaret:4)
        runRestorationRow(label:"delete-list-forward",source:"- **a\n  b**",operation:"delete",residual:"- ",preAnchor:2,preActive:3,backward:false,expectedRedoCaret:2)
        runRestorationRow(label:"delete-lazy-forward",source:"> **a\nb**",operation:"delete",residual:"> ",preAnchor:2,preActive:3,backward:false,expectedRedoCaret:2)
        runRestorationRow(label:"delete-crlf-forward",source:"> **a\r\n> b**",operation:"delete",residual:"> ",preAnchor:2,preActive:3,backward:false,expectedRedoCaret:2)
        runRestorationRow(label:"delete-unicode-forward",source:"> **中文\n> 粗体**",operation:"delete",residual:"> ",preAnchor:2,preActive:3,backward:false,expectedRedoCaret:2)
        runRestorationRow(label:"delete-partial-forward",source:"> **a\n> b**",operation:"delete",partial:true,residual:"> **\n> b**",preAnchor:4,preActive:5,backward:false,expectedRedoCaret:4)
        runRestorationRow(label:"replace-partial-backward",source:"> **a\n> b**",operation:"replace",partial:true,replacement:"x",residual:"> **x\n> b**",preAnchor:5,preActive:4,backward:true,expectedRedoCaret:5)
        runRestorationRow(label:"delete-quote-expanded",source:"> **a\n> b**",operation:"delete",residual:"> ",preAnchor:0,preActive:0,backward:false,expanded:true,expectedRedoCaret:2)
        runRestorationRow(label:"replace-quote-expanded",source:"> **a\n> b**",operation:"replace",replacement:"x",residual:"> x",preAnchor:0,preActive:0,backward:false,expanded:true,expectedRedoCaret:3)
        runRestorationRow(label:"paste-quote-expanded",source:"> **a\n> b**",operation:"paste",replacement:"P",residual:"> P",preAnchor:0,preActive:0,backward:false,expanded:true,expectedRedoCaret:3)

        for event in surface.drainProbeEvents() { writeCustomLine("segmented-event=\(event)",path:path) }

        surface.probeClearPasteboard()
        if assertionFailures > 0 {
            writeCustomLine("ui-probe=FAILED assertions=\(assertionFailures)",path:path)
            exit(1)
        }
        writeCustomLine("ui-probe=DONE",path:path)
        NSApp.terminate(nil)
    }
    private func writeCustomSnapshot(){
        guard let path=customRealIMEProbePath,let surface=customSurface else{return}
        let st=surface.probeState();let fp="\(st.visual)|\(st.canonical)|\(st.anchor)|\(st.active)|\(st.direction)|\(st.transactions)|\(st.marked)"
        if fp != lastCustomFingerprint {lastCustomFingerprint=fp;writeCustomState("state",surface:surface,path:path)}
        else {for e in surface.drainProbeEvents(){writeCustomLine("event=\(e)",path:path)}}
    }

    private func appendProbeLine(_ line: String, path: String) {
        let data = (line + "\n").data(using: .utf8)!
        if let handle = FileHandle(forWritingAtPath: path) {
            handle.seekToEndOfFile()
            handle.write(data)
            try? handle.close()
        } else {
            try? data.write(to: URL(fileURLWithPath: path))
        }
    }

    private func writeProbeLine(_ line: String) {
        guard let path = uiProbePath else { return }
        appendProbeLine(line, path: path)
    }

    private func writeRealIMESnapshot() {
        guard let realIMEProbePath, let controller else { return }
        let selected = controller.probeSelectedRange()
        let marked = controller.probeMarkedRange()
        let fingerprint = [
            controller.probeVisualText(),
            controller.probeCanonicalText(),
            "\(selected.location):\(selected.length)",
            "\(marked.location):\(marked.length)",
            controller.probeSelectionDirection(),
            controller.probeSelectionDirectionSource(),
            "\(controller.probeTransactionCount())",
        ].joined(separator: "|")
        if fingerprint != lastRealIMEFingerprint {
            lastRealIMEFingerprint = fingerprint
            appendProbeLine("state visual=\(controller.probeVisualText().debugDescription) canonical=\(controller.probeCanonicalText().debugDescription) selected=\(selected.location),\(selected.length) marked=\(marked.location),\(marked.length) direction=\(controller.probeSelectionDirection())/\(controller.probeSelectionDirectionSource()) transactions=\(controller.probeTransactionCount())", path: realIMEProbePath)
        }
        for event in controller.drainProbeEvents() {
            appendProbeLine("event=\(event)", path: realIMEProbePath)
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
        textView.unmarkText()
        writeProbeLine("cancel-visual=\(controller.probeVisualText().debugDescription)")
        writeProbeLine("cancel-canonical=\(controller.probeCanonicalText().debugDescription)")
        textView.insertText("Z", replacementRange: textView.selectedRange())
        writeProbeLine("post-cancel-input-visual=\(controller.probeVisualText().debugDescription)")
        writeProbeLine("post-cancel-input-canonical=\(controller.probeCanonicalText().debugDescription)")
        writeProbeLine("post-cancel-transactions=\(controller.probeTransactionCount())")
        controller.undoCoreTransaction()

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
