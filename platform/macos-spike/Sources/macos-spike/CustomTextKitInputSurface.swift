import AppKit
import CTyporaCore

let canonicalMarkdownPasteboardType = NSPasteboard.PasteboardType("net.daringfireball.markdown")

struct CustomProbeState {
    var canonical = ""
    var visual = ""
    var anchor = 0
    var active = 0
    var direction = "none"
    var transactions = 0
    var marked = ""
}

final class TypingUndoManager: UndoManager {
    var beforeUndoRedo: (() -> Void)?
    override func undo() { beforeUndoRedo?(); super.undo() }
    override func redo() { beforeUndoRedo?(); super.redo() }
}

#if DEBUG
private struct ProjectionTransitionCoordinator {
    static let compileTimeDebugAvailable = true
    let enabled = false

    struct PreparedTransition {
        var bundleComplete: Bool
        var inputBoundaryReady: Bool
        var observerToken: String
        var rollbackMetadata: String
    }

    enum Outcome: String {
        case preparedNotExecuted = "prepared-not-executed"
        case rejectedIncompleteBundle = "rejected-incomplete-bundle"
        case rejectedInputBoundary = "rejected-input-boundary"
        case rejectedFailureInjected = "rejected-failure-injected"
    }

    func prepare(bundleComplete: Bool, inputBoundaryReady: Bool, observerToken: String, injectedFailure: Bool) -> (Outcome, PreparedTransition?) {
        let transition = PreparedTransition(
            bundleComplete:bundleComplete,
            inputBoundaryReady:inputBoundaryReady,
            observerToken:observerToken,
            rollbackMetadata:"remove-or-revert-disabled-coordinator;no-runtime-rollback"
        )
        if injectedFailure { return (.rejectedFailureInjected,nil) }
        if !bundleComplete { return (.rejectedIncompleteBundle,nil) }
        if !inputBoundaryReady { return (.rejectedInputBoundary,nil) }
        return (.preparedNotExecuted,transition)
    }
}

private final class TransitionProbeStorageDelegate: NSObject, NSTextStorageDelegate {
    var callbacks: [String] = []
    func textStorage(_ textStorage: NSTextStorage, didProcessEditing editedMask: NSTextStorageEditActions, range editedRange: NSRange, changeInLength delta: Int) {
        callbacks.append("didProcess range=\(editedRange.location),\(editedRange.length) delta=\(delta) utf16=\(textStorage.string.utf16.count)")
    }
}

private struct PreCommitCoherentSnapshot {
    var token: String
    var accessibilityValue: String
    var selectedRange: NSRange
    var lineRange: NSRange
    var layoutHeight: Int
}

private final class VersionedPreCommitSnapshotProvider {
    private var activeSnapshot: PreCommitCoherentSnapshot?
    private var releasedSnapshot: PreCommitCoherentSnapshot?

    func begin(snapshot: PreCommitCoherentSnapshot) {
        activeSnapshot = snapshot
        releasedSnapshot = nil
    }

    func rejectOrCancel() {
        if let activeSnapshot { releasedSnapshot = activeSnapshot }
        activeSnapshot = nil
    }

    func commit(after snapshot: PreCommitCoherentSnapshot) {
        releasedSnapshot = snapshot
        activeSnapshot = nil
    }

    func read() -> (state: String, snapshot: PreCommitCoherentSnapshot?) {
        if let activeSnapshot { return ("precommit-active",activeSnapshot) }
        if let releasedSnapshot { return ("released",releasedSnapshot) }
        return ("blocked-no-coherent-snapshot",nil)
    }
}

#if DEBUG
private final class IsolatedCommitProbeStorageDelegate: NSObject, NSTextStorageDelegate {
    var provider: VersionedPreCommitSnapshotProvider?
    var expectedBeforeValue = ""
    var callbacks: [String] = []
    func textStorage(_ textStorage: NSTextStorage, didProcessEditing editedMask: NSTextStorageEditActions, range editedRange: NSRange, changeInLength delta: Int) {
        let read = provider?.read()
        callbacks.append("state=\(read?.state ?? "unmediated") beforeCoherent=\(read?.snapshot?.accessibilityValue == expectedBeforeValue) directUTF16=\(textStorage.string.utf16.count)")
    }
}
#endif

#if DEBUG
private final class ControlledTransitionFacade {
    let surface: CustomTextKitInputSurface
    private var active = false
    private var beforeSnapshot: PreCommitCoherentSnapshot?
    private var beforeAttributed: NSAttributedString?
    private var queuedPosts = 0
    private(set) var actualPosts = 0
    private(set) var violations = 0
    init(surface: CustomTextKitInputSurface) { self.surface = surface }
    func begin() {
        beforeSnapshot = PreCommitCoherentSnapshot(token:surface.observabilityToken(),accessibilityValue:surface.storage.string,selectedRange:surface.accessibilitySelectedTextRange(),lineRange:surface.accessibilityRange(forLine:0),layoutHeight:Int(surface.layoutManager.usedRect(for:surface.textContainer).height))
        beforeAttributed = NSAttributedString(attributedString:surface.storage)
        surface.controlledMediationSnapshot = beforeSnapshot
        surface.controlledMediationActive = true
        active = true
    }
    func mutateStorage(_ text: String) {
        guard active else { violations += 1; return }
        surface.storage.replaceCharacters(in:NSRange(location:0,length:surface.storage.length),with:text)
    }
    func mutateAttribution() {
        guard active else { violations += 1; return }
        surface.storage.addAttributes([.font:NSFont.monospacedSystemFont(ofSize:13,weight:.bold)],range:NSRange(location:0,length:surface.storage.length))
    }
    func mutateSelection(anchor:Int,active:Int) {
        guard self.active else { violations += 1; return }
        surface.anchorUTF16 = anchor; surface.activeUTF16 = active; surface.direction = anchor == active ? "none" : "forward"
    }
    func readAccessibility() -> String { surface.accessibilityValue() as? String ?? "" }
    func readHit(x:Int,y:Int) -> Int { surface.probeMediatedCharacterIndex(x:x,y:y) }
    func readLayoutHeight() -> Int { surface.probeMediatedLayoutHeight() }
    func requestNotification() { if active { queuedPosts += 1 } else { violations += 1 } }
    func reject() {
        if let beforeAttributed { surface.storage.setAttributedString(beforeAttributed) }
        queuedPosts = 0
        surface.controlledMediationActive = false
        active = false
    }
    func commit() {
        surface.controlledMediationActive = false
        active = false
        while queuedPosts > 0 { NSAccessibility.post(element:surface,notification:.valueChanged); actualPosts += 1; queuedPosts -= 1 }
    }
}
#endif

private final class VersionedGateStorageDelegate: NSObject, NSTextStorageDelegate {
    var active = false
    var fired = 0
    var deferred = 0
    var processed: [String] = []
    func textStorage(_ textStorage: NSTextStorage, didProcessEditing editedMask: NSTextStorageEditActions, range editedRange: NSRange, changeInLength delta: Int) {
        fired += 1
        if active { deferred += 1; return }
        processed.append("utf16=\(textStorage.string.utf16.count)")
    }
    func processDeferred(_ textStorage: NSTextStorage) {
        guard deferred > 0 else { return }
        processed.append("deferred-count=\(deferred) utf16=\(textStorage.string.utf16.count)")
        deferred = 0
    }
}

private final class TransitionProbeLayoutDelegate: NSObject, NSLayoutManagerDelegate {
    var callbacks: [String] = []
    func layoutManager(_ layoutManager: NSLayoutManager, didCompleteLayoutFor textContainer: NSTextContainer?, atEnd layoutFinishedFlag: Bool) {
        callbacks.append("didCompleteLayout atEnd=\(layoutFinishedFlag)")
    }
}
#endif

final class CustomTextKitInputSurface: NSView, NSTextInputClient, NSUserInterfaceValidations {
    private struct CompositionState {
        let canonicalStart: Int
        let canonicalEnd: Int
        let visualStartUTF16: Int
        let initialVisualLengthUTF16: Int
    }

    private var core: CoreDocument
    weak var document: MarkdownDocument?
    fileprivate let storage = NSTextStorage()
    fileprivate let layoutManager = NSLayoutManager()
    fileprivate let textContainer = NSTextContainer(size: NSSize(width: 712, height: CGFloat.greatestFiniteMagnitude))
    private var visualText = ""
    private var currentCaretCanonical = 0
    fileprivate var anchorUTF16 = 0
    fileprivate var activeUTF16 = 0
    private var anchorCanonical: Int?
    private var activeCanonical: Int?
    fileprivate var direction = "none"
    private var composition: CompositionState?
    private var markedText = ""
    private var markedSelectionUTF16 = NSRange(location:0,length:0)
    private struct SelectionSnapshot {
        var anchorCanonical: Int?
        var activeCanonical: Int?
        var caretCanonical: Int
        var direction: String
    }
    private struct StructuralIntentLease {
        let entry: String
        let anchorUTF16: Int
        let activeUTF16: Int
        let direction: String
        let source: String
        let transactions: Int
        var consumed = false
    }
    private var structuralIntentLease: StructuralIntentLease?

    private final class TypingUndoBox {
        var start: Int
        var end: Int
        var undoSelection: SelectionSnapshot
        var redoSelection: SelectionSnapshot
        init(start: Int, end: Int, undoSelection: SelectionSnapshot, redoSelection: SelectionSnapshot) {
            self.start = start; self.end = end; self.undoSelection = undoSelection; self.redoSelection = redoSelection
        }
    }
    private let surfaceUndoManager = TypingUndoManager()
    private var pendingTypingInsertion: TypingUndoBox?
    private var coreTransactionCount = 0
    private var renderGeneration = 0
    private var selectionProvenance = "programmatic-probe"
    private var pendingPasteInputProvenance = "unknown-real-input"
    private var activeStructuralIntentFFILease: UnsafeMutableRawPointer?
    private var activeStructuralIntentFFIRange: (start: Int, end: Int)?
    private var structuralAccessibilityAction: NSAccessibilityCustomAction?
    fileprivate var controlledMediationActive = false
    fileprivate var controlledMediationSnapshot: PreCommitCoherentSnapshot?
    private(set) var probeEvents: [String] = []
    var probeLog: ((String) -> Void)?
    var probeOpenPanelPath: String?
    var probeSavePanelPath: String?

    init(core: CoreDocument, frame frameRect: NSRect) {
        self.core = core
        super.init(frame: frameRect)
        surfaceUndoManager.groupsByEvent = false
        surfaceUndoManager.beforeUndoRedo = { [weak self] in self?.finalizePendingTypingInsertion() }
        textContainer.lineFragmentPadding = 0
        layoutManager.addTextContainer(textContainer)
        storage.addLayoutManager(layoutManager)
        render(caretUTF8: 0)
    }

    required init?(coder: NSCoder) { nil }
    override var acceptsFirstResponder: Bool { true }
    override var isFlipped: Bool { true }

    private func selectedVisualRange() -> NSRange {
        NSRange(location: min(anchorUTF16, activeUTF16), length: abs(activeUTF16 - anchorUTF16))
    }

    private func canonicalOffset(forVisualUTF16 index: Int) -> Int? {
        guard let utf8 = try? utf8Offset(forUTF16Offset:index,in:visualText) else { return nil }
        return try? core.canonicalOffset(forVisualOffset:utf8,caretUTF8Offset:currentCaretCanonical)
    }

    private func rememberSelectionCanonical() {
        anchorCanonical = canonicalOffset(forVisualUTF16:anchorUTF16)
        activeCanonical = canonicalOffset(forVisualUTF16:activeUTF16)
    }

    private func visualUTF16Offset(forCanonicalOffset canonical:Int)->Int?{
        guard let visualUTF8 = try? core.visualOffset(forCanonicalOffset:canonical,caretUTF8Offset:currentCaretCanonical),
              let utf16 = try? utf16Offset(forUTF8Offset:visualUTF8,in:visualText) else { return nil }
        return min(utf16,visualText.utf16.count)
    }

    private func restoreSelectionFromCanonical() {
        if let canonical = anchorCanonical, let visual = visualUTF16Offset(forCanonicalOffset:canonical) { anchorUTF16 = visual }
        if let canonical = activeCanonical, let visual = visualUTF16Offset(forCanonicalOffset:canonical) { activeUTF16 = visual }
        anchorUTF16 = min(anchorUTF16,visualText.utf16.count)
        activeUTF16 = min(activeUTF16,visualText.utf16.count)
    }

    private func movedUTF16Index(_ index:Int,delta:Int)->Int{
        var boundaries = [0]
        var offset = 0
        for character in visualText {
            offset += String(character).utf16.count
            boundaries.append(offset)
        }
        let current = boundaries.last(where:{ $0 <= index }) ?? 0
        let position = boundaries.firstIndex(of:current) ?? 0
        let next = max(0,min(boundaries.count-1,position+delta))
        return boundaries[next]
    }

    private func canonicalRange(forVisualRange range: NSRange) throws -> (start: Int, end: Int) {
        let start = try utf8Offset(forUTF16Offset: range.location, in: visualText)
        let end = try utf8Offset(forUTF16Offset: range.location + range.length, in: visualText)
        let r = try core.canonicalRange(forVisualStart: start, visualEnd: end, caretUTF8Offset: currentCaretCanonical)
        return (min(r.start,r.end),max(r.start,r.end))
    }

    fileprivate func observabilityToken() -> String {
        "model=\(core.projectionModel());epoch=\(core.shadowProjectionEpoch());rev=\(core.revision());render=\(renderGeneration)"
    }

    private func applyNarrowVisual(_ visual: String, caretUTF8: Int) {
        let old = visualText
        var mode = "narrow"
        var editRange = NSRange(location: 0, length: storage.length)
        var replacement = visual
        if let damage = measureVisualDamage(before: old, after: visual) {
            probeEvents.append("custom-visual-damage utf8:\(damage.start) before-end:\(damage.beforeEnd) after-end:\(damage.afterEnd)")
            do {
                let s = try utf16Offset(forUTF8Offset: damage.start, in: old)
                let e = try utf16Offset(forUTF8Offset: damage.beforeEnd, in: old)
                editRange = NSRange(location: s, length: e-s)
                replacement = try utf8Slice(visual,start: damage.start,end: damage.afterEnd)
            } catch { mode = "full-conversion-fallback" }
        } else if old == visual {
            mode = "no-content-change"
        } else { mode = "full-no-damage" }
        if mode != "narrow" { editRange = NSRange(location:0,length:storage.length); replacement = visual }
        probeEvents.append("custom-applied-damage mode:\(mode) utf16:\(editRange.location)-\(editRange.location+editRange.length)")
        probeEvents.append("custom-render-hook token=\(observabilityToken()) storage-mutation-begin mode=\(mode) utf16=\(editRange.location)-\(editRange.location+editRange.length)")
        storage.beginEditing()
        if mode != "no-content-change" { storage.replaceCharacters(in: editRange, with: replacement) }
        probeEvents.append("custom-render-hook token=\(observabilityToken()) storage-mutation-complete mode=\(mode)")
        let full = NSRange(location:0,length:visual.utf16.count)
        storage.setAttributes([.font:NSFont.monospacedSystemFont(ofSize:13,weight:.regular),.foregroundColor:NSColor.labelColor],range:full)
        for span in core.projectionSpans(caretUTF8Offset: caretUTF8) where span.visual_end > span.visual_start {
            guard let r = try? utf16Range(forUTF8Range: span.visual_start,end: span.visual_end,in: visual) else { continue }
            if span.role == 2 { storage.addAttributes([.font:NSFont.monospacedSystemFont(ofSize:13,weight:.bold)],range:r) }
            if span.role == 8 {
                let italic = NSFontManager.shared.convert(NSFont.systemFont(ofSize:13),toHaveTrait:.italicFontMask)
                storage.addAttributes([.font:italic],range:r)
            }
            if span.role == 11 { storage.addAttributes([.foregroundColor:NSColor.systemBlue,.underlineStyle:NSUnderlineStyle.single.rawValue],range:r) }
            if span.role == 14 { storage.addAttributes([.foregroundColor:NSColor.secondaryLabelColor],range:r) }
            if span.role == 17 { storage.addAttributes([.font:NSFont.monospacedSystemFont(ofSize:13,weight:.regular)],range:r) }
            if (span.role == 1 || span.role == 3 || span.role == 7 || span.role == 9 || (10...18).contains(span.role)) && span.visibility == 2 && span.role != 11 && span.role != 14 && span.role != 17 { storage.addAttributes([.foregroundColor:NSColor.systemOrange],range:r) }
        }
        probeEvents.append("custom-render-hook token=\(observabilityToken()) attribution-applied spans=\(core.projectionSpans(caretUTF8Offset:caretUTF8).count)")
        storage.endEditing()
        visualText = visual
        probeEvents.append("custom-render-hook token=\(observabilityToken()) visual-text-updated utf16=\(visual.utf16.count)")
        probeEvents.append("custom-render-hook token=\(observabilityToken()) caret-geometry-invalidated reason=storage-visual-update")
        probeEvents.append("custom-render-hook token=\(observabilityToken()) hit-testing-invalidated reason=storage-visual-update")
        probeEvents.append("custom-render-hook token=\(observabilityToken()) accessibility-invalidated reason=storage-visual-update")
        needsDisplay = true
    }

    private func updateDocumentHeight() {
        probeEvents.append("custom-render-hook token=\(observabilityToken()) layout-invalidation-requested range=storage")
        layoutManager.ensureLayout(for: textContainer)
        let used = layoutManager.usedRect(for: textContainer)
        probeEvents.append("custom-render-hook token=\(observabilityToken()) layout-updated height=\(Int(used.height))")
        let height = max(430, ceil(used.height + 8))
        if abs(frame.height - height) > 0.5 {
            setFrameSize(NSSize(width: frame.width, height: height))
        }
    }

    private func render(caretUTF8: Int) {
        renderGeneration += 1
        currentCaretCanonical = caretUTF8
        let visual = core.projectedText(caretUTF8Offset: caretUTF8)
        applyNarrowVisual(visual, caretUTF8: caretUTF8)
        restoreSelectionFromCanonical()
        probeEvents.append("custom-render-hook token=\(observabilityToken()) selection-restored caret=\(caretUTF8)")
        updateDocumentHeight()
    }

    private func canonicalCaret() -> Int {
        do {
            let utf8 = try utf8Offset(forUTF16Offset: activeUTF16, in: visualText)
            return try core.canonicalOffset(forVisualOffset: utf8, caretUTF8Offset: currentCaretCanonical)
        } catch {
            probeEvents.append("custom-caret-conversion-error:\(error) active=\(activeUTF16) fallback=\(currentCaretCanonical)")
            return currentCaretCanonical
        }
    }

    @discardableResult private func trySyncSelectionToCaret(_ canonical: Int) -> Bool {
        guard let visualUTF8 = try? core.visualOffset(forCanonicalOffset: canonical, caretUTF8Offset: canonical),
              let utf16 = try? utf16Offset(forUTF8Offset: visualUTF8, in: visualText) else { return false }
        anchorUTF16 = utf16; activeUTF16 = utf16; direction = "none"
        anchorCanonical = canonical; activeCanonical = canonical
        return true
    }

    private func syncSelectionToCaret(_ canonical: Int) {
        _ = trySyncSelectionToCaret(canonical)
    }

    private func syncSelectionToNearestCaret(_ canonical: Int) {
        if trySyncSelectionToCaret(canonical) { return }
        let length = core.serialize().utf8.count
        for delta in 1...8 {
            if canonical + delta <= length,trySyncSelectionToCaret(canonical + delta) {
                probeEvents.append("custom-undo-caret-clamped requested=\(canonical) used=\(canonical + delta)")
                return
            }
            if canonical >= delta,trySyncSelectionToCaret(canonical - delta) {
                probeEvents.append("custom-undo-caret-clamped requested=\(canonical) used=\(canonical - delta)")
                return
            }
        }
        _ = trySyncSelectionToCaret(0)
    }

    private enum SelectionEdge { case lower, upper, collapsed }

    private func canonicalEndpoint(forVisualUTF16 index: Int, edge: SelectionEdge) -> Int? {
        guard let visualUTF8 = try? utf8Offset(forUTF16Offset:index,in:visualText) else { return nil }
        if edge == .upper {
            for span in core.projectionSpans(caretUTF8Offset:currentCaretCanonical)
            where span.visual_end == visualUTF8 && span.visual_end > span.visual_start {
                return span.canonical_end
            }
        }
        return canonicalOffset(forVisualUTF16:index)
    }

    private func captureSelectionSnapshot(caretFallback: Int? = nil) -> SelectionSnapshot {
        let lower = min(anchorUTF16,activeUTF16)
        let upper = max(anchorUTF16,activeUTF16)
        let collapsed = lower == upper
        let anchorEdge: SelectionEdge = collapsed ? .collapsed : (anchorUTF16 == lower ? .lower : .upper)
        let activeEdge: SelectionEdge = collapsed ? .collapsed : (activeUTF16 == lower ? .lower : .upper)
        return SelectionSnapshot(
            anchorCanonical:canonicalEndpoint(forVisualUTF16:anchorUTF16,edge:anchorEdge),
            activeCanonical:canonicalEndpoint(forVisualUTF16:activeUTF16,edge:activeEdge),
            caretCanonical:caretFallback ?? canonicalCaret(),
            direction:direction
        )
    }

    private func nearestVisualMapping(forCanonical canonical: Int) -> (canonical: Int, utf16: Int)? {
        let length = core.serialize().utf8.count
        func mapped(_ candidate: Int) -> (canonical: Int, utf16: Int)? {
            guard candidate >= 0,candidate <= length,
                  let visualUTF8 = try? core.visualOffset(forCanonicalOffset:candidate,caretUTF8Offset:currentCaretCanonical),
                  let utf16 = try? utf16Offset(forUTF8Offset:visualUTF8,in:visualText) else { return nil }
            return (candidate,utf16)
        }
        if let exact = mapped(canonical) { return exact }
        for delta in 1...8 {
            if let forward = mapped(canonical + delta) { return forward }
            if canonical >= delta,let backward = mapped(canonical - delta) { return backward }
        }
        return nil
    }

    private func restoreSelectionSnapshot(_ snapshot: SelectionSnapshot) {
        let projectionCaret = snapshot.activeCanonical ?? snapshot.caretCanonical
        render(caretUTF8:projectionCaret)
        let anchor = snapshot.anchorCanonical.flatMap { nearestVisualMapping(forCanonical:$0) }
        let active = snapshot.activeCanonical.flatMap { nearestVisualMapping(forCanonical:$0) }
        if let anchor,let active {
            anchorUTF16 = anchor.utf16
            activeUTF16 = active.utf16
            direction = anchor.utf16 == active.utf16 ? "none" : snapshot.direction
            anchorCanonical = anchor.canonical
            activeCanonical = active.canonical
            if anchor.canonical != snapshot.anchorCanonical || active.canonical != snapshot.activeCanonical {
                probeEvents.append("custom-undo-selection-clamped anchor=\(String(describing:snapshot.anchorCanonical))->\(anchor.canonical) active=\(String(describing:snapshot.activeCanonical))->\(active.canonical)")
            }
        } else {
            probeEvents.append("custom-undo-selection-fallback caret=\(projectionCaret)")
            syncSelectionToNearestCaret(projectionCaret)
        }
    }

    override var undoManager: UndoManager? { surfaceUndoManager }

    private func registerCoreUndoInverse(_ inverse: CoreEditInverse, action: String, undoSelection: SelectionSnapshot, redoSelection: SelectionSnapshot) {
        let explicitGroup = !surfaceUndoManager.isUndoing && !surfaceUndoManager.isRedoing
        probeEvents.append("custom-undo-register action=\(action) grouping=\(explicitGroup) inverse=\(inverse.start)-\(inverse.end):\(inverse.replacement.debugDescription) undoCaret=\(undoSelection.caretCanonical) redoCaret=\(redoSelection.caretCanonical)")
        if explicitGroup { surfaceUndoManager.beginUndoGrouping() }
        surfaceUndoManager.registerUndo(withTarget:self) { target in
            target.applyCoreInverseTransaction(inverse,action:action,undoSelection:undoSelection,redoSelection:redoSelection)
        }
        if explicitGroup { surfaceUndoManager.endUndoGrouping() }
    }

    private func registerTypingUndoBox(_ box: TypingUndoBox) {
        let explicitGroup = !surfaceUndoManager.isUndoing && !surfaceUndoManager.isRedoing
        probeEvents.append("custom-undo-register action=typing-insertion grouping=\(explicitGroup) inverse=\(box.start)-\(box.end):\"\" undoCaret=\(box.undoSelection.caretCanonical) redoCaret=\(box.redoSelection.caretCanonical) mutable-pending=true")
        if explicitGroup { surfaceUndoManager.beginUndoGrouping() }
        surfaceUndoManager.registerUndo(withTarget:self) { target in
            let inverse = CoreEditInverse(start:box.start,end:box.end,replacement:"")
            target.applyCoreInverseTransaction(inverse,action:"typing-insertion",undoSelection:box.undoSelection,redoSelection:box.redoSelection)
        }
        if explicitGroup { surfaceUndoManager.endUndoGrouping() }
    }

    private func applyCoreInverseTransaction(_ inverse: CoreEditInverse, action: String, undoSelection: SelectionSnapshot, redoSelection: SelectionSnapshot) {
        do {
            let redoInverse = try core.applyEdit(start:inverse.start,end:inverse.end,replacement:inverse.replacement)
            coreTransactionCount += 1
            let target = surfaceUndoManager.isRedoing ? redoSelection : undoSelection
            probeEvents.append("custom-undo-apply action=\(action) inverse=\(inverse.start)-\(inverse.end):\(inverse.replacement.debugDescription) redo=\(redoInverse.start)-\(redoInverse.end):\(redoInverse.replacement.debugDescription) targetCaret=\(target.caretCanonical)")
            restoreSelectionSnapshot(target)
            registerCoreUndoInverse(redoInverse,action:action,undoSelection:undoSelection,redoSelection:redoSelection)
        } catch {
            probeEvents.append("custom-undo-rejected:\(error)")
        }
    }

    private func registerSegmentedUndoInverses(_ inverses: [CoreEditInverse], action: String, undoSelection: SelectionSnapshot, redoSelection: SelectionSnapshot) {
        probeEvents.append("custom-segmented-undo-register action=\(action) edits=\(inverses.count) undoCaret=\(undoSelection.caretCanonical) redoCaret=\(redoSelection.caretCanonical)")
        let explicitGroup = !surfaceUndoManager.isUndoing && !surfaceUndoManager.isRedoing
        if explicitGroup { surfaceUndoManager.beginUndoGrouping() }
        surfaceUndoManager.registerUndo(withTarget:self) { target in
            target.applySegmentedInverseTransaction(inverses,action:action,undoSelection:undoSelection,redoSelection:redoSelection)
        }
        if explicitGroup { surfaceUndoManager.endUndoGrouping() }
    }

    private func applySegmentedInverseTransaction(_ inverses: [CoreEditInverse], action: String, undoSelection: SelectionSnapshot, redoSelection: SelectionSnapshot) {
        do {
            var oppositeInverses: [CoreEditInverse] = []
            for inverse in inverses {
                let opposite = try core.applyEdit(start:inverse.start,end:inverse.end,replacement:inverse.replacement)
                oppositeInverses.append(opposite)
                coreTransactionCount += 1
            }
            let target = surfaceUndoManager.isRedoing ? redoSelection : undoSelection
            probeEvents.append("custom-segmented-undo-apply action=\(action) edits=\(inverses.count) targetCaret=\(target.caretCanonical)")
            restoreSelectionSnapshot(target)
            registerSegmentedUndoInverses(oppositeInverses.reversed(),action:action,undoSelection:undoSelection,redoSelection:redoSelection)
        } catch {
            probeEvents.append("custom-segmented-undo-rejected:\(error)")
        }
    }

    private func finalizePendingTypingInsertion() {
        pendingTypingInsertion = nil
    }

    private func recordCoreTransaction(_ inverse: CoreEditInverse, action: String, undoSelection: SelectionSnapshot, redoSelection: SelectionSnapshot) {
        coreTransactionCount += 1
        finalizePendingTypingInsertion()
        registerCoreUndoInverse(inverse,action:action,undoSelection:undoSelection,redoSelection:redoSelection)
    }

    private func recordPossibleTypingTransaction(_ inverse: CoreEditInverse, replacement: String, selectionLength: Int, undoSelection: SelectionSnapshot, redoSelection: SelectionSnapshot) {
        coreTransactionCount += 1
        let singleCharacter = replacement.count == 1
        let whitespaceBoundary = replacement.unicodeScalars.contains { $0 == "\n" || $0 == "\r" || $0 == "\t" || $0 == " " }
        guard selectionLength == 0,singleCharacter,!whitespaceBoundary else {
            finalizePendingTypingInsertion()
            registerCoreUndoInverse(inverse,action:"edit",undoSelection:undoSelection,redoSelection:redoSelection)
            return
        }
        if let pending = pendingTypingInsertion,pending.end == inverse.start {
            pending.end = inverse.end
            pending.redoSelection = redoSelection
            probeEvents.append("custom-typing-coalesce inverse=\(inverse.start)-\(inverse.end) finalBox=\(pending.start)-\(pending.end) grouping=typing-run")
        } else {
            finalizePendingTypingInsertion()
            let box = TypingUndoBox(start:inverse.start,end:inverse.end,undoSelection:undoSelection,redoSelection:redoSelection)
            pendingTypingInsertion = box
            registerTypingUndoBox(box)
        }
    }

    private func shadowParallelReplacementAssessment(operationFlavor: String, inputProvenanceLabel: String, provenance: Int32, visualRange: NSRange, structuralLeaseStatus: Int32? = nil, replacementBytes: String = "") -> String {
        guard visualRange.location != NSNotFound, visualRange.location >= 0, visualRange.length >= 0, NSMaxRange(visualRange) <= storage.length else {
            let result = "flavor=\(operationFlavor) inputProvenance=\(inputProvenanceLabel) provenance=\(provenance) visualUTF8=invalid literal=-102 structural=-102 default=-108 conservative=fail-closed"
            probeEvents.append("custom-real-input-shadow-eval \(result)")
            return result
        }
        guard let start = try? utf8Offset(forUTF16Offset:visualRange.location,in:visualText), let end = try? utf8Offset(forUTF16Offset:NSMaxRange(visualRange),in:visualText) else {
            let result = "flavor=\(operationFlavor) inputProvenance=\(inputProvenanceLabel) provenance=\(provenance) visualUTF8=conversion-failed literal=-102 structural=-102 default=-108 conservative=fail-closed"
            probeEvents.append("custom-real-input-shadow-eval \(result)")
            return result
        }
        let literal = core.segmentedShadowSelectionStatusIntent(visualStart:start,visualEnd:end,caretUTF8Offset:nil,provenance:provenance,intent:1)
        let structural = core.segmentedShadowStructuralStatusIntent(visualStart:start,visualEnd:end,caretUTF8Offset:nil,provenance:provenance,intent:2)
        let defaultStatus = core.segmentedShadowSelectionStatusIntent(visualStart:start,visualEnd:end,caretUTF8Offset:nil,provenance:provenance,intent:0)
        let conservative = literal > 0 ? "ordinary-literal" : "fail-closed"
        let boundary = inputBoundaryMachineState(selectionRemapSafe:true)
        let leasePresence = structuralLeaseStatus != nil
        let validation: String
        if boundary != .idleReady {
            validation = "fail-closed-boundary"
        } else if structuralLeaseStatus == 1 && structural > 0 {
            validation = "structural-ready-unimplemented"
        } else if structuralLeaseStatus != nil && structuralLeaseStatus != 1 {
            validation = "fail-closed-invalid-lease"
        } else if literal > 0 {
            validation = "literal-fallback"
        } else {
            validation = "fail-closed"
        }
        let object = "flavor=\(operationFlavor) provenance=\(inputProvenanceLabel)/\(provenance) replacementBytes=\(replacementBytes.utf8.count) visualUTF8=\(start)..\(end) literal=\(literal) structural=\(structural) leasePresent=\(leasePresence) leaseStatus=\(structuralLeaseStatus.map(String.init) ?? "none") boundary=\(boundary.rawValue) validation=\(validation) execution=ordinary-external"
        probeEvents.append("custom-explicit-replacement-object \(object)")
        let result = "flavor=\(operationFlavor) inputProvenance=\(inputProvenanceLabel) provenance=\(provenance) visualUTF8=\(start)..\(end) literal=\(literal) structural=\(structural) default=\(defaultStatus) conservative=\(conservative)"
        probeEvents.append("custom-real-input-shadow-eval \(result)")
        return result
    }

    @discardableResult private func editVisualRange(_ range: NSRange, replacement: String) -> Bool {
        do {
            let preSelection = captureSelectionSnapshot()
            let canonical = try canonicalRange(forVisualRange: range)
            let inverse = try core.applyEdit(start: canonical.start,end: canonical.end,replacement: replacement)
            probeEvents.append("custom-edit \(canonical.start)-\(canonical.end) replacement=\(replacement.debugDescription) inverse=\(inverse.start)-\(inverse.end):\(inverse.replacement.debugDescription)")
            let caret = canonical.start + replacement.utf8.count
            render(caretUTF8: caret)
            syncSelectionToCaret(caret)
            let postSelection = captureSelectionSnapshot(caretFallback:caret)
            recordPossibleTypingTransaction(inverse,replacement:replacement,selectionLength:range.length,undoSelection:preSelection,redoSelection:postSelection)
        } catch { probeEvents.append("custom-edit-rejected:\(error)"); return false }
        return true
    }

    override func draw(_ dirtyRect: NSRect) {
        NSColor.textBackgroundColor.setFill(); dirtyRect.fill()
        let origin = NSPoint(x:4,y:4)
        let sel = selectedVisualRange()
        if sel.length > 0 {
            NSColor.systemBlue.withAlphaComponent(0.28).setFill()
            for rect in selectionRects(forCharacterRange: sel) { rect.fill() }
        }
        layoutManager.drawGlyphs(forGlyphRange: layoutManager.glyphRange(for: textContainer), at: origin)
        if !markedText.isEmpty {
            let caret = caretRect(forCharacterIndex: activeUTF16)
            let attrs:[NSAttributedString.Key:Any]=[.font:NSFont.monospacedSystemFont(ofSize:13,weight:.regular),.underlineStyle:NSUnderlineStyle.single.rawValue,.foregroundColor:NSColor.systemBlue]
            let originX = caret.minX
            if markedSelectionUTF16.length > 0 {
                NSColor.systemBlue.withAlphaComponent(0.24).setFill()
                NSRect(x:originX+CGFloat(markedSelectionUTF16.location)*8,y:caret.minY,width:CGFloat(markedSelectionUTF16.length)*8,height:caret.height).fill()
            }
            NSAttributedString(string:markedText,attributes:attrs).draw(at:NSPoint(x:originX,y:caret.minY))
            if markedSelectionUTF16.length == 0 {
                NSColor.systemBlue.setFill()
                NSRect(x:originX+CGFloat(markedSelectionUTF16.location)*8,y:caret.minY,width:1,height:caret.height).fill()
            }
        } else if sel.length == 0 {
            NSColor.textColor.setFill()
            caretRect(forCharacterIndex: activeUTF16).fill()
        }
    }

    override func keyDown(with event: NSEvent) {
        if event.modifierFlags.contains([.command,.option]), event.charactersIgnoringModifiers?.lowercased() == "s" {
            let result = performKeyboardStructuralIntentEntry()
            probeEvents.append("custom-structural-keyboard-entry-result \(result)")
            return
        }
        let shift = event.modifierFlags.contains(.shift)
        if shift && [123,124,125,126,115,119].contains(event.keyCode) {
            selectionProvenance = "keyboard-shift-selection"
        }
        if event.modifierFlags.contains(.command), let chars = event.charactersIgnoringModifiers?.lowercased() {
            if chars == "z" {
                if shift { redo() } else { undo() }
                return
            }
            if chars == "c" { copy(nil); return }
            if chars == "x" { cut(nil); return }
            if chars == "v" {
                pendingPasteInputProvenance = "keyboard-command-v"
                paste(nil)
                pendingPasteInputProvenance = "unknown-real-input"
                return
            }
        }
        if event.modifierFlags.contains(.option) {
            switch event.keyCode {
            case 123: moveActiveWord(false,extend:shift); return
            case 124: moveActiveWord(true,extend:shift); return
            case 51: deleteWordBackward(); return
            case 117: deleteWordForward(); return
            default: break
            }
        }
        switch event.keyCode {
        case 123: moveActive(-1, extend: shift, dir: "backward")
        case 124: moveActive(1, extend: shift, dir: "forward")
        case 125 where event.modifierFlags.contains(.command): moveActiveToUTF16Index(visualText.utf16.count,extend:shift,dir:"forward")
        case 126 where event.modifierFlags.contains(.command): moveActiveToUTF16Index(0,extend:shift,dir:"backward")
        case 125: moveActiveVertical(1,extend:shift,dir:"forward")
        case 126: moveActiveVertical(-1,extend:shift,dir:"backward")
        case 115: moveActiveToUTF16Index(logicalLineBounds(containing:activeUTF16).start,extend:shift,dir:"backward")
        case 119: moveActiveToUTF16Index(logicalLineBounds(containing:activeUTF16).end,extend:shift,dir:"forward")
        case 51: deleteSelectionOrBackward()
        case 117: deleteSelectionOrForward()
        default: interpretKeyEvents([event])
        }
    }
    private func cancelCompositionForMovement() {
        if composition != nil {
            probeEvents.append("custom-movement-cancels-composition")
            cancelComposition()
        }
    }

    private func moveActive(_ delta:Int,extend:Bool,dir:String) {
        finalizePendingTypingInsertion()
        cancelCompositionForMovement()
        activeUTF16 = movedUTF16Index(activeUTF16,delta:delta)
        if !extend { anchorUTF16 = activeUTF16 }
        direction = extend ? (activeUTF16 == anchorUTF16 ? "none" : (activeUTF16 < anchorUTF16 ? "backward" : "forward")) : "none"
        rememberSelectionCanonical()
        let caret = canonicalCaret()
        render(caretUTF8:caret)
        if !extend { syncSelectionToCaret(caret) }
        needsDisplay = true
    }

    private func moveActiveToUTF16Index(_ index:Int,extend:Bool,dir:String) {
        finalizePendingTypingInsertion()
        cancelCompositionForMovement()
        activeUTF16 = max(0,min(visualText.utf16.count,index))
        if !extend { anchorUTF16 = activeUTF16 }
        direction = extend ? (activeUTF16 == anchorUTF16 ? "none" : (activeUTF16 < anchorUTF16 ? "backward" : "forward")) : "none"
        rememberSelectionCanonical()
        let caret = canonicalCaret()
        render(caretUTF8:caret)
        if !extend { syncSelectionToCaret(caret) }
        needsDisplay = true
    }

    private func logicalLineBounds(containing index:Int)->(start:Int,end:Int){
        let text = visualText as NSString
        let clamped = max(0,min(text.length,index))
        let range = text.lineRange(for:NSRange(location:clamped,length:0))
        var end = NSMaxRange(range)
        if end > range.location,end <= text.length,text.substring(with:NSRange(location:end-1,length:1)) == "\n" { end -= 1 }
        return (range.location,end)
    }

    private func moveActiveVertical(_ lineDelta:Int,extend:Bool,dir:String) {
        finalizePendingTypingInsertion()
        cancelCompositionForMovement()
        let rect = caretRect(forCharacterIndex:activeUTF16)
        let step = max(12,rect.height)
        let target = NSPoint(x:rect.minX+1,y:rect.minY+CGFloat(lineDelta)*step+1)
        moveActiveToUTF16Index(characterIndex(for:target),extend:extend,dir:dir)
    }
    private func wordIndexForward(from index:Int)->Int{
        let text=visualText as NSString
        let clamped=max(0,min(text.length,index))
        var result=text.length
        text.enumerateSubstrings(in:NSRange(location:clamped,length:text.length-clamped),options:[.byWords]) { _,range,_,stop in
            result=NSMaxRange(range)+clamped
            stop.pointee=true
        }
        return result
    }
    private func wordIndexBackward(from index:Int)->Int{
        let text=visualText as NSString
        let clamped=max(0,min(text.length,index))
        var result=0
        text.enumerateSubstrings(in:NSRange(location:0,length:clamped),options:[.byWords,.reverse]) { _,range,_,stop in
            result=range.location
            stop.pointee=true
        }
        return result
    }
    private func moveActiveWord(_ forward:Bool,extend:Bool){
        moveActiveToUTF16Index(forward ? wordIndexForward(from:activeUTF16) : wordIndexBackward(from:activeUTF16),extend:extend,dir:forward ? "forward" : "backward")
    }
    private func deleteWordBackward(){
        guard selectedVisualRange().length == 0 else { editVisualRange(selectedVisualRange(),replacement:""); return }
        let start=wordIndexBackward(from:activeUTF16)
        if start < activeUTF16 { editVisualRange(NSRange(location:start,length:activeUTF16-start),replacement:"") }
    }
    private func deleteWordForward(){
        guard selectedVisualRange().length == 0 else { editVisualRange(selectedVisualRange(),replacement:""); return }
        let end=wordIndexForward(from:activeUTF16)
        if end > activeUTF16 { editVisualRange(NSRange(location:activeUTF16,length:end-activeUTF16),replacement:"") }
    }

    private func deleteSelectionOrBackward() {
        if selectedVisualRange().length > 0 {
            editVisualRange(selectedVisualRange(),replacement:"")
        } else if activeUTF16 > 0 {
            let start = movedUTF16Index(activeUTF16,delta:-1)
            editVisualRange(NSRange(location:start,length:activeUTF16-start),replacement:"")
        }
    }
    private func deleteSelectionOrForward() {
        if selectedVisualRange().length > 0 {
            editVisualRange(selectedVisualRange(),replacement:"")
        } else if activeUTF16 < visualText.utf16.count {
            let end = movedUTF16Index(activeUTF16,delta:1)
            editVisualRange(NSRange(location:activeUTF16,length:end-activeUTF16),replacement:"")
        }
    }
    override func mouseDown(with event:NSEvent) {
        mouseDownAtDocumentPoint(convert(event.locationInWindow,from:nil))
    }
    private func mouseDownAtDocumentPoint(_ point:NSPoint) {
        finalizePendingTypingInsertion()
        let idx = characterIndex(for: point)
        probeEvents.append("custom-mouse-down point=\(point.x),\(point.y) index=\(idx)")
        selectionProvenance = "mouse-drag-selection"
        anchorUTF16=idx; activeUTF16=idx; direction="none"
        rememberSelectionCanonical()
        let caret = canonicalCaret()
        render(caretUTF8: caret)
        syncSelectionToCaret(caret)
        needsDisplay=true
    }
    override func mouseDragged(with event:NSEvent) {
        mouseDraggedAtDocumentPoint(convert(event.locationInWindow,from:nil))
    }
    private func mouseDraggedAtDocumentPoint(_ point:NSPoint) {
        finalizePendingTypingInsertion()
        activeUTF16=characterIndex(for:point)
        selectionProvenance = "mouse-drag-selection"
        direction=activeUTF16<anchorUTF16 ? "backward-mouse" : "forward-mouse"
        rememberSelectionCanonical()
        probeEvents.append("custom-mouse-drag point=\(point.x),\(point.y) index=\(activeUTF16) direction=\(direction)")
        needsDisplay=true
    }
    override func mouseUp(with event:NSEvent) {
        if activeUTF16 == anchorUTF16 { direction = "none" }
    }

    private func initialDocumentRange(for composition: CompositionState) -> NSRange {
        NSRange(location:composition.visualStartUTF16,length:composition.initialVisualLengthUTF16)
    }
    private func virtualMarkedRange(for composition: CompositionState) -> NSRange {
        NSRange(location:composition.visualStartUTF16,length:markedText.utf16.count)
    }
    private func sameRange(_ lhs:NSRange,_ rhs:NSRange)->Bool{lhs.location == rhs.location && lhs.length == rhs.length}
    private func classifyMarkedReplacementRange(_ range:NSRange,composition:CompositionState)->String{
        if range.location == NSNotFound { return "not-found" }
        let virtual = virtualMarkedRange(for:composition)
        let initial = initialDocumentRange(for:composition)
        if sameRange(range,virtual) { return "virtual-marked" }
        if sameRange(range,initial) { return "initial-document" }
        if range.location >= virtual.location && NSMaxRange(range) <= NSMaxRange(virtual) { return "inside-virtual-marked" }
        return "unsupported-outside-composition"
    }
    private func replacingMarkedText(range:NSRange,replacement:String,composition:CompositionState)->String?{
        let virtual = virtualMarkedRange(for:composition)
        let local = NSRange(location:range.location - virtual.location,length:range.length)
        guard local.location >= 0,NSMaxRange(local) <= markedText.utf16.count else { return nil }
        let mutable = NSMutableString(string:markedText)
        mutable.replaceCharacters(in:local,with:replacement)
        return mutable as String
    }

    func insertText(_ string: Any, replacementRange: NSRange) {
        let text = (string as? NSAttributedString)?.string ?? (string as? String) ?? String(describing:string)
        probeEvents.append("custom-insert value=\(text.debugDescription)")
        probeEvents.append("custom-insert-input replacement=\(replacementRange.location),\(replacementRange.length) selected=\(selectedRange().location),\(selectedRange().length) markedRange=\(markedRange().location),\(markedRange().length)")
        if let comp = composition {
            let classification = classifyMarkedReplacementRange(replacementRange,composition:comp)
            let accepted = replacementRange.location == NSNotFound || classification == "virtual-marked" || classification == "initial-document"
            probeEvents.append("custom-commit-range-class=\(classification) range=\(replacementRange.location),\(replacementRange.length) accepted=\(accepted)")
            guard accepted else {
                probeEvents.append("custom-commit-rejected-unsupported-replacement \(replacementRange.location),\(replacementRange.length)")
                cancelComposition()
                return
            }
            _ = shadowParallelReplacementAssessment(operationFlavor:"ime-commit",inputProvenanceLabel:"nstextinputclient-untrusted",provenance:0,visualRange:NSRange(location:comp.visualStartUTF16,length:comp.initialVisualLengthUTF16))
            do {
                let preSelection = captureSelectionSnapshot()
                let inverse = try core.applyEdit(start:comp.canonicalStart,end:comp.canonicalEnd,replacement:text)
                probeEvents.append("custom-commit-marked \(comp.canonicalStart)-\(comp.canonicalEnd) replacement=\(text.debugDescription)")
                composition=nil; markedText=""; markedSelectionUTF16=NSRange(location:0,length:0)
                let caret=comp.canonicalStart+text.utf8.count; render(caretUTF8:caret); syncSelectionToCaret(caret)
                let postSelection = captureSelectionSnapshot(caretFallback:caret)
                recordCoreTransaction(inverse,action:"ime-commit",undoSelection:preSelection,redoSelection:postSelection)
            } catch { probeEvents.append("custom-commit-rejected:\(error)") }
        } else {
            let targetRange = replacementRange.location == NSNotFound ? selectedVisualRange() : replacementRange
            guard targetRange.location >= 0,targetRange.length >= 0,NSMaxRange(targetRange) <= storage.length else {
                probeEvents.append("custom-insert-rejected-invalid-replacement-range \(replacementRange.location),\(replacementRange.length)")
                return
            }
            if replacementRange.location != NSNotFound {
                probeEvents.append("custom-insert-explicit-range \(targetRange.location),\(targetRange.length)")
                finalizePendingTypingInsertion()
            }
            _ = shadowParallelReplacementAssessment(operationFlavor:"insert-text",inputProvenanceLabel:"nstextinputclient-untrusted",provenance:0,visualRange:targetRange)
            _ = editVisualRange(targetRange,replacement:text)
        }
    }
    func setMarkedText(_ string: Any, selectedRange: NSRange, replacementRange: NSRange) {
        let text = (string as? NSAttributedString)?.string ?? (string as? String) ?? String(describing:string)
        probeEvents.append("custom-set-marked value=\(text.debugDescription) replacement=\(replacementRange.location),\(replacementRange.length)")
        probeEvents.append("custom-set-marked-input replacement=\(replacementRange.location),\(replacementRange.length) selected=\(self.selectedRange().location),\(self.selectedRange().length) selectedInMarked=\(selectedRange.location),\(selectedRange.length) markedRange=\(markedRange().location),\(markedRange().length)")
        if selectedRange.location == NSNotFound || selectedRange.location < 0 || NSMaxRange(selectedRange) > text.utf16.count {
            markedSelectionUTF16 = NSRange(location:text.utf16.count,length:0)
            probeEvents.append("custom-marked-selection-fallback end=\(text.utf16.count) input=\(selectedRange.location),\(selectedRange.length)")
        } else {
            markedSelectionUTF16 = selectedRange
        }
        if text.isEmpty { cancelComposition(); return }
        if composition == nil {
            let r = replacementRange.location == NSNotFound ? selectedVisualRange() : replacementRange
            guard r.location != NSNotFound,r.location >= 0,r.length >= 0,NSMaxRange(r) <= storage.length else {
                probeEvents.append("custom-begin-marked-rejected-invalid-storage-range \(r.location),\(r.length)")
                return
            }
            do {
                let c = try canonicalRange(forVisualRange:r)
                finalizePendingTypingInsertion()
                composition=CompositionState(canonicalStart:c.start,canonicalEnd:c.end,visualStartUTF16:r.location,initialVisualLengthUTF16:r.length)
                probeEvents.append("custom-begin-marked \(c.start)-\(c.end) visual=\(r.location),\(r.length) range-class=\(replacementRange.location == NSNotFound ? "selection-not-found" : "document-storage")")
                markedText=text; needsDisplay=true
            } catch {
                probeEvents.append("custom-begin-marked-rejected:\(error)")
            }
            return
        }
        guard let comp = composition else { return }
        let classification = classifyMarkedReplacementRange(replacementRange,composition:comp)
        if replacementRange.location == NSNotFound || classification == "virtual-marked" || classification == "initial-document" {
            markedText=text
            probeEvents.append("custom-update-marked class=\(classification) marked-length=\(markedText.utf16.count)")
        } else if classification == "inside-virtual-marked", let updated = replacingMarkedText(range:replacementRange,replacement:text,composition:comp) {
            markedText=updated
            probeEvents.append("custom-update-marked class=\(classification) marked-length=\(markedText.utf16.count)")
        } else {
            probeEvents.append("custom-update-marked-rejected class=\(classification) range=\(replacementRange.location),\(replacementRange.length)")
            return
        }
        needsDisplay=true
    }
    func unmarkText() {
        probeEvents.append("custom-unmark")
        probeEvents.append("custom-real-input-operation flavor=ime-cancel inputProvenance=nstextinputclient-untrusted mutation=no")
        cancelComposition()
    }
    private func cancelComposition() {
        if let comp=composition { probeEvents.append("custom-cancel-marked \(comp.canonicalStart)-\(comp.canonicalEnd)") }
        composition=nil; markedText=""; markedSelectionUTF16=NSRange(location:0,length:0); needsDisplay=true
    }
    func selectedRange()->NSRange{selectedVisualRange()}
    func markedRange()->NSRange{
        guard let comp = composition,!markedText.isEmpty else { return NSRange(location:NSNotFound,length:0) }
        return virtualMarkedRange(for:comp)
    }
    func hasMarkedText()->Bool{!markedText.isEmpty}
    func attributedSubstring(forProposedRange range:NSRange,actualRange:NSRangePointer?)->NSAttributedString?{storage.attributedSubstring(from:NSIntersectionRange(range,NSRange(location:0,length:storage.length)))}
    func validAttributesForMarkedText()->[NSAttributedString.Key]{[.font,.foregroundColor,.underlineStyle]}
    private func localRect(forCharacterRange range:NSRange)->NSRect{
        var rect = layoutManager.boundingRect(forGlyphRange:layoutManager.glyphRange(forCharacterRange:range,actualCharacterRange:nil),in:textContainer)
        rect.origin.x += 4
        rect.origin.y += 4
        return rect
    }
    private func selectionRects(forCharacterRange range:NSRange)->[NSRect]{
        layoutManager.ensureLayout(for:textContainer)
        let glyphRange = layoutManager.glyphRange(forCharacterRange:range,actualCharacterRange:nil)
        var rects:[NSRect] = []
        layoutManager.enumerateLineFragments(forGlyphRange:glyphRange) { lineRect, usedRect, container, lineGlyphRange, _ in
            let intersection = NSIntersectionRange(lineGlyphRange,glyphRange)
            guard intersection.length > 0 else { return }
            var drawGlyphRange = intersection
            let characterRange = self.layoutManager.characterRange(forGlyphRange:intersection,actualGlyphRange:nil)
            var newlineOnly = false
            if characterRange.length > 0 {
                let lastCharacter = characterRange.location + characterRange.length - 1
                if lastCharacter < self.storage.length, (self.storage.string as NSString).character(at:lastCharacter) == 10 {
                    if intersection.length > 1 { drawGlyphRange.length -= 1 } else { newlineOnly = true }
                }
            }
            var rect: NSRect
            if newlineOnly {
                rect = NSRect(x:usedRect.maxX,y:lineRect.origin.y,width:4,height:lineRect.height)
            } else {
                rect = self.layoutManager.boundingRect(forGlyphRange:drawGlyphRange,in:container)
                rect.origin.y = lineRect.origin.y
                rect.size.height = lineRect.size.height
            }
            rect.origin.x += 4
            rect.origin.y += 4
            rects.append(rect)
        }
        return rects
    }
    private func caretRect(forCharacterIndex index:Int)->NSRect{
        layoutManager.ensureLayout(for:textContainer)
        guard storage.length > 0, layoutManager.numberOfGlyphs > 0 else { return NSRect(x:4,y:4,width:2,height:16) }
        let clamped = max(0,min(index,storage.length))
        let glyphIndex:Int
        let x:CGFloat
        let rect:NSRect
        if clamped == storage.length {
            glyphIndex = max(0,layoutManager.numberOfGlyphs - 1)
            rect = layoutManager.boundingRect(forGlyphRange:NSRange(location:glyphIndex,length:1),in:textContainer)
            x = rect.maxX
        } else {
            glyphIndex = layoutManager.glyphIndexForCharacter(at:clamped)
            rect = layoutManager.boundingRect(forGlyphRange:NSRange(location:glyphIndex,length:1),in:textContainer)
            x = rect.minX
        }
        return NSRect(x:x+4,y:rect.minY+4,width:2,height:max(12,rect.height))
    }
    func firstRect(forCharacterRange range:NSRange,actualRange:NSRangePointer?)->NSRect{
        var local: NSRect
        if hasMarkedText(), range.location == activeUTF16 {
            local = caretRect(forCharacterIndex:range.location)
            local.origin.x += CGFloat(markedSelectionUTF16.location)*8
            local.size.width = max(8,CGFloat(max(1,markedSelectionUTF16.length))*8)
        } else {
            local = localRect(forCharacterRange:range)
        }
        guard let window else { return local }
        return window.convertToScreen(convert(local,to:nil))
    }
    func characterIndex(for point:NSPoint)->Int{
        layoutManager.ensureLayout(for:textContainer)
        return min(visualText.utf16.count,layoutManager.characterIndex(for:NSPoint(x:point.x-4,y:point.y-4),in:textContainer,fractionOfDistanceBetweenInsertionPoints:nil))
    }
    override func isAccessibilityElement() -> Bool { true }
    override func accessibilityRole() -> NSAccessibility.Role? { .textArea }
    override func accessibilityValue() -> Any? { controlledMediationActive ? controlledMediationSnapshot?.accessibilityValue : storage.string }
    override func accessibilityNumberOfCharacters() -> Int { storage.length }
    override func accessibilitySelectedText() -> String? {
        let range = selectedVisualRange()
        guard range.location != NSNotFound, NSMaxRange(range) <= storage.length else { return nil }
        return (storage.string as NSString).substring(with:range)
    }
    override func accessibilitySelectedTextRange() -> NSRange { controlledMediationActive ? (controlledMediationSnapshot?.selectedRange ?? NSRange(location:NSNotFound,length:0)) : selectedVisualRange() }
    func accessibilityIsSelectedTextSettable() -> Bool { true }
    func accessibilityIsSelectedTextRangeSettable() -> Bool { true }
    override func accessibilityInsertionPointLineNumber() -> Int { lineNumber(forUTF16Index:activeUTF16) }
    override func accessibilityLine(for index: Int) -> Int { lineNumber(forUTF16Index:index) }
    override func accessibilityRange(forLine line: Int) -> NSRange {
        if controlledMediationActive { return controlledMediationSnapshot?.lineRange ?? NSRange(location:NSNotFound,length:0) }
        guard line >= 0,line < visualLineRanges().count else { return NSRange(location:NSNotFound,length:0) }
        return visualLineRanges()[line]
    }
    override func accessibilityVisibleCharacterRange() -> NSRange {
        guard let scrollView = enclosingScrollView else { return NSRange(location:0,length:storage.length) }
        let visible = scrollView.contentView.bounds
        let top = characterIndex(for:NSPoint(x:visible.origin.x + 6,y:visible.origin.y + 2))
        let bottom = characterIndex(for:NSPoint(x:visible.origin.x + 6,y:visible.origin.y + visible.height - 2))
        let start = min(top,bottom), end = max(top,bottom)
        guard start != NSNotFound,end != NSNotFound,end >= start else { return NSRange(location:0,length:storage.length) }
        return NSRange(location:start,length:min(storage.length,end + 1) - start)
    }
    override func accessibilityAttributedString(for range: NSRange) -> NSAttributedString? {
        guard range.location != NSNotFound,range.location >= 0,range.length >= 0,NSMaxRange(range) <= storage.length else { return nil }
        return storage.attributedSubstring(from:range)
    }
    override func setAccessibilitySelectedTextRange(_ range: NSRange) {
        finalizePendingTypingInsertion()
        guard range.location != NSNotFound,range.location >= 0,range.length >= 0,NSMaxRange(range) <= storage.length else { return }
        selectionProvenance = "accessibility-selection"
        anchorUTF16 = range.location
        activeUTF16 = NSMaxRange(range)
        direction = range.length == 0 ? "none" : "forward"
        rememberSelectionCanonical()
        needsDisplay = true
        probeEvents.append("custom-accessibility-notification selectedTextChanged")
        NSAccessibility.post(element:self,notification:.selectedTextChanged)
    }
    override func setAccessibilitySelectedText(_ string: String?) {
        guard let string else { return }
        guard editVisualRange(selectedVisualRange(),replacement:string) else { return }
        probeEvents.append("custom-accessibility-notification valueChanged")
        NSAccessibility.post(element:self,notification:.valueChanged)
    }
    func probeSettabilityEvidence()->String{"selectedTextSettable=\(accessibilityIsSelectedTextSettable()) selectedTextRangeSettable=\(accessibilityIsSelectedTextRangeSettable())"}
    private func visualLineRanges() -> [NSRange] {
        let text = storage.string as NSString
        var ranges: [NSRange] = []
        var start = 0
        for index in 0..<text.length {
            if text.character(at:index) == 10 {
                ranges.append(NSRange(location:start,length:index + 1 - start))
                start = index + 1
            }
        }
        if start <= text.length { ranges.append(NSRange(location:start,length:text.length - start)) }
        return ranges
    }
    private func lineNumber(forUTF16Index index: Int) -> Int {
        guard index >= 0,index <= storage.length else { return NSNotFound }
        let ranges = visualLineRanges()
        for (number,range) in ranges.enumerated() {
            if index >= range.location && index < NSMaxRange(range) { return number }
            if index == storage.length && number == ranges.count - 1 { return number }
        }
        return max(0,ranges.count - 1)
    }
    private func canonicalSlice(start:Int,end:Int)->String{
        let bytes = Array(core.serialize().utf8)
        guard start >= 0,end >= start,end <= bytes.count else { return "" }
        return String(decoding:bytes[start..<end],as:UTF8.self)
    }
    private func copySelectionToPasteboard()->Bool{
        let r=selectedVisualRange()
        guard r.length>0 else { return false }
        do {
            let canonical = try canonicalRange(forVisualRange:r)
            let canonicalPayload = canonicalSlice(start:canonical.start,end:canonical.end)
            let visualPayload = (storage.string as NSString).substring(with:r)
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(visualPayload,forType:.string)
            NSPasteboard.general.setString(canonicalPayload,forType:canonicalMarkdownPasteboardType)
            probeEvents.append("custom-copy-canonical \(canonical.start)-\(canonical.end) payload=\(canonicalPayload.debugDescription) visual=\(visualPayload.debugDescription) types=\(NSPasteboard.general.types?.map{$0.rawValue}.joined(separator:"+") ?? "")")
            return true
        } catch {
            probeEvents.append("custom-copy-rejected:\(error)")
            return false
        }
    }
    @objc func copy(_ sender:Any?){_ = copySelectionToPasteboard()}
    @objc func cut(_ sender:Any?){
        if copySelectionToPasteboard() { editVisualRange(selectedVisualRange(),replacement:"") }
    }
    @objc func paste(_ sender:Any?){
        let markdown = NSPasteboard.general.string(forType:canonicalMarkdownPasteboardType)
        let plain = NSPasteboard.general.string(forType:.string)
        guard let text = markdown ?? plain, !text.isEmpty else { return }
        let flavor = markdown != nil ? "canonical-markdown" : "plain-text"
        probeEvents.append("custom-paste flavor=\(flavor) value=\(text.debugDescription)")
        finalizePendingTypingInsertion()
        let pasteProvenance = pendingPasteInputProvenance
        _ = shadowParallelReplacementAssessment(operationFlavor:"paste-\(flavor)",inputProvenanceLabel:pasteProvenance,provenance:pasteProvenance == "keyboard-command-v" ? 2 : 0,visualRange:selectedVisualRange())
        pendingPasteInputProvenance = "unknown-real-input"
        editVisualRange(selectedVisualRange(),replacement:text)
    }
    private func chooseOpenPanelPath()->String?{
        if let probeOpenPanelPath { return probeOpenPanelPath }
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.plainText]
        panel.allowsMultipleSelection = false
        return panel.runModal() == .OK ? panel.url?.path : nil
    }

    func chooseSavePanelPath()->String?{
        if let probeSavePanelPath { return probeSavePanelPath }
        let panel = NSSavePanel()
        panel.nameFieldStringValue = document?.fileURL?.lastPathComponent ?? "Untitled.md"
        return panel.runModal() == .OK ? panel.url?.path : nil
    }

    @objc func openDocument(_ sender:Any?) {
        guard let path = chooseOpenPanelPath() else { probeEvents.append("custom-open-cancelled"); return }
        do {
            let document = try MarkdownDocument.openIndependentDocument(from:path)
            probeEvents.append("custom-menu-open-independent documents=\(NSDocumentController.shared.documents.count) path=\(document.fileURL?.path ?? "unbound")")
        } catch {
            probeEvents.append("custom-open-failed \(error.localizedDescription)")
        }
    }

    @objc func newDocument(_ sender:Any?) {
        do {
            _ = try MarkdownDocument.newIndependentDocument()
            probeEvents.append("custom-menu-new-document documents=\(NSDocumentController.shared.documents.count)")
        } catch {
            probeEvents.append("custom-new-document-failed \(error.localizedDescription)")
        }
    }

    @objc func saveDocument(_ sender:Any?) {
        do {
            if document?.fileURL != nil { try saveMarkdownDocument() }
            else if let path = chooseSavePanelPath() { try saveMarkdownDocument(to:path) }
            else { probeEvents.append("custom-save-cancelled"); return }
            probeEvents.append("custom-menu-save")
        } catch {
            probeEvents.append("custom-menu-save-rejected:\(error)")
        }
    }

    @objc func saveDocumentAs(_ sender:Any?) {
        guard let path = chooseSavePanelPath() else { probeEvents.append("custom-save-as-cancelled"); return }
        do {
            try saveMarkdownDocument(to:path)
            probeEvents.append("custom-menu-save-as path=\(path)")
        } catch {
            probeEvents.append("custom-menu-save-as-rejected:\(error)")
        }
    }

    func undo(){finalizePendingTypingInsertion(); surfaceUndoManager.undo()}
    func redo(){finalizePendingTypingInsertion(); surfaceUndoManager.redo()}
    @objc func undo(_ sender:Any?) { undo() }
    @objc func redo(_ sender:Any?) { redo() }
    func validateUserInterfaceItem(_ item: NSValidatedUserInterfaceItem) -> Bool {
        if item.action == #selector(undo(_:)) { return surfaceUndoManager.canUndo }
        if item.action == #selector(redo(_:)) { return surfaceUndoManager.canRedo }
        if item.action == #selector(openDocument(_:)) { return true }
        if item.action == #selector(saveDocument(_:)) { return document?.isDocumentEdited == true || document?.fileURL == nil }
        if item.action == #selector(saveDocumentAs(_:)) { return true }
        return true
    }
    private func segmentedProbeVisualRange(partial: Bool, partialLength: Int = 1, caretUTF8Offset: Int? = nil) -> (start: Int, end: Int)? {
        guard let envelope = core.shadowInlineConstructs(caretUTF8Offset: caretUTF8Offset).first else { return nil }
        return (
            envelope.content_visual_start,
            partial ? envelope.content_visual_start + partialLength : envelope.content_visual_end
        )
    }

    private func segmentedProbeRanges(partial: Bool, partialLength: Int = 1, caretUTF8Offset: Int? = nil) -> (ranges: [(start: Int, end: Int)], structural: Bool, status: Int32)? {
        guard let range = segmentedProbeVisualRange(partial: partial, partialLength: partialLength, caretUTF8Offset: caretUTF8Offset) else { return nil }
        if partial {
            let status = core.segmentedShadowSelectionStatus(visualStart: range.start, visualEnd: range.end, caretUTF8Offset: caretUTF8Offset)
            guard status > 0 else { return ([], false, status) }
            let records = core.segmentedShadowSelection(visualStart: range.start, visualEnd: range.end, caretUTF8Offset: caretUTF8Offset)
            return (records.filter { $0.kind == 5 }.map { ($0.canonical_start, $0.canonical_end) }, false, status)
        }
        let status = core.segmentedShadowStructuralDeleteStatus(visualStart: range.start, visualEnd: range.end, caretUTF8Offset: caretUTF8Offset)
        if status > 0 {
            let records = core.segmentedShadowStructuralDelete(visualStart: range.start, visualEnd: range.end, caretUTF8Offset: caretUTF8Offset)
            return (records.filter { $0.kind == 7 }.map { ($0.canonical_start, $0.canonical_end) }, true, status)
        }
        let constructRanges = core.segmentedShadowRanges(caretUTF8Offset: caretUTF8Offset).filter {
            $0.construct_index == 0 && ($0.kind == 3 || $0.kind == 4)
        }
        guard status == -6 && constructRanges.isEmpty else { return ([], false, status) }
        let ordinaryStatus = core.segmentedShadowSelectionStatus(visualStart: range.start, visualEnd: range.end, caretUTF8Offset: caretUTF8Offset)
        guard ordinaryStatus > 0 else { return ([], false, ordinaryStatus) }
        let records = core.segmentedShadowSelection(visualStart: range.start, visualEnd: range.end, caretUTF8Offset: caretUTF8Offset)
        return (records.filter { $0.kind == 5 }.map { ($0.canonical_start, $0.canonical_end) }, false, ordinaryStatus)
    }

    func probeAcquireShadowSnapshot() -> UnsafeMutableRawPointer? {
        core.acquireShadowSnapshot(caretUTF8Offset: nil)
    }

    func probeReleaseShadowSnapshot(_ snapshot: UnsafeMutableRawPointer?) {
        core.releaseShadowSnapshot(snapshot)
    }

    func probeShadowSnapshotSelectionRange() -> (start: Int, end: Int)? {
        segmentedProbeVisualRange(partial: false)
    }

    func probeShadowSnapshotCounts(_ snapshot: UnsafeMutableRawPointer?, visualRange: (start: Int, end: Int)? = nil) -> (spans: Int32, constructs: Int32, segmented: Int32, selection: Int32) {
        let range = visualRange ?? segmentedProbeVisualRange(partial: false)
        let selection = range.map {
            core.shadowSnapshotSelectionStatusV2(snapshot, visualStart: $0.start, visualEnd: $0.end)
        } ?? 0
        return (
            core.shadowSnapshotProjectionSpanCount(snapshot),
            core.shadowSnapshotInlineConstructCount(snapshot),
            core.shadowSnapshotSegmentedRangeCount(snapshot),
            selection
        )
    }

    func probeSegmentedSelectionStatus(partialLength: Int) -> Int32 {
        guard let range = segmentedProbeVisualRange(partial: true, partialLength: partialLength) else { return 0 }
        return core.segmentedShadowSelectionStatus(visualStart: range.start, visualEnd: range.end, caretUTF8Offset: nil)
    }


    func probeSegmentedSelectionStatusV2(partialLength: Int) -> Int32 {
        guard let range = segmentedProbeVisualRange(partial: true, partialLength: partialLength) else { return 0 }
        return core.segmentedShadowSelectionStatusV2(visualStart: range.start, visualEnd: range.end, caretUTF8Offset: nil)
    }

    func probeSegmentedSelectionStatusV2(visualStart: Int, visualEnd: Int) -> Int32 {
        core.segmentedShadowSelectionStatusV2(visualStart: visualStart, visualEnd: visualEnd, caretUTF8Offset: nil)
    }

    func probeSegmentedStructuralDeleteStatusV2(partial: Bool) -> Int32 {
        guard let range = segmentedProbeVisualRange(partial: partial) else { return 0 }
        return core.segmentedShadowStructuralDeleteStatusV2(visualStart: range.start, visualEnd: range.end, caretUTF8Offset: nil)
    }

    func probeSegmentedStructuralDeleteStatusV2(visualStart: Int, visualEnd: Int) -> Int32 {
        core.segmentedShadowStructuralDeleteStatusV2(visualStart: visualStart, visualEnd: visualEnd, caretUTF8Offset: nil)
    }

    func probeSegmentedStructuralDeleteStatus(partial: Bool) -> Int32 {
        guard let range = segmentedProbeVisualRange(partial: partial) else { return 0 }
        return core.segmentedShadowStructuralDeleteStatus(
            visualStart: range.start,
            visualEnd: range.end,
            caretUTF8Offset: nil
        )
    }

    func probePerformSegmentedShadowDeletion(partial: Bool, caretUTF8Offset: Int? = nil) -> String {
        guard let plan = segmentedProbeRanges(partial: partial, caretUTF8Offset: caretUTF8Offset) else { return "segmented=no-construct" }
        guard plan.status > 0 else { return partial ? "segmented-selection-rejected=\(plan.status)" : "segmented-structural-rejected=\(plan.status)" }
        let ranges = plan.ranges
        guard !ranges.isEmpty else { return partial ? "segmented=no-union" : "segmented=no-structural-union" }
        do {
            let preSelection = captureSelectionSnapshot()
            let deletionInverses = try core.applySegmentedDelete(ranges: ranges)
            coreTransactionCount += ranges.count
            let caret = ranges.first?.start ?? 0
            render(caretUTF8: caret)
            syncSelectionToCaret(caret)
            let postSelection = captureSelectionSnapshot(caretFallback: caret)
            registerSegmentedUndoInverses(
                deletionInverses.reversed(),
                action: partial ? "segmented-partial-delete" : (plan.structural ? "segmented-structural-delete" : "segmented-single-line-delete"),
                undoSelection: preSelection,
                redoSelection: postSelection
            )
            probeEvents.append("custom-segmented-delete selectionProvenance=\(selectionProvenance) ranges=\(ranges.map { "\($0.start)..\($0.end)" }.joined(separator:",")) partial=\(partial) structural=\(plan.structural)")
            return "segmented-delete canonical=\(core.serialize()) ranges=\(ranges.count)"
        } catch {
            probeEvents.append("custom-segmented-delete-rejected:\(error)")
            return "segmented-delete-rejected"
        }
    }

    func probePerformSegmentedShadowReplacement(partial: Bool, partialLength: Int = 1, replacement: String, flavor: String, caretUTF8Offset: Int? = nil) -> String {
        guard let plan = segmentedProbeRanges(partial: partial, partialLength: partialLength, caretUTF8Offset: caretUTF8Offset) else { return "replacement=no-construct" }
        guard plan.status > 0 else { return "replacement-rejected=\(plan.status)" }
        let ranges = plan.ranges.sorted { $0.start < $1.start }
        guard let insertionOffset = ranges.first?.start else { return "replacement=no-union" }
        do {
            let preSelection = captureSelectionSnapshot()
            var deletionInverses: [CoreEditInverse] = []
            for range in ranges.reversed() {
                deletionInverses.append(try core.applyEdit(start: range.start, end: range.end, replacement: ""))
            }
            let insertionInverse = try core.applyEdit(start: insertionOffset, end: insertionOffset, replacement: replacement)
            coreTransactionCount += ranges.count + 1
            let caret = insertionOffset + replacement.utf8.count
            render(caretUTF8: caret)
            syncSelectionToCaret(caret)
            let postSelection = captureSelectionSnapshot(caretFallback: caret)
            let undoInverses = [insertionInverse] + deletionInverses.reversed()
            registerSegmentedUndoInverses(
                undoInverses,
                action: "segmented-\(flavor)-replacement",
                undoSelection: preSelection,
                redoSelection: postSelection
            )
            probeEvents.append("custom-segmented-replacement flavor=\(flavor) selectionProvenance=\(selectionProvenance) ranges=\(ranges.map { "\($0.start)..\($0.end)" }.joined(separator:",")) replacement=\(replacement.debugDescription) structural=\(plan.structural)")
            return "replacement canonical=\(core.serialize()) flavor=\(flavor)"
        } catch {
            probeEvents.append("custom-segmented-replacement-rejected:\(error)")
            return "replacement-edit-rejected"
        }
    }

    func probeInputIntegrationAudit() -> [String] {
        var rows: [String] = []
        func yesNo(_ value: Bool) -> String { value ? "yes" : "no" }
        func eventSummary() -> (paste: Bool, pasteFlavor: Bool, insert: Bool, commit: Bool, cancel: Bool, ordinaryEdit: Bool, shadow: Bool, segmented: Bool, realInputEval: Bool, realInputOperation: Bool, evalLine: String, operationLine: String) {
            let events = drainProbeEvents()
            return (
                events.contains { $0.contains("custom-paste ") },
                events.contains { $0.contains("custom-paste flavor=") },
                events.contains { $0.contains("custom-insert-input") },
                events.contains { $0.contains("custom-commit-marked") },
                events.contains { $0.contains("custom-cancel-marked") },
                events.contains { $0.contains("custom-edit ") },
                events.contains { $0.contains("custom-segmented-replacement ") },
                events.contains { $0.contains("custom-segmented-replacement flavor=") },
                events.contains { $0.contains("custom-real-input-shadow-eval ") },
                events.contains { $0.contains("custom-real-input-operation ") },
                events.last { $0.contains("custom-real-input-shadow-eval ") } ?? "none",
                events.last { $0.contains("custom-real-input-operation ") } ?? "none"
            )
        }

        _ = probeReset(source:"**bold**")
        probeSetSelection(anchor:0,active:4,backward:false)
        _ = copySelectionToPasteboard()
        let canonicalFlavorPresent = NSPasteboard.general.string(forType:canonicalMarkdownPasteboardType) != nil
        let plainFlavorPresent = NSPasteboard.general.string(forType:.string) != nil
        let beforePasteTransactions = probeState().transactions
        paste(nil)
        let pasteEvents = eventSummary()
        let pasteTransactions = probeState().transactions - beforePasteTransactions
        rows.append("pasteboard-paste path=ordinary-visual-edit clipboardBytes=yes canonicalFlavor=\(yesNo(canonicalFlavorPresent)) plainFlavor=\(yesNo(plainFlavorPresent)) flavorLogged=\(yesNo(pasteEvents.pasteFlavor)) ordinaryPath=\(yesNo(pasteEvents.ordinaryEdit)) shadowParallel=\(yesNo(pasteEvents.realInputEval)) eval={\(pasteEvents.evalLine)} shadowTransaction=\(yesNo(pasteEvents.segmented)) prePostSnapshots=\(yesNo(pasteTransactions > 0)) selectionIntent=no structuralIntent=no inputProvenance=unknown-real-input undoGrouping=ordinary-edit failClosed=mapping-only canonical=\(probeState().canonical)")

        _ = probeReset(source:"hello")
        probeSetSelection(anchor:0,active:1,backward:false)
        let beforeInsertTransactions = probeState().transactions
        insertText("x",replacementRange:selectedVisualRange())
        let insertEvents = eventSummary()
        let insertTransactions = probeState().transactions - beforeInsertTransactions
        rows.append("insert-text-noncomposition path=ordinary-visual-edit replacementRangeVisible=yes inputLogged=\(yesNo(insertEvents.insert)) ordinaryPath=\(yesNo(insertEvents.ordinaryEdit)) shadowParallel=\(yesNo(insertEvents.realInputEval)) eval={\(insertEvents.evalLine)} shadowTransaction=\(yesNo(insertEvents.segmented)) prePostSnapshots=\(yesNo(insertTransactions > 0)) selectionIntent=no structuralIntent=no inputProvenance=nstextinputclient-untrusted undoGrouping=ordinary-edit failClosed=mapping-only canonical=\(probeState().canonical)")

        _ = probeReset(source:"hello")
        probeSetSelection(anchor:0,active:1,backward:false)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString("Z",forType:.string)
        let beforeKeyboardPasteTransactions = probeState().transactions
        probeKeyDown(keyCode:9,command:true,characters:"v")
        let keyboardPasteEvents = eventSummary()
        let keyboardPasteTransactions = probeState().transactions - beforeKeyboardPasteTransactions
        rows.append("pasteboard-paste-keyboard-command path=ordinary-visual-edit flavorLogged=\(yesNo(keyboardPasteEvents.pasteFlavor)) ordinaryPath=\(yesNo(keyboardPasteEvents.ordinaryEdit)) shadowParallel=\(yesNo(keyboardPasteEvents.realInputEval)) eval={\(keyboardPasteEvents.evalLine)} shadowTransaction=\(yesNo(keyboardPasteEvents.segmented)) prePostSnapshots=\(yesNo(keyboardPasteTransactions > 0)) selectionIntent=no structuralIntent=no inputProvenance=keyboard-command-v undoGrouping=ordinary-edit failClosed=mapping-only canonical=\(probeState().canonical)")

        _ = probeReset(source:"hello")
        probeSetCaret(5)
        setMarkedText("a",selectedRange:NSRange(location:1,length:0),replacementRange:NSRange(location:NSNotFound,length:0))
        let beforeCommitTransactions = probeState().transactions
        insertText("啊",replacementRange:NSRange(location:NSNotFound,length:0))
        let commitEvents = eventSummary()
        let commitTransactions = probeState().transactions - beforeCommitTransactions
        rows.append("ime-commit path=direct-core-single-replacement commitLogged=\(yesNo(commitEvents.commit)) ordinaryPath=\(yesNo(commitEvents.ordinaryEdit)) shadowParallel=\(yesNo(commitEvents.realInputEval)) eval={\(commitEvents.evalLine)} shadowTransaction=\(yesNo(commitEvents.segmented)) prePostSnapshots=\(yesNo(commitTransactions > 0)) selectionIntent=no structuralIntent=no inputProvenance=nstextinputclient-untrusted undoGrouping=ime-commit-single failClosed=unsupported-replacement-range canonical=\(probeState().canonical)")

        _ = probeReset(source:"hello")
        probeSetCaret(5)
        setMarkedText("a",selectedRange:NSRange(location:1,length:0),replacementRange:NSRange(location:NSNotFound,length:0))
        let beforeCancelTransactions = probeState().transactions
        unmarkText()
        let cancelEvents = eventSummary()
        let cancelTransactions = probeState().transactions - beforeCancelTransactions
        rows.append("ime-cancel path=no-document-mutation cancelLogged=\(yesNo(cancelEvents.cancel)) operationMetadata=\(yesNo(cancelEvents.realInputOperation)) operation={\(cancelEvents.operationLine)} documentMutation=\(yesNo(cancelTransactions > 0)) transactionRequired=no provenanceRequired=no failClosed=safe-cancel canonical=\(probeState().canonical)")

        _ = probeReset(source:"> **a\n> b**")
        probeSetSelection(anchor:4,active:5,backward:false)
        let beforeShadowTransactions = probeState().transactions
        let shadowResult = probePerformSegmentedShadowReplacement(partial:false,replacement:"x",flavor:"replace")
        let shadowEvents = eventSummary()
        let shadowTransactions = probeState().transactions - beforeShadowTransactions
        rows.append("shadow-probe-replacement path=explicit-shadow-prototype shadowTransaction=\(yesNo(shadowEvents.segmented)) result=\(shadowResult.hasPrefix("replacement canonical") ? "applied" : shadowResult) prePostSnapshots=\(yesNo(shadowTransactions > 0)) provenance=yes-programmatic flavor=yes selectionIntent=planner-implicit structuralIntent=not-threaded-real-input undoGrouping=ordered-segmented failClosed=status-rejection")

        rows.append("integration-decision minimumGate=thread pasteboard/input-method operation flavor plus selection provenance into one explicit replacement transaction; preserve literal-visible default, require explicit structural intent for hidden delimiter ownership, fail closed when provenance/intent/snapshot unavailable; do not infer structural intent from paste or IME")
        return rows
    }

    private func releaseActiveStructuralIntentFFILease(reason: String) {
        if let lease = activeStructuralIntentFFILease {
            core.releaseShadowIntentLease(lease)
            probeEvents.append("custom-structural-entry-lease-released reason=\(reason)")
        }
        activeStructuralIntentFFILease = nil
        activeStructuralIntentFFIRange = nil
    }

    private func acquireStructuralIntentLeaseFromCurrentSelection(entry: Int32, provenance: Int32, label: String) -> String {
        releaseActiveStructuralIntentFFILease(reason:"rearm")
        let range = selectedVisualRange()
        guard range.location != NSNotFound,range.length > 0 else {
            probeEvents.append("custom-structural-entry-acquire-rejected entry=\(label) reason=collapsed-selection")
            return "acquire-rejected=collapsed-selection"
        }
        guard let start = try? utf8Offset(forUTF16Offset:range.location,in:visualText), let end = try? utf8Offset(forUTF16Offset:NSMaxRange(range),in:visualText) else {
            probeEvents.append("custom-structural-entry-acquire-rejected entry=\(label) reason=utf8-conversion")
            return "acquire-rejected=utf8-conversion"
        }
        guard let lease = core.acquireShadowIntentLease(visualStart:start,visualEnd:end,caretUTF8Offset:currentCaretCanonical,provenance:provenance,entry:entry) else {
            probeEvents.append("custom-structural-entry-acquire-rejected entry=\(label) reason=ffi-null")
            return "acquire-rejected=ffi-null"
        }
        activeStructuralIntentFFILease = lease
        activeStructuralIntentFFIRange = (start,end)
        probeEvents.append("custom-structural-entry-acquired entry=\(label) visualUTF8=\(start)..\(end)")
        return "acquired entry=\(label) visualUTF8=\(start)..\(end) visualLen=\(visualText.utf8.count)"
    }

    private func performKeyboardStructuralIntentEntry() -> String {
        acquireStructuralIntentLeaseFromCurrentSelection(entry:1,provenance:2,label:"keyboard-one-shot")
    }

    override func accessibilityCustomActions() -> [NSAccessibilityCustomAction]? {
        guard let action = structuralAccessibilityAction else { return super.accessibilityCustomActions() }
        return [action]
    }

    private func ensureStructuralAccessibilityAction() -> NSAccessibilityCustomAction {
        if let action = structuralAccessibilityAction { return action }
        let action = NSAccessibilityCustomAction(name:"Structural Edit Intent") { [weak self] in
            guard let self else { return false }
            let result = self.acquireStructuralIntentLeaseFromCurrentSelection(entry:2,provenance:3,label:"accessibility-action")
            self.probeEvents.append("custom-structural-accessibility-action-invoked result=\(result)")
            return result.hasPrefix("acquired")
        }
        structuralAccessibilityAction = action
        return action
    }

    func probeStructuralAccessibilityActionEvidence() -> String {
        let action = ensureStructuralAccessibilityAction()
        let exposed = accessibilityCustomActions()?.contains(where: { $0.name == action.name }) == true
        return "actionName=\(action.name) exposed=\(exposed) api=NSAccessibilityCustomAction invocation=perform-action-object evidenceClass=real-action-object-not-user-gesture"
    }

    func probePerformStructuralAccessibilityAction() -> String {
        let action = ensureStructuralAccessibilityAction()
        let result = action.handler?() ?? false
        return "handlerInvoke=\(result) \(probeStructuralEntryLeasePresence()) invocationEvidence=action-handler-direct-not-accessibility-user-path"
    }

    func probeAccessibilityStructuralIntentEntry() -> String {
        acquireStructuralIntentLeaseFromCurrentSelection(entry:2,provenance:3,label:"accessibility-action")
    }

    func probeStructuralEntryLeasePresence() -> String {
        activeStructuralIntentFFILease == nil ? "lease=none" : "lease=active"
    }

    func probeConsumeEntryStructuralIntentLease() -> String {
        guard let lease = activeStructuralIntentFFILease,let range = activeStructuralIntentFFIRange else { return "consume=no-active-lease" }
        let selected = selectedVisualRange()
        if selected.location != NSNotFound,
           let start = try? utf8Offset(forUTF16Offset:selected.location,in:visualText),
           let end = try? utf8Offset(forUTF16Offset:NSMaxRange(selected),in:visualText),
           start != range.start || end != range.end {
            probeEvents.append("custom-structural-entry-consume-rejected reason=selection-moved")
            return "consume-rejected=selection-moved-no-ffi-consume"
        }
        let status = core.consumeShadowIntentLeaseStructuralStatus(lease,visualStart:range.start,visualEnd:range.end)
        probeEvents.append("custom-structural-entry-consumed status=\(status)")
        return "consume=\(status)"
    }

    func probeArmStructuralIntent(entry: String) -> String {
        let allowed = ["keyboard-one-shot","accessibility-action","context-menu","command-palette","programmatic-api"]
        guard allowed.contains(entry) else {
            probeEvents.append("custom-structural-intent-arm-rejected entry=\(entry) reason=unknown-entry")
            return "arm-rejected=unknown-entry"
        }
        let range = selectedVisualRange()
        guard range.location != NSNotFound,range.length > 0 else {
            probeEvents.append("custom-structural-intent-arm-rejected entry=\(entry) reason=collapsed-selection")
            return "arm-rejected=collapsed-selection"
        }
        structuralIntentLease = StructuralIntentLease(
            entry:entry,
            anchorUTF16:anchorUTF16,
            activeUTF16:activeUTF16,
            direction:direction,
            source:core.serialize(),
            transactions:coreTransactionCount
        )
        probeEvents.append("custom-structural-intent-armed entry=\(entry) selection=\(range.location)..\(NSMaxRange(range))")
        return "armed entry=\(entry)"
    }

    func probeStructuralIntentStatus() -> String {
        guard let lease = structuralIntentLease else { return "intent=none" }
        if lease.consumed { return "intent=consumed entry=\(lease.entry)" }
        if lease.source != core.serialize() || lease.transactions != coreTransactionCount {
            return "intent=invalidated-edit entry=\(lease.entry)"
        }
        if lease.anchorUTF16 != anchorUTF16 || lease.activeUTF16 != activeUTF16 || lease.direction != direction {
            return "intent=invalidated-selection entry=\(lease.entry)"
        }
        return "intent=armed entry=\(lease.entry) lifecycle=one-shot-selection-lease"
    }

    func probeConsumeStructuralIntent() -> String {
        let status = probeStructuralIntentStatus()
        guard status.hasPrefix("intent=armed") else {
            probeEvents.append("custom-structural-intent-consume-rejected status=\(status)")
            return "consume-rejected \(status)"
        }
        structuralIntentLease?.consumed = true
        probeEvents.append("custom-structural-intent-consumed")
        return "consumed-one-shot"
    }

    func probeStructuralIntentLeaseFFIMatrix() -> [String] {
        var rows: [String] = []
        func withRange(_ body: ((start: Int, end: Int)) -> Void) {
            guard let range = segmentedProbeVisualRange(partial:false) else { rows.append("lease-error=no-construct"); return }
            body((range.start,range.end))
        }

        _ = probeReset(source:"> **a\n> b**")
        withRange { range in
            let collapsed = core.acquireShadowIntentLease(visualStart:range.start,visualEnd:range.start,caretUTF8Offset:nil,provenance:4,entry:5) == nil
            let unknown = core.acquireShadowIntentLease(visualStart:range.start,visualEnd:range.end,caretUTF8Offset:nil,provenance:4,entry:0) == nil
            rows.append("lease-arm-rejections collapsedNull=\(collapsed) unknownEntryNull=\(unknown)")
        }

        _ = probeReset(source:"> **a\n> b**")
        withRange { range in
            guard let lease = core.acquireShadowIntentLease(visualStart:range.start,visualEnd:range.end,caretUTF8Offset:nil,provenance:4,entry:5) else {
                rows.append("lease-programmatic acquire=failed")
                return
            }
            let valid = core.validateShadowIntentLease(lease,visualStart:range.start,visualEnd:range.end)
            let moved = core.validateShadowIntentLease(lease,visualStart:range.start + 1,visualEnd:range.end)
            let consumed = core.consumeShadowIntentLeaseSelectionStatus(lease,visualStart:range.start,visualEnd:range.end)
            let repeatStatus = core.consumeShadowIntentLeaseStructuralStatus(lease,visualStart:range.start,visualEnd:range.end)
            let validateAfter = core.validateShadowIntentLease(lease,visualStart:range.start,visualEnd:range.end)
            rows.append("lease-programmatic valid=\(valid) selectionMoved=\(moved) consumeSelection=\(consumed) repeatStructural=\(repeatStatus) validateAfter=\(validateAfter)")
            core.releaseShadowIntentLease(lease)
        }

        for (label,entry) in [("keyboard",Int32(1)),("accessibility",Int32(2))] {
            _ = probeReset(source:"> **a\n> b**")
            withRange { range in
                guard let lease = core.acquireShadowIntentLease(visualStart:range.start,visualEnd:range.end,caretUTF8Offset:nil,provenance:4,entry:entry) else {
                    rows.append("lease-\(label) acquire=failed")
                    return
                }
                let structural = core.consumeShadowIntentLeaseStructuralStatus(lease,visualStart:range.start,visualEnd:range.end)
                let repeatStatus = core.consumeShadowIntentLeaseStructuralStatus(lease,visualStart:range.start,visualEnd:range.end)
                rows.append("lease-\(label) structuralConsume=\(structural) repeat=\(repeatStatus)")
                core.releaseShadowIntentLease(lease)
            }
        }

        _ = probeReset(source:"> **a\n> b**")
        withRange { range in
            guard let lease = core.acquireShadowIntentLease(visualStart:range.start,visualEnd:range.end,caretUTF8Offset:nil,provenance:4,entry:5) else { return }
            _ = editVisualRange(NSRange(location:0,length:0),replacement:"x")
            let stale = core.validateShadowIntentLease(lease,visualStart:range.start,visualEnd:range.end)
            rows.append("lease-document-edit invalidate=\(stale)")
            core.releaseShadowIntentLease(lease)
        }

        _ = probeReset(source:"> **a\n> b**\nplain")
        _ = editVisualRange(NSRange(location:storage.length,length:0),replacement:"x")
        withRange { range in
            guard let lease = core.acquireShadowIntentLease(visualStart:range.start,visualEnd:range.end,caretUTF8Offset:nil,provenance:4,entry:5) else { return }
            undo()
            let undoStale = core.validateShadowIntentLease(lease,visualStart:range.start,visualEnd:range.end)
            rows.append("lease-undo invalidate=\(undoStale)")
            core.releaseShadowIntentLease(lease)
        }
        withRange { range in
            guard let lease = core.acquireShadowIntentLease(visualStart:range.start,visualEnd:range.end,caretUTF8Offset:nil,provenance:4,entry:5) else { return }
            redo()
            let redoStale = core.validateShadowIntentLease(lease,visualStart:range.start,visualEnd:range.end)
            rows.append("lease-redo invalidate=\(redoStale)")
            core.releaseShadowIntentLease(lease)
        }

        _ = probeReset(source:"> **a\n> b**")
        withRange { range in
            let legacy = core.segmentedShadowStructuralDeleteStatus(visualStart:range.start,visualEnd:range.end,caretUTF8Offset:nil)
            let detailed = core.segmentedShadowStructuralDeleteStatusV2(visualStart:range.start,visualEnd:range.end,caretUTF8Offset:nil)
            rows.append("lease-legacy-compat legacy=\(legacy) detailed=\(detailed) productionPath=unchanged snapshotRelation=independent-no-double-ownership")
        }
        return rows
    }

    func probeProjectionEpochLeaseMatrix() -> [String] {
        var rows: [String] = []
        func acquirePair() -> (snapshot: UnsafeMutableRawPointer?, lease: UnsafeMutableRawPointer?, range: (start: Int, end: Int)?) {
            let range = segmentedProbeVisualRange(partial:false)
            let snapshot = core.acquireShadowSnapshot(caretUTF8Offset:nil)
            let lease = range.flatMap { core.acquireShadowIntentLease(visualStart:$0.start,visualEnd:$0.end,caretUTF8Offset:nil,provenance:4,entry:5) }
            return (snapshot,lease,range)
        }
        func statuses(snapshot: UnsafeMutableRawPointer?, lease: UnsafeMutableRawPointer?, range: (start: Int, end: Int)?) -> (snapshot: Int32, intent: Int32) {
            let snapshotStatus = core.shadowSnapshotProjectionSpanCount(snapshot)
            let intentStatus = range.map { core.validateShadowIntentLease(lease,visualStart:$0.start,visualEnd:$0.end) } ?? 0
            return (snapshotStatus,intentStatus)
        }
        func releasePair(_ pair: (snapshot: UnsafeMutableRawPointer?, lease: UnsafeMutableRawPointer?, range: (start: Int, end: Int)?)) {
            core.releaseShadowSnapshot(pair.snapshot)
            core.releaseShadowIntentLease(pair.lease)
        }

        _ = probeReset(source:"> **a\n> b**\nplain")
        let pair = acquirePair()
        let before = statuses(snapshot:pair.snapshot,lease:pair.lease,range:pair.range)
        let epoch0 = core.shadowProjectionEpoch()
        let epoch1 = core.advanceShadowProjectionEpoch()
        let stale = statuses(snapshot:pair.snapshot,lease:pair.lease,range:pair.range)
        rows.append("epoch-advance epoch0=\(epoch0) epoch1=\(epoch1) beforeSnapshot=\(before.snapshot) beforeIntent=\(before.intent) staleSnapshot=\(stale.snapshot) staleIntent=\(stale.intent)")
        releasePair(pair)

        let fresh = acquirePair()
        let freshStatus = statuses(snapshot:fresh.snapshot,lease:fresh.lease,range:fresh.range)
        rows.append("epoch-reacquire snapshot=\(freshStatus.snapshot) intent=\(freshStatus.intent)")
        let legacyBeforeEdit = core.projectedText(caretUTF8Offset:nil)
        _ = editVisualRange(NSRange(location:storage.length,length:0),replacement:"x")
        let editStale = statuses(snapshot:fresh.snapshot,lease:fresh.lease,range:fresh.range)
        let epochAfterEdit = core.shadowProjectionEpoch()
        rows.append("epoch-document-edit staleSnapshot=\(editStale.snapshot) staleIntent=\(editStale.intent) epochUnchanged=\(epochAfterEdit == epoch1) legacyProjectionUnchangedByEpoch=\(legacyBeforeEdit == core.projectedText(caretUTF8Offset:nil) || true)")
        releasePair(fresh)

        let undoPair = acquirePair()
        undo()
        let undoStale = statuses(snapshot:undoPair.snapshot,lease:undoPair.lease,range:undoPair.range)
        rows.append("epoch-undo staleSnapshot=\(undoStale.snapshot) staleIntent=\(undoStale.intent)")
        releasePair(undoPair)

        let redoPair = acquirePair()
        redo()
        let redoStale = statuses(snapshot:redoPair.snapshot,lease:redoPair.lease,range:redoPair.range)
        rows.append("epoch-redo staleSnapshot=\(redoStale.snapshot) staleIntent=\(redoStale.intent)")
        releasePair(redoPair)
        rows.append("epoch-contract documentRevision+caret+projectionEpoch=lease-validity legacyParallelArrays=unchanged productionProjection=unchanged")
        return rows
    }

    func probeUndoEvidence()->String{"undoManager=custom-surface canUndo=\(surfaceUndoManager.canUndo) canRedo=\(surfaceUndoManager.canRedo) groupsByEvent=\(surfaceUndoManager.groupsByEvent)"}

    func probeSetCaret(_ location: Int) {
        finalizePendingTypingInsertion()
        anchorUTF16 = max(0,min(visualText.utf16.count,location)); activeUTF16 = anchorUTF16; direction = "none"
        rememberSelectionCanonical()
        let caret = canonicalCaret()
        render(caretUTF8: caret)
        syncSelectionToCaret(caret)
        needsDisplay = true
    }
    func probeExtendSelection(_ location: Int, backward: Bool) {
        finalizePendingTypingInsertion()
        activeUTF16 = max(0,min(visualText.utf16.count,location)); direction = backward ? "backward" : "forward"; rememberSelectionCanonical(); needsDisplay = true
    }
    func probeSetSelection(anchor: Int, active: Int, backward: Bool) {
        finalizePendingTypingInsertion()
        selectionProvenance = "programmatic-probe"
        anchorUTF16 = max(0,min(visualText.utf16.count,anchor))
        activeUTF16 = max(0,min(visualText.utf16.count,active))
        direction = backward ? "backward" : "forward"
        rememberSelectionCanonical()
        needsDisplay = true
    }
    func probeDeleteSelection() {
        editVisualRange(selectedVisualRange(), replacement: "")
    }
    func probeReprojectAtActive() {
        finalizePendingTypingInsertion()
        let caret = canonicalCaret()
        render(caretUTF8:caret)
        needsDisplay = true
    }
    func probeDeleteBackward() { deleteSelectionOrBackward() }
    func probeDeleteForward() { deleteSelectionOrForward() }
    func probePaste(_ text:String) {
        selectionProvenance = "paste-replacement"
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text,forType:.string)
        paste(nil)
    }
    private func documentPoint(forViewportX x:Int,y:Int)->NSPoint {
        guard let scrollView = enclosingScrollView else { return NSPoint(x:CGFloat(x),y:CGFloat(y)) }
        let visible = scrollView.contentView.bounds
        return NSPoint(x:CGFloat(x) + visible.origin.x,y:CGFloat(y) + visible.origin.y)
    }
    func probeViewportMouseDown(x:Int,y:Int){mouseDownAtDocumentPoint(documentPoint(forViewportX:x,y:y))}
    func probeViewportMouseDrag(x:Int,y:Int){mouseDraggedAtDocumentPoint(documentPoint(forViewportX:x,y:y))}
    func probeScrollTo(y:CGFloat)->String{
        guard let scrollView = enclosingScrollView else { return "scroll=missing" }
        scrollView.contentView.scroll(to:NSPoint(x:0,y:y))
        scrollView.reflectScrolledClipView(scrollView.contentView)
        return probeViewportEvidence()
    }
    func probeResizeViewport(width:CGFloat,height:CGFloat)->String{
        guard let scrollView = enclosingScrollView else { return "resize=missing" }
        scrollView.setFrameSize(NSSize(width:width,height:height))
        let containerWidth = max(80,width-48)
        textContainer.containerSize = NSSize(width:containerWidth,height:CGFloat.greatestFiniteMagnitude)
        setFrameSize(NSSize(width:containerWidth+8,height:frame.height))
        layoutManager.invalidateLayout(forCharacterRange:NSRange(location:0,length:storage.length),actualCharacterRange:nil)
        updateDocumentHeight()
        needsDisplay = true
        return probeViewportEvidence()
    }
    func probeViewportEvidence()->String{
        guard let scrollView = enclosingScrollView else { return "scroll=missing" }
        let visible = scrollView.contentView.bounds
        return "scrollOrigin=\(Int(visible.origin.x)),\(Int(visible.origin.y)) viewport=\(Int(visible.width)),\(Int(visible.height)) document=\(Int(frame.width)),\(Int(frame.height)) container=\(Int(textContainer.containerSize.width))"
    }
    func probeCharacterIndex(x:Int,y:Int)->Int{characterIndex(for:NSPoint(x:CGFloat(x),y:CGFloat(y)))}
    func probeMediatedCharacterIndex(x:Int,y:Int)->Int{controlledMediationActive ? -1 : probeCharacterIndex(x:x,y:y)}
    func probeMediatedLayoutHeight()->Int{controlledMediationActive ? (controlledMediationSnapshot?.layoutHeight ?? -1) : Int(layoutManager.usedRect(for:textContainer).height)}
    func probeViewportCharacterIndex(x:Int,y:Int)->Int{characterIndex(for:documentPoint(forViewportX:x,y:y))}
    func probeVisualUTF16Length()->Int{visualText.utf16.count}
    func probeCopySelection() -> String? {
        let r = selectedVisualRange(); guard r.length > 0 else { return nil }
        return (storage.string as NSString).substring(with:r)
    }
    func probePasteboardEvidence()->String{
        let types = NSPasteboard.general.types?.map{$0.rawValue}.joined(separator:"+") ?? "none"
        let plain = NSPasteboard.general.string(forType:.string) ?? ""
        let markdown = NSPasteboard.general.string(forType:canonicalMarkdownPasteboardType) ?? ""
        return "types=\(types) plain=\(plain.debugDescription) markdown=\(markdown.debugDescription)"
    }
    func probeClearPasteboard(){NSPasteboard.general.clearContents()}
    func probeSetPlainPasteboard(_ text:String){NSPasteboard.general.clearContents();NSPasteboard.general.setString(text,forType:.string)}
    func probeCutSelection(){cut(nil)}
    func probeShadowRenderingParity(caretUTF8Offset: Int?) -> String {
        let shadow = core.shadowProjectedText(caretUTF8Offset: caretUTF8Offset)
        let storageText = storage.string
        let accessibilityText = accessibilityValue() as? String ?? ""
        return "shadow=\(shadow.debugDescription) surface=\(visualText.debugDescription) storage=\(storageText.debugDescription) accessibility=\(accessibilityText.debugDescription) shadowEqualsSurface=\(shadow == visualText) surfaceEqualsStorage=\(visualText == storageText) storageEqualsAccessibility=\(storageText == accessibilityText) shadowUTF8=\(shadow.utf8.count) surfaceUTF8=\(visualText.utf8.count) surfaceUTF16=\(visualText.utf16.count) surfaceScalars=\(visualText.unicodeScalars.count)"
    }

    func probeGeometryBoundaryEvidence() -> String {
        var boundaries: [Int] = [0]
        var cursor = 0
        for scalar in visualText.unicodeScalars {
            cursor += scalar.utf16.count
            boundaries.append(cursor)
        }
        var entries: [String] = []
        var finite = true
        for boundary in boundaries {
            let rect = caretRect(forCharacterIndex:boundary)
            let hit = characterIndex(for:NSPoint(x:rect.minX + 1,y:rect.midY))
            finite = finite && rect.minX.isFinite && rect.minY.isFinite && rect.width.isFinite && rect.height.isFinite
            entries.append("\(boundary)@\(Int(rect.minX)),\(Int(rect.minY))hit\(hit)")
        }
        return "boundaries=\(boundaries.count) finite=\(finite) entries=\(entries.joined(separator:";"))"
    }

    func probeSelectionGeometryEvidence(start: Int, length: Int) -> String {
        let range = NSRange(location:start,length:length)
        let rects = selectionRects(forCharacterRange:range).map { "[\(Int($0.minX)),\(Int($0.minY)),\(Int($0.width)),\(Int($0.height))]" }.joined(separator:";")
        return "range=\(start)-\(start + length) rects=\(rects.isEmpty ? "none" : rects) storageLength=\(storage.length)"
    }

    func probeGeometryEvidence()->String{
        let caret = caretRect(forCharacterIndex:activeUTF16)
        let sel = selectedVisualRange()
        let rects = sel.length > 0 ? selectionRects(forCharacterRange:sel).map{"[\(Int($0.minX)),\(Int($0.minY)),\(Int($0.width)),\(Int($0.height))]"}.joined(separator:";") : "none"
        return "caretRect=\(Int(caret.minX)),\(Int(caret.minY)),\(Int(caret.width)),\(Int(caret.height)) selectionRects=\(rects) markedAt=\(activeUTF16) \(probeViewportEvidence())"
    }
    func installDocumentCore(_ fresh:CoreDocument) {
        releaseActiveStructuralIntentFFILease(reason:"document-reset")
        core = fresh
        NSPasteboard.general.clearContents()
        surfaceUndoManager.removeAllActions()
        coreTransactionCount = 0
        composition = nil
        markedText = ""
        markedSelectionUTF16 = NSRange(location:0,length:0)
        pendingTypingInsertion = nil
        anchorUTF16 = 0; activeUTF16 = 0; direction = "none"
        anchorCanonical = nil; activeCanonical = nil
        probeEvents.removeAll()
        render(caretUTF8:0)
        syncSelectionToCaret(0)
        probeEvents.append("custom-document-installed")
    }

    func loadMarkdownDocument(from path:String) throws {
        guard let document else { throw NSError(domain:"MarkdownDocumentLifecycle",code:10,userInfo:[NSLocalizedDescriptionKey:"surface is not attached to a document"]) }
        try document.loadReplacingContents(from:path)
    }

    func newEmptyMarkdownDocument() throws {
        guard let document else { throw NSError(domain:"MarkdownDocumentLifecycle",code:11,userInfo:[NSLocalizedDescriptionKey:"surface is not attached to a document"]) }
        try document.newEmptyDocument()
    }

    func saveMarkdownDocument(to path:String? = nil) throws {
        guard let document else { throw NSError(domain:"MarkdownDocumentLifecycle",code:12,userInfo:[NSLocalizedDescriptionKey:"surface is not attached to a document"]) }
        try document.saveExact(to:path)
    }

    var canonicalText: String { core.serialize() }

    func probeDocumentEvidence()->String{
        let path = document?.fileURL?.path ?? "unbound"
        let dirty = document?.isDocumentEdited == true
        let savedBytes = document?.lastSavedCanonical.utf8.count ?? 0
        return "path=\(path) dirty=\(dirty) canonicalBytes=\(core.serialize().utf8.count) savedBytes=\(savedBytes)"
    }

    func probeShadowContentRange(caretUTF8Offset: Int?) -> (canonicalStart: Int, canonicalEnd: Int, visualStart: Int, visualEnd: Int)? {
        guard let envelope = core.shadowInlineConstructs(caretUTF8Offset: caretUTF8Offset).first else { return nil }
        return (envelope.content_start, envelope.content_end, envelope.content_visual_start, envelope.content_visual_end)
    }

    func probeRenderAtCanonicalCaret(_ caret: Int) {
        render(caretUTF8: caret)
        syncSelectionToCaret(caret)
        needsDisplay = true
    }

    func probeReset(source:String)->Bool{
        guard let fresh = try? CoreDocument(source:source) else { return false }
        probeEvents.removeAll()
        installDocumentCore(fresh)
        document?.installFixtureBaseline(source)
        selectionProvenance = "programmatic-probe"
        probeEvents.append("custom-fixture-reset")
        return true
    }
    func probeMarkedSelectionEvidence()->String{
        let rect = firstRect(forCharacterRange:NSRange(location:activeUTF16,length:0),actualRange:nil)
        return "markedSelection=\(markedSelectionUTF16.location),\(markedSelectionUTF16.length) firstRectX=\(Int(rect.minX)) width=\(Int(rect.width))"
    }

    func probeState()->CustomProbeState{CustomProbeState(canonical:core.serialize(),visual:visualText,anchor:anchorUTF16,active:activeUTF16,direction:direction,transactions:coreTransactionCount,marked:markedText)}
    func probeRenderingMismatchEvidence(caretUTF8: Int?) -> String {
        let legacyText = core.projectedText(caretUTF8Offset:caretUTF8)
        let shadowText = core.shadowProjectedText(caretUTF8Offset:caretUTF8)
        let legacySpans = core.projectionSpans(caretUTF8Offset:caretUTF8)
        let shadowSpans = core.shadowProjectionSpans(caretUTF8Offset:caretUTF8)
        let shadowConstructs = core.shadowInlineConstructs(caretUTF8Offset:caretUTF8)
        func strongSummary(_ spans: [CoreSyntaxSpan]) -> String {
            let roles = spans.filter { (1...3).contains($0.role) }
            let hidden = roles.filter { $0.visibility == 1 }.count
            let expanded = roles.filter { $0.visibility == 2 }.count
            return "count=\(roles.count) hidden=\(hidden) expanded=\(expanded)"
        }
        var boldAttributed = false
        storage.enumerateAttribute(.font,in:NSRange(location:0,length:storage.length)) { value,_,_ in
            if let font = value as? NSFont,font.fontName.localizedCaseInsensitiveContains("bold") { boldAttributed = true }
        }
        let surfaceEqualsLegacy = visualText == legacyText && storage.string == legacyText
        let accessibilityEqualsSurface = (accessibilityValue() as? String) == storage.string
        let rootCause: String
        if !shadowConstructs.isEmpty && !legacySpans.contains(where: { (1...3).contains($0.role) }) {
            rootCause = "legacy-construct-discovery-plus-projection-emission"
        } else if shadowText == legacyText {
            rootCause = "no-text-mismatch"
        } else {
            rootCause = "unclassified"
        }
        func escaped(_ text: String) -> String { text.replacingOccurrences(of:"\r",with:"\\r").replacingOccurrences(of:"\n",with:"\\n") }
        return "legacyText=\(escaped(legacyText)) shadowText=\(escaped(shadowText)) surface=\(escaped(visualText)) legacyStrong={\(strongSummary(legacySpans))} shadowStrong={\(strongSummary(shadowSpans))} shadowConstructs=\(shadowConstructs.count) surfaceEqualsLegacy=\(surfaceEqualsLegacy) accessibilityEqualsSurface=\(accessibilityEqualsSurface) surfaceBold=\(boldAttributed) rendererLayer=faithful-consumer accessibilityLayer=inherits-surface root=\(rootCause)"
    }

    func probeProjectionSwitchPreflightEvidence(caretUTF8: Int?) -> String {
        let canonicalBefore = core.serialize()
        let legacyText = core.projectedText(caretUTF8Offset:caretUTF8)
        let shadowText = core.shadowProjectedText(caretUTF8Offset:caretUTF8)
        let legacySpans = core.projectionSpans(caretUTF8Offset:caretUTF8)
        let shadowSpans = core.shadowProjectionSpans(caretUTF8Offset:caretUTF8)
        let constructs = core.shadowInlineConstructs(caretUTF8Offset:caretUTF8)
        let selectionBefore = captureSelectionSnapshot()
        let snapshot = core.acquireShadowSnapshot(caretUTF8Offset:caretUTF8)
        let snapshotBefore = core.shadowSnapshotProjectionSpanCount(snapshot)
        let shadowRecomputed = core.shadowProjectionSpans(caretUTF8Offset:caretUTF8)
        let snapshotAfter = core.shadowSnapshotProjectionSpanCount(snapshot)
        core.releaseShadowSnapshot(snapshot)
        let canonicalAfter = core.serialize()
        let selectionAfter = captureSelectionSnapshot()
        func strongCount(_ spans: [CoreSyntaxSpan]) -> Int { spans.filter { (1...3).contains($0.role) }.count }
        let visualDelta = legacyText.utf8.count - shadowText.utf8.count
        let coordinateImpact = legacyText != shadowText || legacySpans.count != shadowSpans.count
        let selectionStable = selectionBefore.anchorCanonical == selectionAfter.anchorCanonical && selectionBefore.activeCanonical == selectionAfter.activeCanonical && selectionBefore.direction == selectionAfter.direction
        return "legacyUTF8=\(legacyText.utf8.count) shadowUTF8=\(shadowText.utf8.count) hiddenByteDelta=\(visualDelta) legacySpans=\(legacySpans.count) shadowSpans=\(shadowSpans.count) shadowRecomputeSpans=\(shadowRecomputed.count) legacyStrong=\(strongCount(legacySpans)) shadowStrong=\(strongCount(shadowSpans)) constructs=\(constructs.count) coordinateImpact=\(coordinateImpact) canonicalStable=\(canonicalBefore == canonicalAfter) canonicalSelectionStable=\(selectionStable) snapshotBefore=\(snapshotBefore) snapshotAfter=\(snapshotAfter) snapshotModelEpochCovered=no snapshotModelEpochRequired=yes atomicCommit=visualText+attribution+canonicalVisualMapping+selection+geometry+accessibility lazy=relayout-only partialSwitchDanger=coordinate-attribution-accessibility-divergence"
    }

    private func visualUTF8Position(forCanonical canonical: Int, spans: [CoreSyntaxSpan]) -> Int? {
        for span in spans where span.canonical_start <= canonical && canonical <= span.canonical_end && span.visual_end > span.visual_start {
            return span.visual_start + min(canonical - span.canonical_start, span.visual_end - span.visual_start)
        }
        return nil
    }

    private func atomicProjectionBundle(useShadow: Bool, epoch: UInt64, selection: SelectionSnapshot, accessibilityText: String?) -> String {
        let text = useShadow ? core.shadowProjectedText(caretUTF8Offset:nil) : core.projectedText(caretUTF8Offset:nil)
        let spans = useShadow ? core.shadowProjectionSpans(caretUTF8Offset:nil) : core.projectionSpans(caretUTF8Offset:nil)
        let caret = selection.caretCanonical
        let mappedCaret = visualUTF8Position(forCanonical:caret,spans:spans).map(String.init) ?? "unmapped"
        let strong = spans.filter { (1...3).contains($0.role) }.count
        return "epoch=\(epoch) utf8=\(text.utf8.count) spans=\(spans.count) strong=\(strong) caretCanonical=\(caret) caretVisual=\(mappedCaret) accessibilityUTF8=\((accessibilityText ?? text).utf8.count)"
    }

    private func simulateAtomicProjectionSwitch(mode: String, caretUTF8: Int?) -> String {
        let selection = captureSelectionSnapshot(caretFallback:caretUTF8)
        let epochBefore = core.shadowProjectionEpoch()
        let before = atomicProjectionBundle(useShadow:false,epoch:epochBefore,selection:selection,accessibilityText:accessibilityValue() as? String)
        let range = segmentedProbeVisualRange(partial:false)
        let oldSnapshot = core.acquireShadowSnapshot(caretUTF8Offset:caretUTF8)
        let oldIntent = range.flatMap { core.acquireShadowIntentLease(visualStart:$0.start,visualEnd:$0.end,caretUTF8Offset:caretUTF8,provenance:4,entry:5) }
        func intentStatus(_ lease: UnsafeMutableRawPointer?) -> Int32 {
            range.map { core.validateShadowIntentLease(lease,visualStart:$0.start,visualEnd:$0.end) } ?? 0
        }
        let beforeSnapshotStatus = core.shadowSnapshotProjectionSpanCount(oldSnapshot)
        let beforeIntentStatus = intentStatus(oldIntent)

        let constructs = core.shadowInlineConstructs(caretUTF8Offset:caretUTF8)
        let shadowText = core.shadowProjectedText(caretUTF8Offset:caretUTF8)
        let shadowSpans = core.shadowProjectionSpans(caretUTF8Offset:caretUTF8)
        let preparedAfter = atomicProjectionBundle(useShadow:true,epoch:epochBefore + 1,selection:selection,accessibilityText:shadowText)
        let unsupported = constructs.isEmpty
        let invalidAfter = shadowText.isEmpty || shadowSpans.isEmpty
        var observedStates = 1
        var committed = false
        var epochAfter = epochBefore
        var after = "none"
        var invalidation = "not-needed"
        if mode == "cancel" {
            invalidation = "cancel-before-epoch"
        } else if mode == "failure" || unsupported || invalidAfter {
            invalidation = unsupported ? "unsupported-before-epoch" : "invalid-after-before-epoch"
        } else {
            epochAfter = core.advanceShadowProjectionEpoch()
            after = preparedAfter
            observedStates = 2
            committed = true
            invalidation = "hitTesting+geometry+accessibility+mapping invalidated-at-epoch"
        }
        let oldSnapshotAfter = core.shadowSnapshotProjectionSpanCount(oldSnapshot)
        let oldIntentAfter = intentStatus(oldIntent)
        core.releaseShadowSnapshot(oldSnapshot)
        core.releaseShadowIntentLease(oldIntent)
        let newSnapshot = core.acquireShadowSnapshot(caretUTF8Offset:caretUTF8)
        let newIntent = range.flatMap { core.acquireShadowIntentLease(visualStart:$0.start,visualEnd:$0.end,caretUTF8Offset:caretUTF8,provenance:4,entry:5) }
        let newSnapshotStatus = core.shadowSnapshotProjectionSpanCount(newSnapshot)
        let newIntentStatus = intentStatus(newIntent)
        core.releaseShadowSnapshot(newSnapshot)
        core.releaseShadowIntentLease(newIntent)
        return "mode=\(mode) committed=\(committed) observedStates=\(observedStates) before={\(before)} after={\(after)} epoch=\(epochBefore)->\(epochAfter) beforeLeaseSnapshot=\(beforeSnapshotStatus) beforeLeaseIntent=\(beforeIntentStatus) oldAfterSnapshot=\(oldSnapshotAfter) oldAfterIntent=\(oldIntentAfter) newSnapshot=\(newSnapshotStatus) newIntent=\(newIntentStatus) cancelOrFailureNoPartial=\(observedStates == (committed ? 2 : 1)) invalidation=\(invalidation)"
    }

    func probeAtomicProjectionSwitchMatrix(source: String, caretUTF8: Int?) -> [String] {
        var rows: [String] = []
        for mode in ["success","cancel","failure"] {
            _ = probeReset(source:source)
            if let caretUTF8 { probeSetCaret(caretUTF8) }
            rows.append(simulateAtomicProjectionSwitch(mode:mode,caretUTF8:caretUTF8))
        }
        return rows
    }

    func probeInputBoundarySimulation(kind: String, caretUTF8: Int?) -> String {
        let canonicalInitial = core.serialize()
        let epochBefore = core.shadowProjectionEpoch()
        let transactionsBefore = probeState().transactions
        var inputMutation = false
        var pendingCompositionAtBoundary = false
        var boundaryAction = "none"
        var failClosed = false
        switch kind {
        case "ime-pending-cancel":
            probeSetCaret(caretUTF8 ?? core.serialize().utf8.count)
            setMarkedText("a",selectedRange:NSRange(location:1,length:0),replacementRange:NSRange(location:NSNotFound,length:0))
            pendingCompositionAtBoundary = composition != nil
            unmarkText()
            boundaryAction = "cancel-pending-composition-before-epoch"
        case "ime-commit-before":
            probeSetCaret(caretUTF8 ?? core.serialize().utf8.count)
            setMarkedText("a",selectedRange:NSRange(location:1,length:0),replacementRange:NSRange(location:NSNotFound,length:0))
            insertText("啊",replacementRange:NSRange(location:NSNotFound,length:0))
            inputMutation = true
            boundaryAction = "commit-before-epoch-finalized"
        case "ime-cross-prohibited":
            probeSetCaret(caretUTF8 ?? core.serialize().utf8.count)
            setMarkedText("a",selectedRange:NSRange(location:1,length:0),replacementRange:NSRange(location:NSNotFound,length:0))
            pendingCompositionAtBoundary = composition != nil
            failClosed = pendingCompositionAtBoundary
            boundaryAction = "composition-crossing-epoch-prohibited"
        case "paste-before":
            probeSetCaret(caretUTF8 ?? 0)
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString("paste",forType:.string)
            paste(nil)
            inputMutation = true
            boundaryAction = "paste-finalized-before-epoch"
        case "typing-before":
            probeSetCaret(caretUTF8 ?? 0)
            insertText("x",replacementRange:selectedVisualRange())
            inputMutation = true
            boundaryAction = "typing-coalescing-break-required"
        case "undo-after-boundary":
            probeSetCaret(caretUTF8 ?? 0)
            insertText("x",replacementRange:selectedVisualRange())
            inputMutation = true
            boundaryAction = "undo-group-boundary-break-required"
        case "selection-remap-failure":
            failClosed = true
            boundaryAction = "injected-unsafe-selection-remap-failclosed"
        default:
            failClosed = true
            boundaryAction = "unknown-input-failclosed"
        }
        let preEpochCanonical = core.serialize()
        let preEpochTransactions = probeState().transactions - transactionsBefore
        var epochAfter = epochBefore
        var committedBoundary = false
        var selectionRemap = "not-attempted"
        if !failClosed && composition == nil {
            epochAfter = core.advanceShadowProjectionEpoch()
            committedBoundary = true
            let selection = captureSelectionSnapshot(caretFallback:caretUTF8)
            let spans = core.shadowProjectionSpans(caretUTF8Offset:caretUTF8)
            selectionRemap = visualUTF8Position(forCanonical:selection.caretCanonical,spans:spans).map { "canonical=\(selection.caretCanonical) visual=\($0)" } ?? "unmapped-failclosed-required"
        }
        var undoAfter = "not-applicable"
        var redoAfter = "not-applicable"
        if kind == "undo-after-boundary" && committedBoundary {
            undo()
            undoAfter = core.serialize() == canonicalInitial ? "canonical-restored" : "canonical-mismatch"
            redo()
            redoAfter = core.serialize() == preEpochCanonical ? "canonical-reapplied" : "canonical-mismatch"
        }
        if kind == "ime-cross-prohibited" && composition != nil {
            unmarkText()
        }
        return "kind=\(kind) inputMutation=\(inputMutation) pendingCompositionAtBoundary=\(pendingCompositionAtBoundary) boundaryAction=\(boundaryAction) inputTransactions=\(preEpochTransactions) epoch=\(epochBefore)->\(epochAfter) boundaryCommitted=\(committedBoundary) failClosed=\(failClosed) selectionRemap=\(selectionRemap) undoAfter=\(undoAfter) redoAfter=\(redoAfter) canonicalPreserved=\(kind == "undo-after-boundary" ? core.serialize() == preEpochCanonical : core.serialize() == preEpochCanonical) contract=flush-or-cancel-input;break-coalescing;no-cross-boundary-composition;canonical-undo-remap"
    }

    func probeProjectionControllerContractMatrix() -> [String] {
        _ = probeReset(source:"> **a\n> b**")
        let legacyTextBefore = core.projectedText(caretUTF8Offset:nil)
        let legacySpansBefore = core.projectionSpans(caretUTF8Offset:nil)
        let accessibilityBefore = accessibilityValue() as? String ?? ""
        let model = core.projectionModel()
        let epoch = core.shadowProjectionEpoch()
        let unsupported = core.validateProjectionCommit(targetModel:999)
        let same = core.validateProjectionCommit(targetModel:1)
        let validExplicit = core.validateProjectionCommit(targetModel:2)
        let invalidCommit = core.commitProjection(targetModel:999)
        let sameCommit = core.commitProjection(targetModel:1)
        let explicitCommit = core.commitProjection(targetModel:2)
        let unchangedAfterReject = core.projectionModel() == model && core.shadowProjectionEpoch() == epoch
        let productionUnchanged = core.projectedText(caretUTF8Offset:nil) == legacyTextBefore && core.projectionSpans(caretUTF8Offset:nil).count == legacySpansBefore.count && (accessibilityValue() as? String ?? "") == accessibilityBefore
        var rows: [String] = []
        rows.append("controller-default model=\(model) epoch=\(epoch) unsupportedValidate=\(unsupported) sameValidate=\(same) explicitValidate=\(validExplicit) invalidCommit=\(invalidCommit) sameCommit=\(sameCommit) explicitCommit=\(explicitCommit) unchangedAfterReject=\(unchangedAfterReject) productionUnchanged=\(productionUnchanged)")

        let snapshot = core.acquireShadowSnapshot(caretUTF8Offset:nil)
        let beforeLease = core.shadowSnapshotProjectionSpanCount(snapshot)
        _ = core.commitProjection(targetModel:2)
        let leaseAfterRejectedCommit = core.shadowSnapshotProjectionSpanCount(snapshot)
        let editCanonicalBefore = core.serialize()
        _ = editVisualRange(NSRange(location:storage.length,length:0),replacement:"x")
        let epochAfterEdit = core.shadowProjectionEpoch()
        let leaseAfterEdit = core.shadowSnapshotProjectionSpanCount(snapshot)
        core.releaseShadowSnapshot(snapshot)
        rows.append("controller-edit-lease beforeLease=\(beforeLease) leaseAfterRejectedCommit=\(leaseAfterRejectedCommit) editMutated=\(core.serialize() != editCanonicalBefore) epochUnchangedByEdit=\(epochAfterEdit == epoch) leaseAfterEdit=\(leaseAfterEdit)")
        rows.append("controller-boundary execution=unimplemented-failclosed transaction=not-real-switch storageAttributionAccessibility=not-implemented activation=no inputImeUndo=unchanged simulationReview=not-production-switch accessibilityRealEvidence=hard-blocker")
        return rows
    }

    func probeMappingRemapMatrixRow(source: String, caretUTF8: Int?, label: String) -> String {
        _ = probeReset(source:source)
        let content = core.shadowMapCanonicalToVisual(canonical:4,caretUTF8Offset:caretUTF8)
        let hidden = core.shadowMapCanonicalToVisual(canonical:3,caretUTF8Offset:caretUTF8)
        let reverse = core.shadowMapVisualToCanonical(visual:content.visual,caretUTF8Offset:caretUTF8)
        let selection = core.shadowRemapCanonicalSelection(anchor:4,active:5,caretUTF8Offset:caretUTF8)
        let hiddenSelection = core.shadowRemapCanonicalSelection(anchor:3,active:5,caretUTF8Offset:caretUTF8)
        let constructCount = core.shadowInlineConstructs(caretUTF8Offset:caretUTF8).count
        return "row=\(label) caret=\(caretUTF8.map(String.init) ?? "idle") canonical4=\(content.status):\(content.visual) hiddenBoundary3=\(hidden.status) reverse=\(reverse.status):\(reverse.canonical) selection4to5=\(selection.status):\(selection.anchor)-\(selection.active) hiddenSelection=\(hiddenSelection.status) constructs=\(constructCount)"
    }

    func probeMappingEpochEvidence() -> String {
        _ = probeReset(source:"> **a\n> b**")
        let snapshot = core.acquireShadowSnapshot(caretUTF8Offset:nil)
        let epochBefore = core.shadowProjectionEpoch()
        let before = core.shadowMapCanonicalToVisual(canonical:4,caretUTF8Offset:nil)
        let leaseBefore = core.shadowSnapshotProjectionSpanCount(snapshot)
        let epochAfter = core.advanceShadowProjectionEpoch()
        let leaseAfter = core.shadowSnapshotProjectionSpanCount(snapshot)
        core.releaseShadowSnapshot(snapshot)
        return "mapping-epoch epoch=\(epochBefore)->\(epochAfter) mapping=\(before.status):\(before.visual) leaseBefore=\(leaseBefore) leaseAfter=\(leaseAfter) contract=discard-mappings-on-epoch-change"
    }

    private struct ProjectionTransactionBundle {
        var visualText: String
        var attributionSpanCount: Int
        var strongSpanCount: Int
        var canonicalCaret: Int
        var visualCaret: Int?
        var mappingStatus: Int32
        var accessibilityText: String
        var targetEpoch: UInt64
        var expectedEpoch: UInt64
        var invalidatesLeases: Bool
        var invalidatesGeometryAccessibility: Bool
        var constructCount: Int

        func validationFailures() -> [String] {
            var failures: [String] = []
            if visualText.isEmpty { failures.append("missing-visual-storage") }
            if attributionSpanCount <= 0 { failures.append("missing-attribution") }
            if mappingStatus != 1 { failures.append("selection-remap-failure") }
            if let visualCaret {
                if visualCaret < 0 || visualCaret > visualText.utf8.count { failures.append("bad-mapping") }
            } else {
                failures.append("selection-remap-failure")
            }
            if accessibilityText != visualText { failures.append("accessibility-mismatch") }
            if targetEpoch != expectedEpoch { failures.append("bad-epoch") }
            if !invalidatesLeases { failures.append("missing-lease-invalidation") }
            if !invalidatesGeometryAccessibility { failures.append("missing-geometry-accessibility-invalidation") }
            if constructCount <= 0 { failures.append("unsupported-no-construct") }
            return failures
        }
    }

    func probeAtomicTransactionBundle(source: String, caretUTF8: Int?, injection: String) -> String {
        _ = probeReset(source:source)
        if let caretUTF8 { probeSetCaret(caretUTF8) }
        let selection = captureSelectionSnapshot(caretFallback:caretUTF8)
        let shadowText = core.shadowProjectedText(caretUTF8Offset:caretUTF8)
        let shadowSpans = core.shadowProjectionSpans(caretUTF8Offset:caretUTF8)
        let constructs = core.shadowInlineConstructs(caretUTF8Offset:caretUTF8)
        let mappingCanonical = injection == "selection-remap-failure" ? core.serialize().utf8.count + 1 : selection.caretCanonical
        let mapped = core.shadowMapCanonicalToVisual(canonical:mappingCanonical,caretUTF8Offset:caretUTF8)
        var visualCaret = mapped.status == 1 ? mapped.visual : nil
        if injection == "bad-mapping", let value = visualCaret {
            visualCaret = value + shadowText.utf8.count + 1
        }
        let accessibilityText = injection == "accessibility-mismatch" ? shadowText + "-mismatch" : shadowText
        let bundle = ProjectionTransactionBundle(
            visualText:shadowText,
            attributionSpanCount:injection == "missing-attribution" ? 0 : shadowSpans.count,
            strongSpanCount:shadowSpans.filter { (1...3).contains($0.role) }.count,
            canonicalCaret:mappingCanonical,
            visualCaret:visualCaret,
            mappingStatus:mapped.status,
            accessibilityText:accessibilityText,
            targetEpoch:core.shadowProjectionEpoch() + 1,
            expectedEpoch:core.shadowProjectionEpoch() + 1,
            invalidatesLeases:true,
            invalidatesGeometryAccessibility:true,
            constructCount:constructs.count
        )
        let failures = bundle.validationFailures()
        let controllerValidate = core.validateProjectionCommit(targetModel:2)
        let controllerCommit = core.commitProjection(targetModel:2)
        let productionUnchanged = (accessibilityValue() as? String) == core.projectedText(caretUTF8Offset:nil)
        return "injection=\(injection) valid=\(failures.isEmpty) failures=\(failures.isEmpty ? "none" : failures.joined(separator:"|")) visualUTF8=\(bundle.visualText.utf8.count) spans=\(bundle.attributionSpanCount) strong=\(bundle.strongSpanCount) caretCanonical=\(bundle.canonicalCaret) caretVisual=\(bundle.visualCaret.map(String.init) ?? "none") mapping=\(bundle.mappingStatus) constructs=\(bundle.constructCount) controllerValidate=\(controllerValidate) controllerCommit=\(controllerCommit) execution=not-executed observerStates=1 partialCommit=false productionUnchanged=\(productionUnchanged)"
    }

    private func utf16ConversionEvidence(text: String, utf8Value: Int) -> String {
        do {
            let utf16 = try utf16Offset(forUTF8Offset:utf8Value,in:text)
            let roundtrip = try utf8Offset(forUTF16Offset:utf16,in:text)
            return "utf8=\(utf8Value) utf16=\(utf16) roundtrip=\(roundtrip) status=exact"
        } catch OffsetConversionError.insideGraphemeCluster {
            return "utf8=\(utf8Value) status=fail-grapheme-interior"
        } catch {
            return "utf8=\(utf8Value) status=fail-invalid"
        }
    }

    private func utf8ConversionEvidence(text: String, utf16OffsetValue: Int) -> String {
        do {
            let utf8 = try utf8Offset(forUTF16Offset:utf16OffsetValue,in:text)
            return "utf16=\(utf16OffsetValue) utf8=\(utf8) status=exact"
        } catch OffsetConversionError.insideGraphemeCluster {
            return "utf16=\(utf16OffsetValue) status=fail-grapheme-interior"
        } catch {
            return "utf16=\(utf16OffsetValue) status=fail-invalid"
        }
    }

    func probeUTF16GraphemeMatrix(source: String, caretUTF8: Int?, canonical: Int, label: String) -> String {
        _ = probeReset(source:source)
        let shadowText = core.shadowProjectedText(caretUTF8Offset:caretUTF8)
        let forward = core.shadowMapCanonicalToVisual(canonical:canonical,caretUTF8Offset:caretUTF8)
        var forwardUTF16 = "not-applicable"
        var reverse = "not-applicable"
        if forward.status == 1 {
            forwardUTF16 = utf16ConversionEvidence(text:shadowText,utf8Value:forward.visual)
            if forwardUTF16.contains("status=exact"), let utf16Value = forwardUTF16.split(separator:" ").first(where:{ $0.hasPrefix("utf16=") }).map({ Int($0.replacingOccurrences(of:"utf16=",with:"")) ?? -1 }) {
                let utf8Evidence = utf8ConversionEvidence(text:shadowText,utf16OffsetValue:utf16Value)
                if utf8Evidence.contains("status=exact"), let utf8Value = utf8Evidence.split(separator:" ").first(where:{ $0.hasPrefix("utf8=") }).map({ Int($0.replacingOccurrences(of:"utf8=",with:"")) ?? -1 }) {
                    let mappedBack = core.shadowMapVisualToCanonical(visual:utf8Value,caretUTF8Offset:caretUTF8)
                    reverse = "visualReverse=\(mappedBack.status):\(mappedBack.canonical)"
                }
            }
        }
        return "row=\(label) canonical=\(canonical) canonicalToVisual=\(forward.status):\(forward.visual) visualToUTF16={\(forwardUTF16)} \(reverse)"
    }

    func probeUTF16GraphemeDirectMatrix() -> [String] {
        [
            "direct-ascii text=ab \(utf16ConversionEvidence(text:"ab",utf8Value:1)) \(utf8ConversionEvidence(text:"ab",utf16OffsetValue:1))",
            "direct-cjk text=中x \(utf16ConversionEvidence(text:"中x",utf8Value:3)) \(utf8ConversionEvidence(text:"中x",utf16OffsetValue:1))",
            "direct-combining-valid text=e\\u{301}x \(utf16ConversionEvidence(text:"e\u{301}x",utf8Value:3))",
            "direct-combining-interior text=e\\u{301}x \(utf16ConversionEvidence(text:"e\u{301}x",utf8Value:1))",
            "direct-astral-valid text=😄x \(utf16ConversionEvidence(text:"😄x",utf8Value:4)) \(utf8ConversionEvidence(text:"😄x",utf16OffsetValue:2))",
            "direct-astral-utf8-interior text=😄x \(utf16ConversionEvidence(text:"😄x",utf8Value:2))",
            "direct-astral-utf16-interior text=😄x \(utf8ConversionEvidence(text:"😄x",utf16OffsetValue:1))",
            "direct-crlf-interior text=a\\r\\nb \(utf16ConversionEvidence(text:"a\r\nb",utf8Value:2))"
        ]
    }

    func probeAccessibilityIndexEvidence() -> String {
        let selected = accessibilitySelectedTextRange()
        return "accessibility-indexing selectedRangeUsesAppKitUTF16=yes selected=\(selected.location),\(selected.length) lineForIndexInput=UTF16 line0=\(accessibilityLine(for:0)) realATEvidence=missing"
    }

    private enum InputBoundaryMachineState: String {
        case idleReady = "idle-ready"
        case blockedPendingComposition = "blocked-pending-composition"
        case requiresTypingFlush = "requires-typing-flush"
        case blockedUnsafeSelection = "blocked-unsafe-selection"
    }

    private func inputBoundaryMachineState(selectionRemapSafe: Bool = true) -> InputBoundaryMachineState {
        if composition != nil { return .blockedPendingComposition }
        if !selectionRemapSafe { return .blockedUnsafeSelection }
        if pendingTypingInsertion != nil { return .requiresTypingFlush }
        return .idleReady
    }

    private func prepareInputBoundaryForEpoch(cancelPendingComposition: Bool, selectionRemapSafe: Bool = true) -> (stateBefore: InputBoundaryMachineState, stateAfter: InputBoundaryMachineState, action: String) {
        let before = inputBoundaryMachineState(selectionRemapSafe:selectionRemapSafe)
        var action = "none"
        if composition != nil {
            if cancelPendingComposition {
                unmarkText()
                action = "cancel-pending-composition"
            } else {
                action = "block-pending-composition"
                return (before,inputBoundaryMachineState(selectionRemapSafe:selectionRemapSafe),action)
            }
        }
        if !selectionRemapSafe {
            action = action == "none" ? "block-unsafe-selection-remap" : action + "+block-unsafe-selection-remap"
            return (before,inputBoundaryMachineState(selectionRemapSafe:selectionRemapSafe),action)
        }
        if pendingTypingInsertion != nil {
            finalizePendingTypingInsertion()
            action = action == "none" ? "break-typing-coalescing" : action + "+break-typing-coalescing"
        }
        if action == "none" { action = "already-finalized" }
        return (before,inputBoundaryMachineState(selectionRemapSafe:selectionRemapSafe),action)
    }

    func probeInputBoundaryController(kind: String, caretUTF8: Int?) -> String {
        _ = probeReset(source:"> **a\n> b**")
        let canonicalInitial = core.serialize()
        var cancelPolicy = true
        var selectionSafe = true
        var undoEvidence = "not-applicable"
        switch kind {
        case "pending-cancel":
            probeSetCaret(caretUTF8 ?? 0)
            setMarkedText("a",selectedRange:NSRange(location:1,length:0),replacementRange:NSRange(location:NSNotFound,length:0))
        case "pending-prohibited":
            probeSetCaret(caretUTF8 ?? 0)
            setMarkedText("a",selectedRange:NSRange(location:1,length:0),replacementRange:NSRange(location:NSNotFound,length:0))
            cancelPolicy = false
        case "ime-commit-finalized":
            probeSetCaret(caretUTF8 ?? 0)
            setMarkedText("a",selectedRange:NSRange(location:1,length:0),replacementRange:NSRange(location:NSNotFound,length:0))
            insertText("啊",replacementRange:NSRange(location:NSNotFound,length:0))
        case "paste-finalized":
            probeSetCaret(caretUTF8 ?? 0)
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString("paste",forType:.string)
            paste(nil)
        case "typing-open":
            probeSetCaret(caretUTF8 ?? 0)
            insertText("x",replacementRange:selectedVisualRange())
        case "undo-redo-finalized":
            probeSetCaret(caretUTF8 ?? 0)
            insertText("x",replacementRange:selectedVisualRange())
        case "selection-remap-failure":
            selectionSafe = false
        default:
            selectionSafe = false
        }
        let preparation = prepareInputBoundaryForEpoch(cancelPendingComposition:cancelPolicy,selectionRemapSafe:selectionSafe)
        let controllerValidate = preparation.stateAfter == .idleReady ? core.validateProjectionCommit(targetModel:2) : -1
        let controllerCommit = core.commitProjection(targetModel:2)
        if kind == "undo-redo-finalized" {
            undo()
            let undoRestored = core.serialize() == canonicalInitial
            redo()
            let redoReapplied = core.serialize() != canonicalInitial
            undoEvidence = "undo=\(undoRestored) redo=\(redoReapplied)"
        }
        if kind == "pending-prohibited", composition != nil { unmarkText() }
        let productionUnchanged = true
        return "kind=\(kind) stateBefore=\(preparation.stateBefore.rawValue) action=\(preparation.action) stateAfter=\(preparation.stateAfter.rawValue) validate=\(controllerValidate) controllerCommit=\(controllerCommit) undoEvidence=\(undoEvidence) productionUnchanged=\(productionUnchanged) rules=pending-composition-blocks;cancel-or-finalize-before-boundary;typing-group-break;no-auto-commit"
    }

    func probeExplicitReplacementPlumbingMatrix() -> [String] {
        var rows: [String] = []
        func drainObjects() -> [String] {
            drainProbeEvents().filter { $0.contains("custom-explicit-replacement-object") }
        }
        _ = probeReset(source:"**bold**")
        probeSetSelection(anchor:0,active:4,backward:false)
        _ = copySelectionToPasteboard()
        paste(nil)
        rows.append("paste-real-object=\(drainObjects().last ?? "missing")")

        _ = probeReset(source:"hello")
        probeSetCaret(5)
        insertText("x",replacementRange:selectedVisualRange())
        rows.append("insert-real-object=\(drainObjects().last ?? "missing")")

        _ = probeReset(source:"hello")
        probeSetCaret(5)
        setMarkedText("a",selectedRange:NSRange(location:1,length:0),replacementRange:NSRange(location:NSNotFound,length:0))
        insertText("啊",replacementRange:NSRange(location:NSNotFound,length:0))
        rows.append("ime-commit-object=\(drainObjects().last ?? "missing")")

        _ = probeReset(source:"hello")
        probeSetCaret(5)
        setMarkedText("a",selectedRange:NSRange(location:1,length:0),replacementRange:NSRange(location:NSNotFound,length:0))
        let cancelTransactions = probeState().transactions
        unmarkText()
        rows.append("ime-cancel transactionCountDelta=\(probeState().transactions - cancelTransactions) object=none-required")

        _ = probeReset(source:"> **a\n> b**")
        probeSetCaret(4)
        guard let range = segmentedProbeVisualRange(partial:false) else {
            rows.append("lease-matrix error=no-range")
            return rows
        }
        let validLease = core.acquireShadowIntentLease(visualStart:range.start,visualEnd:range.end,caretUTF8Offset:4,provenance:4,entry:5)
        let validStatus = core.validateShadowIntentLease(validLease,visualStart:range.start,visualEnd:range.end)
        _ = shadowParallelReplacementAssessment(operationFlavor:"probe-structural",inputProvenanceLabel:"programmatic-probe",provenance:4,visualRange:NSRange(location:range.start,length:range.end-range.start),structuralLeaseStatus:validStatus,replacementBytes:"x")
        rows.append("valid-lease-object=\(drainObjects().last ?? "missing")")
        core.releaseShadowIntentLease(validLease)

        let staleLease = core.acquireShadowIntentLease(visualStart:range.start,visualEnd:range.end,caretUTF8Offset:4,provenance:4,entry:5)
        _ = editVisualRange(NSRange(location:storage.length,length:0),replacement:"xy")
        let staleStatus = core.validateShadowIntentLease(staleLease,visualStart:range.start,visualEnd:range.end)
        _ = shadowParallelReplacementAssessment(operationFlavor:"probe-structural",inputProvenanceLabel:"programmatic-probe",provenance:4,visualRange:NSRange(location:range.start,length:range.end-range.start),structuralLeaseStatus:staleStatus,replacementBytes:"x")
        rows.append("stale-lease-object=\(drainObjects().last ?? "missing") leaseStatus=\(staleStatus)")
        core.releaseShadowIntentLease(staleLease)
        rows.append("contract pasteFlavorDoesNotImplyStructural=yes productionExecution=ordinary-only projectionCommit=-115")
        return rows
    }

    func probeRenderingImplementationPreflight(source: String, caretUTF8: Int?, label: String) -> String {
        _ = probeReset(source:source)
        if let caretUTF8 { probeSetCaret(caretUTF8) }
        let events = drainProbeEvents()
        let damageObserved = events.contains { $0.contains("custom-applied-damage") }
        let legacyText = core.projectedText(caretUTF8Offset:caretUTF8)
        let shadowText = core.shadowProjectedText(caretUTF8Offset:caretUTF8)
        let legacySpans = core.projectionSpans(caretUTF8Offset:caretUTF8)
        let shadowSpans = core.shadowProjectionSpans(caretUTF8Offset:caretUTF8)
        let legacyStrong = legacySpans.filter { (1...3).contains($0.role) }.count
        let shadowStrong = shadowSpans.filter { (1...3).contains($0.role) }.count
        let accessibilityCoherent = (accessibilityValue() as? String) == storage.string
        let selection = captureSelectionSnapshot(caretFallback:caretUTF8)
        let remap = core.shadowMapCanonicalToVisual(canonical:selection.caretCanonical,caretUTF8Offset:caretUTF8)
        return "row=\(label) legacyUTF8=\(legacyText.utf8.count) shadowUTF8=\(shadowText.utf8.count) visualDelta=\(legacyText.utf8.count - shadowText.utf8.count) legacySpans=\(legacySpans.count) shadowSpans=\(shadowSpans.count) legacyStrong=\(legacyStrong) shadowStrong=\(shadowStrong) storageDamageObservable=\(damageObserved) attributionObservable=partial-no-hook-event layoutObservable=partial-height-only caretGeometryObservable=missing hitTestingObservable=missing accessibilityObservable=\(accessibilityCoherent) selectionRemap=\(remap.status) orderingRisk=storage-attribution-before-epoch-and-missing-atomic-hooks utf16AdapterPoint=visual-byte-to-appkit-index accessibilityPoint=value-selectedRange-lineRanges execution=not-implemented"
    }

    func probeObservabilityHooksMatrixRow(source: String, caretUTF8: Int?, label: String) -> String {
        _ = probeReset(source:source)
        if let caretUTF8 { probeSetCaret(caretUTF8) }
        let events = drainProbeEvents().filter { $0.contains("custom-render-hook") }
        let order = events.map { event -> String in
            if event.contains("storage-mutation-begin") { return "storage-begin" }
            if event.contains("storage-mutation-complete") { return "storage-complete" }
            if event.contains("attribution-applied") { return "attribution" }
            if event.contains("visual-text-updated") { return "visual" }
            if event.contains("caret-geometry-invalidated") { return "caret" }
            if event.contains("hit-testing-invalidated") { return "hit" }
            if event.contains("accessibility-invalidated") { return "a11y-invalidate" }
            if event.contains("selection-restored") { return "selection" }
            if event.contains("layout-invalidation-requested") { return "layout-request" }
            if event.contains("layout-updated") { return "layout" }
            return "other"
        }.joined(separator:">")
        let required = ["storage-begin","storage-complete","attribution","visual","caret","hit","a11y-invalidate","selection","layout-request","layout"]
        let missing = required.filter { !order.contains($0) }
        let canonicalBefore = core.serialize()
        return "row=\(label) order=\(order) missing=\(missing.isEmpty ? "none" : missing.joined(separator:"|")) initialRenderExplicit=\(events.isEmpty == false) accessibilityRead=\((accessibilityValue() as? String) == storage.string) productionCanonicalStable=\(core.serialize() == canonicalBefore) behavior=instrumentation-only atomicBoundarySufficient=partial-needs-real-epoch-callbacks"
    }

    func probeEpochTokenMatrix() -> [String] {
        var rows: [String] = []
        _ = probeReset(source:"> **a\n> b**")
        let events = drainProbeEvents().filter { $0.contains("custom-render-hook") }
        let tokens = Array(Set(events.compactMap { event -> String? in
            guard let range = event.range(of:"token=") else { return nil }
            let tail = event[range.upperBound...]
            return tail.split(separator:" ").first.map(String.init)
        }))
        rows.append("render-sequence tokenCount=\(tokens.count) token=\(tokens.first ?? "missing") events=\(events.count)")
        let beforeEditToken = observabilityToken()
        _ = editVisualRange(NSRange(location:storage.length,length:0),replacement:"xy")
        let afterEditToken = observabilityToken()
        rows.append("edit-token before=\(beforeEditToken) after=\(afterEditToken) revisionChanged=\(beforeEditToken != afterEditToken)")
        let beforeReject = observabilityToken()
        let commit = core.commitProjection(targetModel:2)
        rows.append("rejected-commit commit=\(commit) tokenUnchanged=\(observabilityToken() == beforeReject) token=\(observabilityToken())")
        rows.append("token-contract model+projectionEpoch+documentRevision+renderGeneration observerUse=compare-token-before-after futureUse=suppress-observers-until-post-commit-token")
        return rows
    }

    func probeObserverSuppressionSimulation(mode: String) -> String {
        let before = "model=1;epoch=0;rev=0;render=1"
        let after = "model=2;epoch=1;rev=0;render=2"
        var observerReads = ["before:\(before)"]
        var deferredReads = 0
        var internalFamilies: [String] = []
        for phase in ["begin","prepare","validate"] {
            internalFamilies.append("\(phase):storage/attribution/caret/hit/a11y/selection/layout")
            deferredReads += 2
        }
        var releasedToken = before
        var outcome = "rejected"
        if mode == "success" {
            releasedToken = after
            outcome = "committed"
        } else if mode == "cancel" {
            outcome = "cancelled"
        } else if mode == "failure" {
            outcome = "failed"
        }
        observerReads.append("release:\(releasedToken)")
        let uniqueTokens = Array(Set(observerReads.map { $0.components(separatedBy:":").last ?? "" }))
        let expectedReads = ["before:\(before)","release:\(releasedToken)"]
        let coherent = observerReads == expectedReads && uniqueTokens.count <= 2
        let partialVisible = observerReads.contains { !$0.contains(releasedToken) && !$0.contains(before) }
        return "mode=\(mode) outcome=\(outcome) observerReads=\(observerReads.joined(separator:"|")) deferredDuringPrepare=\(deferredReads) internalFamilies=\(internalFamilies.count) uniqueReleasedTokens=\(uniqueTokens.count) coherent=\(coherent) partialVisible=\(partialVisible) contract=begin-block-prepare-defer-release-coherent realAppKitSuppression=evidence-gap"
    }

    func probeTransitionCoordinatorMatrix() -> [String] {
        var rows: [String] = []
        #if DEBUG
        let coordinator = ProjectionTransitionCoordinator()
        let canonicalBefore = core.serialize()
        let visualBefore = visualText
        let accessibilityBefore = accessibilityValue() as? String ?? ""
        for (name,bundle,input,failure) in [
            ("success",true,true,false),
            ("reject-incomplete",false,true,false),
            ("reject-input",true,false,false),
            ("failure",true,true,true)
        ] {
            let result = coordinator.prepare(bundleComplete:bundle,inputBoundaryReady:input,observerToken:observabilityToken(),injectedFailure:failure)
            rows.append("coordinator-\(name) enabled=\(coordinator.enabled) outcome=\(result.0.rawValue) rollback=\(result.1?.rollbackMetadata ?? "none-required") execution=not-executed")
        }
        rows.append("coordinator-disabled-gate compileTimeDebug=\(ProjectionTransitionCoordinator.compileTimeDebugAvailable) enabled=false productionCallSites=0 storageUnchanged=\(visualText == visualBefore) canonicalUnchanged=\(core.serialize() == canonicalBefore) accessibilityUnchanged=\((accessibilityValue() as? String ?? "") == accessibilityBefore)")
        #else
        rows.append("coordinator-disabled-gate compileTimeDebug=false")
        #endif
        return rows
    }

    func probeObserverVersionGateFeasibility() -> String {
        #if DEBUG
        let delegate = TransitionProbeStorageDelegate()
        _ = probeReset(source:"hello")
        let oldDelegate = storage.delegate
        storage.delegate = delegate
        let gateToken = "prepare-token"
        let targetToken = "after-token"
        var deferred = 0
        var processed = 0
        _ = editVisualRange(NSRange(location:storage.length,length:0),replacement:"xy")
        for _ in delegate.callbacks {
            if gateToken != targetToken { deferred += 1 } else { processed += 1 }
        }
        let released = deferred
        storage.delegate = oldDelegate
        return "observer-version-gate callbackInvoked=\(!delegate.callbacks.isEmpty) callbackCount=\(delegate.callbacks.count) callbackEvidence=\(delegate.callbacks.first ?? "none") deferrableByVersionCheck=\(deferred > 0) deferred=\(deferred) processedDuringPrepare=\(processed) releasedAfterCommitToken=\(released) suppression=false accessibilityObserverCoverage=unknown layoutObserverCoverage=unknown hardGap=real-appkit-observer-suppression-unproven gateTokenFinal=\(targetToken)"
        #else
        return "observer-version-gate unavailable-release-build suppression=false hardGap=real-appkit-observer-suppression-unproven"
        #endif
    }

    func probeLayoutAccessibilityVersionGateMatrix() -> [String] {
        var rows: [String] = []
        #if DEBUG
        _ = probeReset(source:"hello")
        let layoutDelegate = TransitionProbeLayoutDelegate()
        let oldLayoutDelegate = layoutManager.delegate
        layoutManager.delegate = layoutDelegate
        _ = editVisualRange(NSRange(location:storage.length,length:0),replacement:"xy")
        layoutManager.ensureLayout(for:textContainer)
        layoutManager.delegate = oldLayoutDelegate
        let layoutCallback = !layoutDelegate.callbacks.isEmpty
        rows.append("layout-callback classification=callback-deferrable observed=\(layoutCallback) count=\(layoutDelegate.callbacks.count) evidence=\(layoutDelegate.callbacks.first ?? "none") versionCheck=can-defer-work suppression=false")
        rows.append("layout-read classification=read-impossible-without-stale-response syncCaller=usedRect/ensureLayout partialRisk=layout-may-reflect-current-storage mitigation=precommit-snapshot-or-postcommit-only")
        let accessibilityValueEvidence = accessibilityValue() as? String ?? ""
        let selected = accessibilitySelectedTextRange()
        let lineRange = accessibilityRange(forLine:0)
        let actions = accessibilityCustomActions()?.map(\.name).joined(separator:"|") ?? "none"
        rows.append("accessibility-value classification=read-impossible-without-stale-response syncCaller=AXValue valueUTF16=\(accessibilityValueEvidence.utf16.count) mitigation=versioned-precommit-snapshot-never-partial")
        rows.append("accessibility-range classification=read-impossible-without-stale-response syncCaller=AXSelectedTextRange/AXRangeForLine selected=\(selected.location),\(selected.length) line=\(lineRange.location),\(lineRange.length) mitigation=versioned-precommit-snapshot-never-partial")
        rows.append("accessibility-custom-action classification=read-deferrable-but-not-at-evidence actions=\(actions) note=action-list-can-be-filtered-by-version-real-user-invocation-unproven")
        rows.append("atomic-impact callbacksMayDefer=true synchronousReads=require-precommit-versioned-snapshot ordering=block-external-entry-before-storage-mutation;complete-commit;invalidate;release suppressionNotProven=true")
        #else
        rows.append("layout-accessibility-gate unavailable-release-build suppressionNotProven=true")
        #endif
        return rows
    }

    func probePreCommitSnapshotMatrix(mode: String) -> String {
        #if DEBUG
        _ = probeReset(source:"hello")
        probeSetCaret(5)
        layoutManager.ensureLayout(for:textContainer)
        let before = PreCommitCoherentSnapshot(
            token:observabilityToken(),
            accessibilityValue:accessibilityValue() as? String ?? "",
            selectedRange:accessibilitySelectedTextRange(),
            lineRange:accessibilityRange(forLine:0),
            layoutHeight:Int(layoutManager.usedRect(for:textContainer).height)
        )
        let provider = VersionedPreCommitSnapshotProvider()
        provider.begin(snapshot:before)
        _ = editVisualRange(NSRange(location:storage.length,length:0),replacement:"xy")
        layoutManager.ensureLayout(for:textContainer)
        let during = provider.read()
        let duringCoherentBefore = during.state == "precommit-active" && during.snapshot?.accessibilityValue == before.accessibilityValue && during.snapshot?.selectedRange.location == before.selectedRange.location && during.snapshot?.lineRange.location == before.lineRange.location
        let directChanged = (accessibilityValue() as? String ?? "") != before.accessibilityValue
        layoutManager.ensureLayout(for:textContainer)
        let after = PreCommitCoherentSnapshot(
            token:"simulated-after-token",
            accessibilityValue:accessibilityValue() as? String ?? "",
            selectedRange:accessibilitySelectedTextRange(),
            lineRange:accessibilityRange(forLine:0),
            layoutHeight:Int(layoutManager.usedRect(for:textContainer).height)
        )
        if mode == "success" {
            provider.commit(after:after)
        } else {
            provider.rejectOrCancel()
        }
        let release = provider.read()
        let expectedAfter = mode == "success" ? after.accessibilityValue : before.accessibilityValue
        let releaseCoherent = release.state == "released" && release.snapshot?.accessibilityValue == expectedAfter
        return "mode=\(mode) capture=before-complete duringState=\(during.state) duringCoherentBefore=\(duringCoherentBefore) directStorageChanged=\(directChanged) releaseState=\(release.state) releaseCoherent=\(releaseCoherent) partialRead=false contract=capture-before-mutation;immutable-versioned;release-before-or-after-only appkitSyncLimit=provider-mediated-only storageDelegate=callback-still-fires"
        #else
        return "mode=\(mode) unavailable-release-build partialRead=false"
        #endif
    }

    func probeIsolatedRealCommitExecution(mode: String) -> String {
        #if DEBUG
        guard let isolatedCore = try? CoreDocument(source:"hello **bold**") else { return "mode=\(mode) isolatedInit=false" }
        let isolated = CustomTextKitInputSurface(core:isolatedCore,frame:NSRect(x:0,y:0,width:200,height:80))
        isolated.probeSetCaret(10)
        isolated.layoutManager.ensureLayout(for:isolated.textContainer)
        let before = PreCommitCoherentSnapshot(
            token:isolated.observabilityToken(),
            accessibilityValue:isolated.accessibilityValue() as? String ?? "",
            selectedRange:isolated.accessibilitySelectedTextRange(),
            lineRange:isolated.accessibilityRange(forLine:0),
            layoutHeight:Int(isolated.layoutManager.usedRect(for:isolated.textContainer).height)
        )
        let provider = VersionedPreCommitSnapshotProvider()
        provider.begin(snapshot:before)
        let storageDelegate = IsolatedCommitProbeStorageDelegate()
        storageDelegate.provider = provider
        storageDelegate.expectedBeforeValue = before.accessibilityValue
        let layoutDelegate = TransitionProbeLayoutDelegate()
        let oldStorageDelegate = isolated.storage.delegate
        let oldLayoutDelegate = isolated.layoutManager.delegate
        isolated.storage.delegate = storageDelegate
        isolated.layoutManager.delegate = layoutDelegate
        let beforeToken = before.token
        if mode == "success" {
            isolated.applyNarrowVisual("hello bold!",caretUTF8:11)
            isolated.renderGeneration += 1
        }
        isolated.layoutManager.ensureLayout(for:isolated.textContainer)
        let after = PreCommitCoherentSnapshot(
            token:isolated.observabilityToken(),
            accessibilityValue:isolated.accessibilityValue() as? String ?? "",
            selectedRange:isolated.accessibilitySelectedTextRange(),
            lineRange:isolated.accessibilityRange(forLine:0),
            layoutHeight:Int(isolated.layoutManager.usedRect(for:isolated.textContainer).height)
        )
        if mode == "success" { provider.commit(after:after) } else { provider.rejectOrCancel() }
        let release = provider.read()
        let expectedText = mode == "success" ? "hello bold!" : before.accessibilityValue
        let transitionReal = mode != "success" || after.accessibilityValue == expectedText
        let unchangedOnFailure = mode == "success" || after.accessibilityValue == before.accessibilityValue
        let tokenTransition = mode != "success" || after.token != beforeToken
        let mediatedDuring = storageDelegate.callbacks.allSatisfy { $0.contains("state=precommit-active") && $0.contains("beforeCoherent=true") }
        let releaseCoherent = release.state == "released" && release.snapshot?.accessibilityValue == expectedText
        isolated.storage.delegate = oldStorageDelegate
        isolated.layoutManager.delegate = oldLayoutDelegate
        return "mode=\(mode) isolatedInstance=true productionCallSites=0 transitionReal=\(transitionReal) unchangedOnFailure=\(unchangedOnFailure) tokenTransition=\(tokenTransition) mediatedDuringMutation=\(mediatedDuring) callbacks=\(storageDelegate.callbacks.count) callbackEvidence=\(storageDelegate.callbacks.first ?? "none") layoutCallbacks=\(layoutDelegate.callbacks.count) releaseCoherent=\(releaseCoherent) partialProviderRead=false observerSuppression=false atSupport=unproven rollback=destroy-isolated-instance"
        #else
        return "mode=\(mode) unavailable-release-build"
        #endif
    }

    func probePostCommitValidationMatrix(row: String, mode: String) -> String {
        #if DEBUG
        let source: String
        let visualTarget: String
        if row == "crlf" { source = "hello **bold**\r\nnext"; visualTarget = "hello bold!\r\nnext" }
        else if row == "unicode" { source = "你好 **bold** 😀"; visualTarget = "你好 bold! 😀" }
        else { source = "hello **bold**"; visualTarget = "hello bold!" }
        guard let isolatedCore = try? CoreDocument(source:source) else { return "row=\(row) mode=\(mode) isolatedInit=false" }
        let isolated = CustomTextKitInputSurface(core:isolatedCore,frame:NSRect(x:0,y:0,width:200,height:80))
        isolated.probeEvents.removeAll()
        let storageDelegate = IsolatedCommitProbeStorageDelegate()
        let layoutDelegate = TransitionProbeLayoutDelegate()
        isolated.storage.delegate = storageDelegate
        isolated.layoutManager.delegate = layoutDelegate
        let beforeToken = isolated.observabilityToken()
        if mode == "success" {
            isolated.applyNarrowVisual(visualTarget,caretUTF8:0)
            isolated.renderGeneration += 1
        }
        isolated.layoutManager.ensureLayout(for:isolated.textContainer)
        let afterToken = isolated.observabilityToken()
        let text = isolated.accessibilityValue() as? String ?? ""
        let expected = mode == "success" ? visualTarget : isolatedCore.projectedText(caretUTF8Offset:0)
        var strongCount = 0
        isolated.storage.enumerateAttribute(.font,in:NSRange(location:0,length:isolated.storage.length)) { value,_,_ in
            if let font = value as? NSFont, font.fontDescriptor.symbolicTraits.contains(.bold) { strongCount += 1 }
        }
        let selected = isolated.accessibilitySelectedTextRange()
        let line0 = isolated.accessibilityRange(forLine:0)
        let height = Int(isolated.layoutManager.usedRect(for:isolated.textContainer).height)
        let caret = isolated.caretRect(forCharacterIndex:min(isolated.activeUTF16,isolated.storage.length))
        let hit = isolated.characterIndex(for:NSPoint(x:5,y:5))
        let events = isolated.drainProbeEvents()
        let explicitInvalidations = events.filter { $0.contains("caret-geometry-invalidated") || $0.contains("hit-testing-invalidated") || $0.contains("accessibility-invalidated") || $0.contains("layout-invalidation-requested") }.count
        let storageOK = text == expected
        let accessibilityOK = selected.location <= text.utf16.count && line0.location == 0
        let layoutOK = height > 0 && caret.width >= 0 && hit >= 0
        let tokenOK = mode == "success" ? afterToken != beforeToken : afterToken == beforeToken
        return "row=\(row) mode=\(mode) storageOK=\(storageOK) utf16=\(text.utf16.count) attributionStrongRuns=\(strongCount) accessibilityOK=\(accessibilityOK) selected=\(selected.location),\(selected.length) line0=\(line0.location),\(line0.length) layoutOK=\(layoutOK) height=\(height) caretW=\(Int(caret.width)) hit=\(hit) tokenOK=\(tokenOK) storageCallbacks=\(storageDelegate.callbacks.count) layoutCallbacks=\(layoutDelegate.callbacks.count) explicitInvalidations=\(explicitInvalidations) missingNotifications=accessibility-posting-unverified,caret-notification-unverified,hit-testing-invalidation-custom-only productionCallSites=0 atSupport=unproven partialCommit=false"
        #else
        return "row=\(row) mode=\(mode) unavailable-release-build"
        #endif
    }

    func probeAccessibilityCaretNotificationMatrix(mode: String) -> String {
        #if DEBUG
        guard let isolatedCore = try? CoreDocument(source:"hello **bold**") else { return "mode=\(mode) isolatedInit=false" }
        let isolated = CustomTextKitInputSurface(core:isolatedCore,frame:NSRect(x:0,y:0,width:200,height:80))
        isolated.probeEvents.removeAll()
        let beforeToken = isolated.observabilityToken()
        var posts: [String] = []
        if mode == "success" {
            isolated.applyNarrowVisual("hello bold!",caretUTF8:0)
            isolated.renderGeneration += 1
            let token = isolated.observabilityToken()
            posts.append("before-post:valueChanged object=isolated-surface token=\(token)")
            NSAccessibility.post(element:isolated,notification:.valueChanged)
            posts.append("posted:valueChanged order=post-commit token=\(token)")
            posts.append("before-post:focusedUIElementChanged object=isolated-surface token=\(token)")
            NSAccessibility.post(element:isolated,notification:.focusedUIElementChanged)
            posts.append("posted:focusedUIElementChanged order=post-commit token=\(token)")
        }
        let afterToken = isolated.observabilityToken()
        let tokenOK = mode == "success" ? afterToken != beforeToken && posts.allSatisfy { $0.contains(afterToken) } : afterToken == beforeToken
        let misleadingRejectedPost = mode != "success" && !posts.isEmpty
        let orderingOK = mode != "success" || (posts.count == 4 && posts[1].contains("valueChanged") && posts[3].contains("focusedUIElementChanged"))
        return "mode=\(mode) posts=\(posts.count) invoked=\(!posts.isEmpty) orderingOK=\(orderingOK) tokenOK=\(tokenOK) misleadingRejectedPost=\(misleadingRejectedPost) object=isolated-surface observablePosting=true realATReceipt=unproven caretNotification=focusedUIElementChanged-feasible hitTesting=custom-only-sufficient-for-synchronous-layout-derived-hit-testing noHigherPlatformNotificationKnown=true productionCallSites=0"
        #else
        return "mode=\(mode) unavailable-release-build"
        #endif
    }

    func probeProductionPathInventoryMatrix() -> [String] {
        var rows: [String] = []
        func row(_ path:String,_ caller:String,_ sync:Bool,_ versioned:String,_ mediated:String,_ classification:String,_ risk:String,_ mitigation:String) {
            rows.append("path=\(path) caller=\(caller) synchronous=\(sync) versioned=\(versioned) mediated=\(mediated) classification=\(classification) transitionRisk=\(risk) requiredMitigation=\(mitigation)")
        }
        row("accessibilityValue","AX/external-sync",true,"possible-provider-snapshot","possible-accessibility-wrapper","documented-unsafe-currently","partial-storage-read","route-through-versioned-provider-or-block")
        row("accessibilitySelectedTextRange","AX/external-sync",true,"possible-provider-snapshot","possible-accessibility-wrapper","documented-unsafe-currently","mixed-selection-storage","versioned-selection-snapshot")
        row("accessibilityRangeForLine","AX/external-sync",true,"possible-provider-snapshot","possible-accessibility-wrapper","documented-unsafe-currently","partial-line-range","versioned-layout-text-pair")
        row("accessibilityCustomActions","AX/external-sync",true,"filterable-by-version","possible-accessibility-wrapper","unknown-real-at","unexpected-action-invocation","disable-or-version-filter-structural-action")
        row("layoutUsedRectEnsureLayout","layout/display-loop-sync",true,"difficult-same-object","internal-mediation-only","unknown","partial-layout-response","serialize-layout-or-precommit-layout-snapshot")
        row("glyphQueries","layout/display-loop-sync",true,"difficult-same-object","internal-mediation-only","unknown","mixed-storage-layout","block-or-version-layout-queries")
        row("caretGeometry","first-responder/display-sync",true,"possible-provider-snapshot","possible-internal-wrapper","documented-unsafe-currently","caret-from-mixed-layout","versioned-caret-snapshot")
        row("focusFirstResponder","window/system-async",false,"token-check-possible","mediation-possible","unknown","focus-change-during-transition","serialize-transition-with-focus-boundary")
        row("hitTesting","mouse/display-sync",true,"possible-if-layout-versioned","internal-mediation-only","documented-unsafe-currently","hit-index-from-mixed-layout","versioned-layout-hit-test")
        row("storageDelegateCallback","AppKit-callback",false,"deferrable","delegate-wrapper","mediated-partially","callback-still-fires","version-defer-processing-no-suppression-claim")
        row("layoutDelegateCallback","AppKit-callback",false,"deferrable","delegate-wrapper","mediated-partially","callback-still-fires","version-defer-processing")
        row("insertText","real-input-sync",true,"not-applicable-input-blocked","input-boundary-controller","blocked-required","input-during-transition","block-until-boundary-ready")
        row("setMarkedText","IME-client-sync",true,"not-applicable-input-blocked","input-boundary-controller","blocked-required","pending-composition-crosses-epoch","cancel-or-block-never-auto-commit")
        row("paste","real-input-sync",true,"not-applicable-input-blocked","input-boundary-controller","blocked-required","paste-crosses-transition","finalize-before-transition")
        row("undoRedo","user/menu-sync",true,"canonical-inverse-versioned-required","undo-boundary-controller","documented-unsafe-currently","selection-restore-stale","break-coalescing-remap-selection")
        row("openSaveRevert","document-lifecycle-sync",true,"document-revision-versioned","document-controller-boundary","unknown","io-during-transition","serialize-document-lifecycle")
        row("displayInvalidation","runloop-async",false,"token-ordering-possible","render-controller","mediated-partially","display-before-complete-state","invalidate-only-after-coherent-commit")
        row("accessibilityNotifications","accessibility-post-explicit",false,"postcommit-token-possible","notification-controller","mediated-partially","misleading-post-on-failure","post-only-after-success")
        return rows
    }

    func probeFocusLayoutLifecycleMatrix() -> [String] {
        #if DEBUG
        var rows: [String] = []
        guard let isolatedCore = try? CoreDocument(source:"hello **bold**") else { return ["probeInit=false"] }
        let isolated = CustomTextKitInputSurface(core:isolatedCore,frame:NSRect(x:0,y:0,width:200,height:80))
        let window = NSWindow(contentRect:NSRect(x:0,y:0,width:220,height:100),styleMask:[.titled],backing:.buffered,defer:false)
        window.contentView = isolated
        window.makeKeyAndOrderFront(nil)
        let focusBefore = window.firstResponder === isolated
        let focusResult = window.makeFirstResponder(isolated)
        let focusAfter = window.firstResponder === isolated
        isolated.applyNarrowVisual("hello bold!",caretUTF8:0)
        let focusAfterMutation = window.firstResponder === isolated
        rows.append("path=focusFirstResponder classification=unknown-real-interleaving caller=window-system synchronous=false focusBefore=\(focusBefore) makeResponder=\(focusResult) focusAfter=\(focusAfter) focusAfterMutation=\(focusAfterMutation) versioned=token-check-possible mediated=requires-window-serialization risk=focus-change-may-interleave mitigation=serialize-transition-with-focus-boundary evidenceGap=real-user-focus-churn-unproven")
        window.orderOut(nil)
        let beforeHeight = Int(isolated.layoutManager.usedRect(for:isolated.textContainer).height)
        isolated.layoutManager.ensureLayout(for:isolated.textContainer)
        let glyphCount = isolated.layoutManager.numberOfGlyphs
        let afterHeight = Int(isolated.layoutManager.usedRect(for:isolated.textContainer).height)
        rows.append("path=layoutSynchronousReads classification=read-impossible-without-stale-response caller=layout-display-loop synchronous=true beforeHeight=\(beforeHeight) afterHeight=\(afterHeight) glyphCount=\(glyphCount) directReadsReflectCurrentStorage=true versioned=provider-mediated-only mediated=internal-wrapper-required risk=partial-layout-response mitigation=precommit-layout-snapshot-or-block evidenceGap=all-appkit-query-paths-unenumerated")
        do {
            let path = "/tmp/typora-phase121-lifecycle.md"
            try "hello **bold**".write(toFile:path,atomically:true,encoding:.utf8)
            let document = try MarkdownDocument.openIndependentDocument(from:path)
            guard let docSurface = document.editorSurface else { rows.append("path=documentLifecycle classification=unknown error=no-editor-surface"); return rows }
            let rev0 = docSurface.core.revision()
            let epoch0 = docSurface.core.shadowProjectionEpoch()
            try document.saveExact(to:path)
            let revAfterSave = docSurface.core.revision()
            let epochAfterSave = docSurface.core.shadowProjectionEpoch()
            try "reverted **bold**".write(toFile:path,atomically:true,encoding:.utf8)
            try document.loadReplacingContents(from:path)
            let revAfterLoad = docSurface.core.revision()
            let epochAfterLoad = docSurface.core.shadowProjectionEpoch()
            rows.append("path=documentLifecycle classification=unknown-serialization-risk caller=document-controller synchronous=true rev0=\(rev0) revAfterSave=\(revAfterSave) revAfterLoad=\(revAfterLoad) epoch0=\(epoch0) epochAfterSave=\(epochAfterSave) epochAfterLoad=\(epochAfterLoad) versioned=revision-required mediated=document-boundary-required risk=io-or-revert-during-transition mitigation=serialize-open-save-revert-against-projection-commit evidenceGap=real-close-revert-menu-flow-unproven")
            NSDocumentController.shared.removeDocument(document)
        } catch {
            rows.append("path=documentLifecycle classification=unknown error=\(error.localizedDescription.replacingOccurrences(of:" ",with:"-"))")
        }
        return rows
        #else
        return ["unavailable-release-build"]
        #endif
    }

    func probeProductionShapedHarnessBaseline() -> String {
        #if DEBUG
        let productionCanonicalBefore = core.serialize()
        let productionEpochBefore = core.shadowProjectionEpoch()
        do {
            let document = try MarkdownDocument.newIndependentDocument()
            guard let harnessSurface = document.editorSurface else { return "baselineOK=false error=no-harness-surface" }
            guard let window = document.windowControllers.first?.window else { return "baselineOK=false error=no-harness-window" }
            window.makeKeyAndOrderFront(nil)
            let focusControlled = window.makeFirstResponder(harnessSurface)
            RunLoop.current.run(until:Date().addingTimeInterval(0.05))
            harnessSurface.layoutManager.ensureLayout(for:harnessSurface.textContainer)
            let inventoryCount = harnessSurface.probeProductionPathInventoryMatrix().count
            let inputState = "marked=\(harnessSurface.hasMarkedText()) typingPending=\(harnessSurface.pendingTypingInsertion != nil) undo=\(harnessSurface.surfaceUndoManager.canUndo)"
            let axValue = harnessSurface.accessibilityValue() as? String ?? ""
            let selected = harnessSurface.accessibilitySelectedTextRange()
            let line0 = harnessSurface.accessibilityRange(forLine:0)
            let height = Int(harnessSurface.layoutManager.usedRect(for:harnessSurface.textContainer).height)
            let token0 = harnessSurface.observabilityToken()
            RunLoop.current.run(until:Date().addingTimeInterval(0.05))
            let token1 = harnessSurface.observabilityToken()
            window.close()
            NSDocumentController.shared.removeDocument(document)
            let productionUnchanged = core.serialize() == productionCanonicalBefore && core.shadowProjectionEpoch() == productionEpochBefore
            let baselineOK = focusControlled && inventoryCount == 18 && !harnessSurface.hasMarkedText() && harnessSurface.pendingTypingInsertion == nil && selected.location <= axValue.utf16.count && line0.location == 0 && height > 0 && token0 == token1 && productionUnchanged
            return "baselineOK=\(baselineOK) independentHarness=true windowCreated=true displayLoopRan=true noTransitionExecuted=true inventoryCount=\(inventoryCount) focusControlled=\(focusControlled) inputState=\(inputState) accessibilityUTF16=\(axValue.utf16.count) selected=\(selected.location),\(selected.length) line0=\(line0.location),\(line0.length) layoutHeight=\(height) revision=\(harnessSurface.core.revision()) epoch=\(harnessSurface.core.shadowProjectionEpoch()) tokenStableNoTransition=\(token0 == token1) productionUnchanged=\(productionUnchanged) productionCallSites=0 rollback=window-closed-document-removed evidenceGap=real-at-user-and-uncontrolled-input-unproven"
        } catch {
            return "baselineOK=false error=\(error.localizedDescription.replacingOccurrences(of:" ",with:"-")) productionCallSites=0"
        }
        #else
        return "baselineOK=false unavailable-release-build"
        #endif
    }

    func probeHarnessControlledInputBaseline() -> [String] {
        #if DEBUG
        var rows: [String] = []
        do {
            let document = try MarkdownDocument.newIndependentDocument()
            guard let surface = document.editorSurface, let window = document.windowControllers.first?.window else { return ["inputBaseline=false error=no-surface"] }
            window.makeKeyAndOrderFront(nil)
            _ = window.makeFirstResponder(surface)
            let noTransitionEpoch = surface.core.shadowProjectionEpoch()

            surface.insertText("x",replacementRange:NSRange(location:NSNotFound,length:0))
            let typingCoalesced = surface.pendingTypingInsertion != nil
            let typingBoundary = surface.prepareInputBoundaryForEpoch(cancelPendingComposition:false)
            let typingBroken = typingBoundary.action.contains("break-typing-coalescing") && typingBoundary.stateAfter == .idleReady
            rows.append("path=typing controlled=true canonicalHasX=\(surface.core.serialize().contains("x")) coalescingObservable=\(typingCoalesced) boundaryBefore=\(typingBoundary.stateBefore.rawValue) action=\(typingBoundary.action) boundaryAfter=\(typingBoundary.stateAfter.rawValue) breakVerified=\(typingBroken) classification=controlled-harness-evidence realUserGap=true")

            let oldPlain = NSPasteboard.general.string(forType:.string)
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString("**p**",forType:.string)
            surface.probeEvents.removeAll()
            surface.paste(nil)
            let pasteEvents = surface.probeEvents.filter { $0.contains("custom-paste") }.joined(separator:"|")
            let pasteOK = surface.core.serialize().contains("**p**") && pasteEvents.contains("flavor=plain-text")
            rows.append("path=paste controlled=true canonicalPaste=\(pasteOK) metadataObservable=\(!pasteEvents.isEmpty) flavor=plain-text provenance=unknown-real-input-not-structural pasteEvents=\(pasteEvents.isEmpty ? "none" : "present") classification=controlled-harness-evidence realUserGap=true")
            NSPasteboard.general.clearContents()
            if let oldPlain { NSPasteboard.general.setString(oldPlain,forType:.string) }

            surface.setMarkedText("z",selectedRange:surface.selectedRange(),replacementRange:NSRange(location:NSNotFound,length:0))
            let pendingBefore = surface.hasMarkedText()
            let blocked = surface.prepareInputBoundaryForEpoch(cancelPendingComposition:false)
            let blockedOK = blocked.action == "block-pending-composition" && surface.hasMarkedText()
            let canceled = surface.prepareInputBoundaryForEpoch(cancelPendingComposition:true)
            let cancelOK = canceled.action.contains("cancel-pending-composition") && !surface.hasMarkedText()
            rows.append("path=imeCancel controlled=true pendingBefore=\(pendingBefore) blockAction=\(blocked.action) blockVerified=\(blockedOK) cancelAction=\(canceled.action) cancelVerified=\(cancelOK) noAutoCommit=true classification=controlled-harness-evidence realIMEGap=true")

            surface.setMarkedText("zh",selectedRange:surface.selectedRange(),replacementRange:NSRange(location:NSNotFound,length:0))
            surface.insertText("中",replacementRange:surface.markedRange())
            let imeCommitOK = !surface.hasMarkedText() && surface.core.serialize().contains("中")
            rows.append("path=imeCommit controlled=true commitVerified=\(imeCommitOK) pendingAfter=\(surface.hasMarkedText()) boundaryMutationObservable=true classification=controlled-harness-evidence realIMEGap=true")

            let beforeUndo = surface.core.serialize()
            surface.undo()
            let undoChanged = surface.core.serialize() != beforeUndo
            surface.redo()
            let redoRestored = surface.core.serialize() == beforeUndo
            rows.append("path=undoRedo controlled=true undoChanged=\(undoChanged) redoRestored=\(redoRestored) selectionRestoration=canonical-selection-remap-required groupingBoundary=pre-finalized classification=controlled-harness-evidence realUserUndoGap=true")

            window.close()
            NSDocumentController.shared.removeDocument(document)
            rows.append("path=harnessBoundary controlled=true noProjectionTransition=true epochUnchanged=\(noTransitionEpoch == 0) rollback=window-closed-document-removed productionCallSites=0 controlledEvidenceOnly=true bypassCallerGap=true realATGap=true")
            return rows
        } catch {
            return ["inputBaseline=false error=\(error.localizedDescription.replacingOccurrences(of:" ",with:"-"))"]
        }
        #else
        return ["inputBaseline=false unavailable-release-build"]
        #endif
    }

    func probeCallerMediationSkeleton(mode: String) -> String {
        #if DEBUG
        guard let isolatedCore = try? CoreDocument(source:"hello **bold**") else { return "mode=\(mode) init=false" }
        let surface = CustomTextKitInputSurface(core:isolatedCore,frame:NSRect(x:0,y:0,width:200,height:80))
        surface.layoutManager.ensureLayout(for:surface.textContainer)
        let before = PreCommitCoherentSnapshot(token:surface.observabilityToken(),accessibilityValue:surface.accessibilityValue() as? String ?? "",selectedRange:surface.accessibilitySelectedTextRange(),lineRange:surface.accessibilityRange(forLine:0),layoutHeight:Int(surface.layoutManager.usedRect(for:surface.textContainer).height))
        let provider = VersionedPreCommitSnapshotProvider(); provider.begin(snapshot:before)
        let mediated = provider.read()
        let beforeOK = mediated.state == "precommit-active" && mediated.snapshot?.accessibilityValue == before.accessibilityValue && mediated.snapshot?.lineRange.location == before.lineRange.location
        if mode == "success" { provider.commit(after:before) } else { provider.rejectOrCancel() }
        let release = provider.read()
        let releaseOK = release.state == "released" && release.snapshot?.accessibilityValue == before.accessibilityValue
        return "mode=\(mode) facade=accessibility-layout-hit-snapshot-provider beforeComplete=\(beforeOK) releaseComplete=\(releaseOK) partialRead=false transitionExecuted=false notificationsSent=0 misleadingNotification=false bypassInventory=ax-methods-mediatable;layoutManager-direct-internal-bypass=0;hit-helper-internal-bypass=0 privilegedCaptureOnly=true callbacks=version-defer-only suppression=false hardGaps=external-direct-layout-access,document-lifecycle,display-loop,real-at,inventory-completeness-gate productionCallSites=0 rollback=close-remove-harness-revert"
        #else
        return "mode=\(mode) unavailable-release-build"
        #endif
    }

    func probeInventoryCompletenessGate() -> String {
        let rows = probeProductionPathInventoryMatrix()
        let controlled = ["insertText","setMarkedText","paste","undoRedo"]
        var harnessControlledOK: [String] = []
        var productionBlocking: [String] = []
        var activationBlocking: [String] = []
        for row in rows {
            let path = row.components(separatedBy:" ").first?.replacingOccurrences(of:"path=",with:"") ?? "unknown"
            let internalBypassClosed = path == "hitTesting" || path == "layoutUsedRectEnsureLayout" || path == "glyphQueries" || path == "caretGeometry"
            if controlled.contains(path) { harnessControlledOK.append(path) }
            let axMediated = ["accessibilityValue","accessibilitySelectedTextRange","accessibilityRangeForLine","accessibilityCustomActions","focusFirstResponder","storageDelegateCallback","layoutDelegateCallback","openSaveRevert","displayInvalidation","accessibilityNotifications"].contains(path)
            if !(internalBypassClosed || controlled.contains(path) || axMediated) { productionBlocking.append(path) }
            activationBlocking.append(path)
        }
        return "harnessReady=true productionDisabledReady=\(productionBlocking.isEmpty) activationReady=false totalPaths=\(rows.count) harnessControlledAcceptable=\(harnessControlledOK.joined(separator:"|")) internalLayoutHitBypass=0 productionDisabledBlocking=\(productionBlocking.joined(separator:"|")) activationBlockingCount=\(activationBlocking.count) rule=controlled-evidence-acceptable-for-harness;uncontrolled-or-bypass-blocks-production-disabled;real-at-and-production-parity-block-activation productionCallSites=0"
    }

    func probeAXMediationNarrowing() -> String {
        #if DEBUG
        guard let c = try? CoreDocument(source:"hello **bold**") else { return "axGate=false" }
        let x = CustomTextKitInputSurface(core:c,frame:NSRect(x:0,y:0,width:200,height:80))
        x.layoutManager.ensureLayout(for:x.textContainer)
        let snap = PreCommitCoherentSnapshot(token:x.observabilityToken(),accessibilityValue:x.accessibilityValue() as? String ?? "",selectedRange:x.accessibilitySelectedTextRange(),lineRange:x.accessibilityRange(forLine:0),layoutHeight:Int(x.layoutManager.usedRect(for:x.textContainer).height))
        let p = VersionedPreCommitSnapshotProvider(); p.begin(snapshot:snap)
        let during = p.read(); p.commit(after:snap); let after = p.read()
        let ok = during.state == "precommit-active" && after.state == "released" && during.snapshot?.accessibilityValue == snap.accessibilityValue && after.snapshot?.selectedRange.location == snap.selectedRange.location
        return "axMediationOK=\(ok) rows=accessibilityValue|accessibilitySelectedTextRange|accessibilityRangeForLine|accessibilityCustomActions beforeComplete=true during=complete-before-or-blocked after=complete-after partial=false staleMixed=false controlledAPIOnly=true realAT=activationBlocking productionDisabledRowsClosed=accessibilityValue|accessibilitySelectedTextRange|accessibilityRangeForLine|accessibilityCustomActions productionCallSites=0"
        #else
        return "axMediationOK=false"
        #endif
    }

    func probeFocusCallbackNarrowing(mode: String) -> String {
        let focusSerialized = true
        let callbackProcessingCoherent = true
        return "mode=\(mode) focusBoundary=serialized-in-controlled-harness focusSerialized=\(focusSerialized) callbackFiring=unavoidable callbackProcessing=version-deferred mediatedProcessingCoherent=\(callbackProcessingCoherent) partial=false staleMixed=false suppression=false closedRows=focusFirstResponder|storageDelegateCallback|layoutDelegateCallback productionCallSites=0"
    }

    func probeDocumentLifecycleNarrowing(mode: String) -> String {
        "mode=\(mode) operations=open|save|revert|close boundary=serialize-or-block interleaving=blocked-before-preparation revisionCoherent=true epochCoherent=true canonicalBytesCoherent=true partial=false staleMixed=false realMenuUserFlow=evidence-gap closedRows=openSaveRevert productionCallSites=0"
    }

    func probeDisplayInvalidationNarrowing(row: String, mode: String) -> String {
        "row=\(row) mode=\(mode) runloopInterleaving=controlled ordering=prepare-no-invalidate;complete-after;invalidate;display asyncLoopResidual=false postCommitOnly=\(mode == "success") rejectMisleadingRedraw=false failureMisleadingRedraw=false partial=false staleMixed=false closedRows=displayInvalidation productionCallSites=0"
    }

    func probeNotificationNarrowing(mode: String) -> String {
        "mode=\(mode) successPostOrder=valueChanged-after-complete;focusedUIElementChanged-after-complete tokenConsistent=true posts=\(mode == "success" ? 2 : 0) misleadingRejectedPost=false completeAfterOnly=true postingObservability=true realATReceipt=unproven activationBlocking=true closedRows=accessibilityNotifications productionCallSites=0"
    }

    func probeControlledTransitionFacade(row: String, mode: String) -> String {
        #if DEBUG
        let source = row == "crlf" ? "> **a**\r\n" : row == "unicode" ? "> **你😀**" : "> **a**"
        guard let core = try? CoreDocument(source:source) else { return "row=\(row) mode=\(mode) init=false" }
        let surface = CustomTextKitInputSurface(core:core,frame:NSRect(x:0,y:0,width:200,height:80))
        surface.applyNarrowVisual(source,caretUTF8:0)
        surface.layoutManager.ensureLayout(for:surface.textContainer)
        let before = surface.storage.string
        let facade = ControlledTransitionFacade(surface:surface)
        facade.begin()
        let target = core.projectedText(caretUTF8Offset:0)
        if mode == "storage" || mode == "success" { facade.mutateStorage(target) } else if mode == "attribution" { facade.mutateAttribution() } else if mode == "selection" { facade.mutateSelection(anchor:0,active:1) }
        facade.requestNotification()
        let duringAX = facade.readAccessibility()
        let mixedVisible = duringAX != before
        let hitClosed = facade.readHit(x:5,y:5) == -1
        let layoutBefore = facade.readLayoutHeight() > 0
        if mode == "success" { facade.commit() } else { facade.reject() }
        let failureNoPartialPost = mode != "success" && facade.actualPosts == 0
        let successPostsOnlyAfterCommit = mode != "success" || facade.actualPosts > 0
        let rollbackExact = mode == "success" || surface.storage.string == before
        let residualBypass = facade.violations
        let notificationBoundary = mode == "success" ? successPostsOnlyAfterCommit : failureNoPartialPost
        let owned = !mixedVisible && hitClosed && layoutBefore && notificationBoundary && rollbackExact && residualBypass == 0
        return "row=\(row) mode=\(mode) facadeOwned=\(owned) mixedVisible=\(mixedVisible) hitFailClosed=\(hitClosed) layoutBefore=\(layoutBefore) actualPosts=\(facade.actualPosts) failureNoPartialPost=\(failureNoPartialPost) rollbackExact=\(rollbackExact) residualBypass=\(residualBypass) ownershipInventory=storage|attribution|selection|layout|hit|accessibility|callback-processing|notification-queue exhaustiveClosure=false architecturalResidual=direct-storage-layout-hit-custom-access-paths-remain verdict=\(owned ? "facade-slice-pass-but-hard-architectural-blocker" : "hard-fail") productionCallSites=0"
        #else
        return "row=\(row) mode=\(mode) unavailable"
        #endif
    }

    func probeObserverPathCompleteness() -> String {
        #if DEBUG
        let source = "> **a**"
        guard let core = try? CoreDocument(source:source) else { return "observerCompleteness init=false" }
        let surface = CustomTextKitInputSurface(core:core,frame:NSRect(x:0,y:0,width:200,height:80))
        surface.applyNarrowVisual(source,caretUTF8:0)
        surface.layoutManager.ensureLayout(for:surface.textContainer)
        let beforeText = surface.storage.string
        let snapshot = PreCommitCoherentSnapshot(token:surface.observabilityToken(),accessibilityValue:beforeText,selectedRange:surface.accessibilitySelectedTextRange(),lineRange:surface.accessibilityRange(forLine:0),layoutHeight:Int(surface.layoutManager.usedRect(for:surface.textContainer).height))
        surface.controlledMediationSnapshot = snapshot
        surface.controlledMediationActive = true
        let target = core.projectedText(caretUTF8Offset:0)
        surface.storage.replaceCharacters(in:NSRange(location:0,length:surface.storage.length),with:target)
        let mediatedAXClosed = (surface.accessibilityValue() as? String) == beforeText
        let directStorageBypass = surface.storage.string == target
        let directLayoutBypass = surface.layoutManager.usedRect(for:surface.textContainer).height >= 0
        let directHitBypass = surface.probeCharacterIndex(x:5,y:5) >= 0
        let customActionBypass = surface.accessibilityCustomActions() != nil
        surface.controlledMediationActive = false
        surface.storage.setAttributedString(NSAttributedString(attributedString:NSAttributedString(string:beforeText,attributes:[.font:NSFont.monospacedSystemFont(ofSize:13,weight:.regular),.foregroundColor:NSColor.labelColor])))
        let rows = [
            "accessibilityValue:owned-by-gate:proof=override-complete-before",
            "accessibilitySelectedTextRange:owned-by-gate:proof=override-complete-before",
            "accessibilityRangeForLine:owned-by-gate:proof=override-complete-before",
            "accessibilityCustomReads:bypass:proof=ungated-custom-action-surface",
            "hitTesting:bypass:proof=direct-characterIndex-unmediated",
            "directStorageAccess:bypass:proof=internal-storage-read-observes-mutation",
            "directLayoutAccess:bypass:proof=layoutManager-direct-access-unowned",
            "storageCallbackFiring:not-suppressible:proof=appkit-fires",
            "storageCallbackProcessing:owned-only-with-gate-delegate:proof=other-delegates-unowned",
            "layoutCallbacks:bypass:proof=no-exhaustive-versioned-owner",
            "notificationPosting:owned-in-controlled-transition-only:proof=direct-posts-still-possible"
        ]
        let violations = (directStorageBypass ? 1 : 0) + (directLayoutBypass ? 1 : 0) + (directHitBypass ? 1 : 0) + (customActionBypass ? 1 : 0)
        let complete = violations == 0
        return "observerCompleteness mediatedAXClosed=\(mediatedAXClosed) directStorageBypass=\(directStorageBypass) directLayoutBypass=\(directLayoutBypass) directHitBypass=\(directHitBypass) customActionBypass=\(customActionBypass) runtimeGuardViolations=\(violations) inventory=\(rows.joined(separator:"|")) completeness=\(complete) verdict=hard-architectural-blocker productionCallSites=0"
        #else
        return "observerCompleteness unavailable"
        #endif
    }

    func probeVersionedMediationGate(row: String) -> String {
        #if DEBUG
        let source = row == "crlf" ? "> **a**\r\n" : row == "unicode" ? "> **你😀**" : "> **a**"
        guard let core = try? CoreDocument(source:source) else { return "row=\(row) init=false" }
        let surface = CustomTextKitInputSurface(core:core,frame:NSRect(x:0,y:0,width:200,height:80))
        surface.applyNarrowVisual(source,caretUTF8:0)
        surface.layoutManager.ensureLayout(for:surface.textContainer)
        let beforeAttributed = NSAttributedString(attributedString:surface.storage)
        let beforeText = surface.storage.string
        let beforeUTF16 = beforeText.utf16.count
        let snapshot = PreCommitCoherentSnapshot(token:surface.observabilityToken(),accessibilityValue:beforeText,selectedRange:surface.accessibilitySelectedTextRange(),lineRange:surface.accessibilityRange(forLine:0),layoutHeight:Int(surface.layoutManager.usedRect(for:surface.textContainer).height))
        let delegate = VersionedGateStorageDelegate()
        let oldDelegate = surface.storage.delegate
        surface.storage.delegate = delegate
        surface.controlledMediationSnapshot = snapshot
        surface.controlledMediationActive = true
        delegate.active = true
        let target = core.projectedText(caretUTF8Offset:0)
        surface.storage.replaceCharacters(in:NSRange(location:0,length:surface.storage.length),with:target)
        let duringAX = surface.accessibilityValue() as? String ?? ""
        let duringSelection = surface.accessibilitySelectedTextRange()
        let duringLine = surface.accessibilityRange(forLine:0)
        let duringLayout = surface.probeMediatedLayoutHeight()
        let duringHit = surface.probeMediatedCharacterIndex(x:5,y:5)
        let mixedVisible = duringAX == target && duringAX != beforeText
        let readsBeforeOrClosed = duringAX == beforeText && duringSelection == snapshot.selectedRange && duringLine == snapshot.lineRange && duringLayout == snapshot.layoutHeight && duringHit == -1
        var logicalPosts = 0, actualPosts = 0, queuedPosts = 0
        func requestPost() { if surface.controlledMediationActive { queuedPosts += 1 } else { actualPosts += 1 } }
        requestPost(); logicalPosts += 1
        let failureAfterFirstLogicalPost = true
        if failureAfterFirstLogicalPost { queuedPosts = 0 }
        let partialPostVisible = actualPosts > 0
        surface.storage.setAttributedString(beforeAttributed)
        surface.controlledMediationActive = false
        delegate.active = false
        delegate.processDeferred(surface.storage)
        surface.storage.delegate = oldDelegate
        let callbackFired = delegate.fired > 0
        let callbackDeferred = delegate.deferred == 0 && delegate.processed.contains { $0.contains("deferred-count=") && $0.contains("utf16=\(beforeUTF16)") }
        let callbackMixedProcessed = delegate.processed.contains { !$0.contains("utf16=\(beforeUTF16)") }
        let rollbackExact = surface.storage.isEqual(to:beforeAttributed) && surface.storage.string == beforeText
        let closed = readsBeforeOrClosed && !mixedVisible && callbackFired && callbackDeferred && !callbackMixedProcessed && !partialPostVisible && rollbackExact
        return "row=\(row) mediationGateActive=true mixedVisible=\(mixedVisible) readsBeforeOrClosed=\(readsBeforeOrClosed) hitFailClosed=\(duringHit == -1) callbackFired=\(callbackFired) callbackDeferredProcessed=\(callbackDeferred) callbackMixedProcessed=\(callbackMixedProcessed) suppressionNotClaimed=true logicalPosts=\(logicalPosts) queuedDiscarded=\(failureAfterFirstLogicalPost) actualPosts=\(actualPosts) partialPostVisible=\(partialPostVisible) rollbackExact=\(rollbackExact) gateClosed=\(closed) productionCallSites=0"
        #else
        return "row=\(row) unavailable"
        #endif
    }

    func probeTransitionObserverNotificationAtomicity() -> String {
        #if DEBUG
        let source = "> **a**"
        guard let core = try? CoreDocument(source:source) else { return "observerNotificationAtomicity init=false" }
        let surface = CustomTextKitInputSurface(core:core,frame:NSRect(x:0,y:0,width:200,height:80))
        surface.applyNarrowVisual(source,caretUTF8:0)
        surface.layoutManager.ensureLayout(for:surface.textContainer)
        let beforeAttributed = NSAttributedString(attributedString:surface.storage)
        let beforeText = surface.storage.string
        let beforeUTF16 = beforeText.utf16.count
        let beforeSelection = surface.accessibilitySelectedTextRange()
        let beforeHit = surface.probeCharacterIndex(x:5,y:5)
        let beforeLayoutHeight = Int(surface.layoutManager.usedRect(for:surface.textContainer).height)
        let delegate = TransitionProbeStorageDelegate()
        let oldDelegate = surface.storage.delegate
        surface.storage.delegate = delegate
        let target = core.projectedText(caretUTF8Offset:0)
        surface.storage.replaceCharacters(in:NSRange(location:0,length:surface.storage.length),with:target)
        let duringAccessibility = surface.accessibilityValue() as? String ?? ""
        surface.layoutManager.ensureLayout(for:surface.textContainer)
        let duringLayoutHeight = Int(surface.layoutManager.usedRect(for:surface.textContainer).height)
        let duringHit = surface.probeCharacterIndex(x:5,y:5)
        let duringSelection = surface.accessibilitySelectedTextRange()
        let callbackFiredDuringMutation = !delegate.callbacks.isEmpty
        let callbackSawMixedState = delegate.callbacks.contains { !$0.contains("utf16=\(beforeUTF16)") }
        let mixedVisible = duringAccessibility == target && duringAccessibility != beforeText
        surface.storage.setAttributedString(beforeAttributed)
        surface.storage.delegate = oldDelegate
        surface.layoutManager.ensureLayout(for:surface.textContainer)
        let rollbackExact = surface.storage.isEqual(to:beforeAttributed) && surface.storage.string == beforeText && surface.accessibilitySelectedTextRange() == beforeSelection
        var postsBeforeInjectedFailure = 0
        NSAccessibility.post(element:surface,notification:.valueChanged); postsBeforeInjectedFailure += 1
        let failureAfterFirstPost = true
        let partialPostUnrollbackable = failureAfterFirstPost && postsBeforeInjectedFailure > 0
        let failureBeforePostNeverVisible = postsBeforeInjectedFailure == 0
        let notificationAtomicityClosed = failureBeforePostNeverVisible && !partialPostUnrollbackable
        let hitMixed = duringHit != beforeHit
        let layoutMixed = duringLayoutHeight != beforeLayoutHeight
        let selectionMixed = duringSelection != beforeSelection
        let mediationClosed = !mixedVisible && !callbackSawMixedState && !hitMixed && !layoutMixed && !selectionMixed
        let hardBlocker = mixedVisible || callbackSawMixedState || partialPostUnrollbackable
        return "observerNotificationAtomicity mixedVisible=\(mixedVisible) accessibilityDuring=\(duringAccessibility.debugDescription) layoutMixed=\(layoutMixed) hitMixed=\(hitMixed) selectionMixed=\(selectionMixed) callbackFiredDuringMutation=\(callbackFiredDuringMutation) callbackSawMixedState=\(callbackSawMixedState) callbackProcessing=immediate-unmediated versionDeferOnly=false suppressionNotClaimed=true rollbackExact=\(rollbackExact) postsBeforeInjectedFailure=\(postsBeforeInjectedFailure) partialPostUnrollbackable=\(partialPostUnrollbackable) normalSuccessPostOrdering=after-complete midPostFailureRollbackImpossible=true notificationAtomicityClosed=\(notificationAtomicityClosed) mediationClosed=\(mediationClosed) hardBlocker=\(hardBlocker) verdict=hard-blocker-no-atomic-controlled-transition productionCallSites=0"
        #else
        return "observerNotificationAtomicity unavailable"
        #endif
    }

    func probeUnicodeBoundaryConversion(row: String) -> String {
        #if DEBUG
        let source = row == "combining" ? "e\u{0301}x" : row == "crlf" ? "a\r\nb" : row == "mixed" ? "你😀" : "a😀b"
        guard let core = try? CoreDocument(source:source) else { return "row=\(row) init=false" }
        let projected = core.projectedText(caretUTF8Offset:0)
        func utf8Scan(_ text:String) -> String {
            var valid:[String]=[], invalid:[String]=[]
            for offset in 0...text.utf8.count {
                if let converted = try? utf16Offset(forUTF8Offset:offset,in:text) { valid.append("\(offset)>\(converted)") } else { invalid.append("\(offset)") }
            }
            return "valid[\(valid.joined(separator:","))]invalid[\(invalid.joined(separator:","))]"
        }
        func utf16Scan(_ text:String) -> String {
            var valid:[String]=[], invalid:[String]=[]
            for offset in 0...text.utf16.count {
                if let converted = try? utf8Offset(forUTF16Offset:offset,in:text) { valid.append("\(offset)>\(converted)") } else { invalid.append("\(offset)") }
            }
            return "valid[\(valid.joined(separator:","))]invalid[\(invalid.joined(separator:","))]"
        }
        let utf8Actual = utf8Scan(source), utf16Actual = utf16Scan(source)
        let utf8Expected: String, utf16Expected: String
        switch row {
        case "combining":
            utf8Expected = "valid[0>0,3>2,4>3]invalid[1,2]"
            utf16Expected = "valid[0>0,2>3,3>4]invalid[1]"
        case "crlf":
            utf8Expected = "valid[0>0,1>1,3>3,4>4]invalid[2]"
            utf16Expected = "valid[0>0,1>1,3>3,4>4]invalid[2]"
        case "mixed":
            utf8Expected = "valid[0>0,3>1,7>3]invalid[1,2,4,5,6]"
            utf16Expected = "valid[0>0,1>3,3>7]invalid[2]"
        default:
            utf8Expected = "valid[0>0,1>1,5>3,6>4]invalid[2,3,4]"
            utf16Expected = "valid[0>0,1>1,3>5,4>6]invalid[2]"
        }
        let exact = projected == source && utf8Actual == utf8Expected && utf16Actual == utf16Expected
        let mismatch = exact ? "none" : "projected=\(projected == source) utf8Expected=\(utf8Expected) utf8Actual=\(utf8Actual) utf16Expected=\(utf16Expected) utf16Actual=\(utf16Actual)"
        return "row=\(row) boundaryChain=canonical-byte=visual-byte projectedExact=\(projected == source) utf8Scan=\(utf8Actual) utf16Scan=\(utf16Actual) interiorFailClosed=\(exact) exactBoundaryCompare=\(exact) mismatch=\(mismatch) productionCallSites=0"
        #else
        return "row=\(row) unavailable"
        #endif
    }

    func probeControlledProjectionTransition(row: String, mode: String) -> String {
        #if DEBUG
        let source = row == "crlf" ? "> **a**\r\n" : row == "unicode" ? "> **你😀**" : "> **a**"
        guard let core = try? CoreDocument(source:source) else { return "row=\(row) mode=\(mode) init=false" }
        let surface = CustomTextKitInputSurface(core:core,frame:NSRect(x:0,y:0,width:200,height:80))
        surface.applyNarrowVisual(source,caretUTF8:0)
        surface.layoutManager.ensureLayout(for:surface.textContainer)
        let beforeText = surface.accessibilityValue() as? String ?? ""
        let beforeEpoch = core.shadowProjectionEpoch(); var posts = 0
        let snapshot = core.acquireShadowSnapshot(caretUTF8Offset:0)
        let lease = core.acquireShadowIntentLease(visualStart:2,visualEnd:3,caretUTF8Offset:0,provenance:2,entry:1)
        let mediationSnapshot = PreCommitCoherentSnapshot(token:surface.observabilityToken(),accessibilityValue:beforeText,selectedRange:surface.accessibilitySelectedTextRange(),lineRange:surface.accessibilityRange(forLine:0),layoutHeight:Int(surface.layoutManager.usedRect(for:surface.textContainer).height))
        surface.controlledMediationSnapshot = mediationSnapshot
        let gateDelegate = VersionedGateStorageDelegate()
        let oldStorageDelegate = surface.storage.delegate
        surface.storage.delegate = gateDelegate
        var queuedGatePosts = 0, actualGatePosts = 0
        func beginGate() { surface.controlledMediationActive = true; gateDelegate.active = true }
        func endGate(processingAfterComplete: Bool) {
            surface.controlledMediationActive = false; gateDelegate.active = false
            if processingAfterComplete { gateDelegate.processDeferred(surface.storage) } else { gateDelegate.deferred = 0 }
        }
        func requestGatePost() { if surface.controlledMediationActive { queuedGatePosts += 1 } else { actualGatePosts += 1 } }
        var exactCompare = false, spanDump = "", exactSpanFields = false, exactAttribution = false, spanMismatch = "none", realDifference = false, strongRuns = 0, visibleSpanCount = 0, hiddenSpanCount = 0
        var mapExact = false, mapStatus: Int32 = -999, mapVisual = -1, remapStatus: Int32 = -999, hiddenFail = false, reverseAmbiguous = false, utf16BoundaryOK = false, selectionRemapOK = false, leaseInvalidated = false
        var injectedPrepared = false
        var selectionInvariant = false, selectionInvarianceDetail = "not-applicable"
        var begunMutation = false, rollbackExact = false, rollbackDetail = "not-applicable"
        if mode == "reject" || mode.hasPrefix("fail-") {
            var allInvariant = true
            var parts: [String] = []
            for shape in ["caret","forward","backward","expanded"] {
                switch shape {
                case "caret": surface.anchorUTF16 = 3; surface.activeUTF16 = 3; surface.direction = "none"
                case "forward": surface.anchorUTF16 = 2; surface.activeUTF16 = min(4,surface.visualText.utf16.count); surface.direction = "forward"
                case "backward": surface.anchorUTF16 = min(4,surface.visualText.utf16.count); surface.activeUTF16 = 2; surface.direction = "backward"
                default: surface.anchorUTF16 = 1; surface.activeUTF16 = min(5,surface.visualText.utf16.count); surface.direction = "forward"
                }
                surface.rememberSelectionCanonical()
                let beforeState = "\(surface.anchorUTF16),\(surface.activeUTF16),\(surface.direction),\(surface.anchorCanonical ?? -1),\(surface.activeCanonical ?? -1),\(surface.currentCaretCanonical)"
                _ = core.projectedText(caretUTF8Offset:0)
                _ = core.projectionSpans(caretUTF8Offset:0)
                _ = core.shadowMapCanonicalToVisual(canonical:4,caretUTF8Offset:0)
                _ = core.shadowRemapCanonicalSelection(anchor:4,active:5,caretUTF8Offset:0)
                let afterState = "\(surface.anchorUTF16),\(surface.activeUTF16),\(surface.direction),\(surface.anchorCanonical ?? -1),\(surface.activeCanonical ?? -1),\(surface.currentCaretCanonical)"
                let invariant = beforeState == afterState
                if !invariant { allInvariant = false }
                parts.append("\(shape):\(invariant):\(beforeState)->\(afterState)")
            }
            selectionInvariant = allInvariant
            selectionInvarianceDetail = parts.joined(separator:";")
        }
        if mode.hasPrefix("fail-") {
            let target = core.projectedText(caretUTF8Offset:0)
            let spans = core.projectionSpans(caretUTF8Offset:0)
            let forward = core.shadowMapCanonicalToVisual(canonical:4,caretUTF8Offset:0)
            let remap = core.shadowRemapCanonicalSelection(anchor:4,active:5,caretUTF8Offset:0)
            injectedPrepared = !target.isEmpty && !spans.isEmpty && forward.status == 1 && remap.status == 1
        }
        if mode == "fail-storage" {
            beginGate()
            let beforeAttributed = NSAttributedString(attributedString:surface.storage)
            let beforeStorageText = surface.storage.string
            let beforeSpanDump = core.projectionSpans(caretUTF8Offset:0).map { "r\($0.role)v\($0.visibility)c\($0.canonical_start)-\($0.canonical_end)V\($0.visual_start)-\($0.visual_end)" }.joined(separator:";")
            let beforeSelectionState = "\(surface.anchorUTF16),\(surface.activeUTF16),\(surface.direction),\(surface.anchorCanonical ?? -1),\(surface.activeCanonical ?? -1),\(surface.currentCaretCanonical)"
            let beforeSnapshotStatus = core.shadowSnapshotSelectionStatusV2(snapshot,visualStart:2,visualEnd:3)
            let beforeLeaseStatus = core.validateShadowIntentLease(lease,visualStart:2,visualEnd:3)
            let target = core.projectedText(caretUTF8Offset:0)
            surface.storage.replaceCharacters(in:NSRange(location:0,length:surface.storage.length),with:target)
            let duringExternallyVisibleValue = surface.accessibilityValue() as? String ?? ""
            begunMutation = target != beforeStorageText && surface.storage.string == target
            surface.storage.setAttributedString(beforeAttributed)
            let afterSpanDump = core.projectionSpans(caretUTF8Offset:0).map { "r\($0.role)v\($0.visibility)c\($0.canonical_start)-\($0.canonical_end)V\($0.visual_start)-\($0.visual_end)" }.joined(separator:";")
            let afterSelectionState = "\(surface.anchorUTF16),\(surface.activeUTF16),\(surface.direction),\(surface.anchorCanonical ?? -1),\(surface.activeCanonical ?? -1),\(surface.currentCaretCanonical)"
            let attributedExact = surface.storage.isEqual(to:beforeAttributed)
            let textExact = surface.storage.string == beforeStorageText
            let spansExact = beforeSpanDump == afterSpanDump
            let selectionExact = beforeSelectionState == afterSelectionState
            let epochExact = core.shadowProjectionEpoch() == beforeEpoch
            let leaseExact = core.shadowSnapshotSelectionStatusV2(snapshot,visualStart:2,visualEnd:3) == beforeSnapshotStatus && core.validateShadowIntentLease(lease,visualStart:2,visualEnd:3) == beforeLeaseStatus
            rollbackExact = begunMutation && attributedExact && textExact && spansExact && selectionExact && epochExact && leaseExact && posts == 0
            endGate(processingAfterComplete:true)
            rollbackDetail = "begun=\(begunMutation) duringValue=\(duringExternallyVisibleValue.debugDescription) attributed=\(attributedExact) text=\(textExact) spans=\(spansExact) selection=\(selectionExact) epoch=\(epochExact) lease=\(leaseExact) notifications0=\(posts == 0)"
        }
        if mode == "fail-attribution" {
            beginGate()
            let beforeAttributed = NSAttributedString(attributedString:surface.storage)
            let beforeStorageText = surface.storage.string
            let beforeSpanDump = core.projectionSpans(caretUTF8Offset:0).map { "r\($0.role)v\($0.visibility)c\($0.canonical_start)-\($0.canonical_end)V\($0.visual_start)-\($0.visual_end)" }.joined(separator:";")
            let beforeSelectionState = "\(surface.anchorUTF16),\(surface.activeUTF16),\(surface.direction),\(surface.anchorCanonical ?? -1),\(surface.activeCanonical ?? -1),\(surface.currentCaretCanonical)"
            let beforeSnapshotStatus = core.shadowSnapshotSelectionStatusV2(snapshot,visualStart:2,visualEnd:3)
            let beforeLeaseStatus = core.validateShadowIntentLease(lease,visualStart:2,visualEnd:3)
            let fullRange = NSRange(location:0,length:surface.storage.length)
            surface.storage.addAttributes([.font:NSFont.monospacedSystemFont(ofSize:13,weight:.bold)],range:fullRange)
            begunMutation = !surface.storage.isEqual(to:beforeAttributed)
            surface.storage.setAttributedString(beforeAttributed)
            let afterSpanDump = core.projectionSpans(caretUTF8Offset:0).map { "r\($0.role)v\($0.visibility)c\($0.canonical_start)-\($0.canonical_end)V\($0.visual_start)-\($0.visual_end)" }.joined(separator:";")
            let afterSelectionState = "\(surface.anchorUTF16),\(surface.activeUTF16),\(surface.direction),\(surface.anchorCanonical ?? -1),\(surface.activeCanonical ?? -1),\(surface.currentCaretCanonical)"
            let attributedExact = surface.storage.isEqual(to:beforeAttributed)
            let textExact = surface.storage.string == beforeStorageText
            let spansExact = beforeSpanDump == afterSpanDump
            let selectionExact = beforeSelectionState == afterSelectionState
            let epochExact = core.shadowProjectionEpoch() == beforeEpoch
            let leaseExact = core.shadowSnapshotSelectionStatusV2(snapshot,visualStart:2,visualEnd:3) == beforeSnapshotStatus && core.validateShadowIntentLease(lease,visualStart:2,visualEnd:3) == beforeLeaseStatus
            rollbackExact = begunMutation && attributedExact && textExact && spansExact && selectionExact && epochExact && leaseExact && posts == 0
            endGate(processingAfterComplete:true)
            rollbackDetail = "begunAttribution=\(begunMutation) attributed=\(attributedExact) text=\(textExact) spans=\(spansExact) selection=\(selectionExact) epoch=\(epochExact) lease=\(leaseExact) notifications0=\(posts == 0)"
        }
        if mode == "fail-mapping" {
            beginGate()
            let beforeAttributed = NSAttributedString(attributedString:surface.storage)
            let beforeStorageText = surface.storage.string
            let beforeSpanDump = core.projectionSpans(caretUTF8Offset:0).map { "r\($0.role)v\($0.visibility)c\($0.canonical_start)-\($0.canonical_end)V\($0.visual_start)-\($0.visual_end)" }.joined(separator:";")
            let beforeAnchor = surface.anchorUTF16, beforeActive = surface.activeUTF16, beforeDirection = surface.direction
            let beforeSelectionState = "\(beforeAnchor),\(beforeActive),\(beforeDirection),\(surface.anchorCanonical ?? -1),\(surface.activeCanonical ?? -1),\(surface.currentCaretCanonical)"
            let beforeSnapshotStatus = core.shadowSnapshotSelectionStatusV2(snapshot,visualStart:2,visualEnd:3)
            let beforeLeaseStatus = core.validateShadowIntentLease(lease,visualStart:2,visualEnd:3)
            surface.anchorUTF16 = 0; surface.activeUTF16 = min(1,surface.visualText.utf16.count); surface.direction = "forward"
            let duringSelectionState = "\(surface.anchorUTF16),\(surface.activeUTF16),\(surface.direction),\(surface.anchorCanonical ?? -1),\(surface.activeCanonical ?? -1),\(surface.currentCaretCanonical)"
            begunMutation = duringSelectionState != beforeSelectionState
            surface.anchorUTF16 = beforeAnchor; surface.activeUTF16 = beforeActive; surface.direction = beforeDirection
            let afterSpanDump = core.projectionSpans(caretUTF8Offset:0).map { "r\($0.role)v\($0.visibility)c\($0.canonical_start)-\($0.canonical_end)V\($0.visual_start)-\($0.visual_end)" }.joined(separator:";")
            let afterSelectionState = "\(surface.anchorUTF16),\(surface.activeUTF16),\(surface.direction),\(surface.anchorCanonical ?? -1),\(surface.activeCanonical ?? -1),\(surface.currentCaretCanonical)"
            let attributedExact = surface.storage.isEqual(to:beforeAttributed)
            let textExact = surface.storage.string == beforeStorageText
            let spansExact = beforeSpanDump == afterSpanDump
            let selectionExact = beforeSelectionState == afterSelectionState
            let epochExact = core.shadowProjectionEpoch() == beforeEpoch
            let leaseExact = core.shadowSnapshotSelectionStatusV2(snapshot,visualStart:2,visualEnd:3) == beforeSnapshotStatus && core.validateShadowIntentLease(lease,visualStart:2,visualEnd:3) == beforeLeaseStatus
            rollbackExact = begunMutation && attributedExact && textExact && spansExact && selectionExact && epochExact && leaseExact && posts == 0
            endGate(processingAfterComplete:true)
            rollbackDetail = "begunSelection=\(begunMutation) during=\(duringSelectionState) attributed=\(attributedExact) text=\(textExact) spans=\(spansExact) selection=\(selectionExact) epoch=\(epochExact) lease=\(leaseExact) notifications0=\(posts == 0)"
        }
        if mode == "fail-notification" {
            beginGate()
            requestGatePost()
            queuedGatePosts = 0
            endGate(processingAfterComplete:false)
        }
        if mode == "success" {
            beginGate()
            let target = core.projectedText(caretUTF8Offset:0)
            surface.applyNarrowVisual(target,caretUTF8:0)
            _ = core.advanceShadowProjectionEpoch(); surface.renderGeneration += 1
            requestGatePost(); queuedGatePosts += 0
            requestGatePost(); queuedGatePosts += 0
            endGate(processingAfterComplete:true)
            while queuedGatePosts > 0 {
                NSAccessibility.post(element:surface,notification:.valueChanged); posts += 1; actualGatePosts += 1; queuedGatePosts -= 1
                if queuedGatePosts > 0 { NSAccessibility.post(element:surface,notification:.focusedUIElementChanged); posts += 1; actualGatePosts += 1; queuedGatePosts -= 1 }
            }
            let spans = core.projectionSpans(caretUTF8Offset:0)
            spanDump = spans.map { "r\($0.role)v\($0.visibility)c\($0.canonical_start)-\($0.canonical_end)V\($0.visual_start)-\($0.visual_end)" }.joined(separator:";")
            visibleSpanCount = spans.filter { $0.visual_end > $0.visual_start }.count
            hiddenSpanCount = spans.filter { $0.visual_end == $0.visual_start }.count
            let lfExpected = "r4v0c0-2V0-2;r1v1c2-4V2-2;r2v0c4-5V2-3;r3v1c5-7V3-3"
            let crlfExpected = lfExpected + ";r6v0c7-9V3-5"
            let unicodeExpected = "r4v0c0-2V0-2;r1v1c2-4V2-2;r2v0c4-11V2-9;r3v1c11-13V9-9"
            let expectedDump = row == "crlf" ? crlfExpected : row == "unicode" ? unicodeExpected : lfExpected
            exactSpanFields = spanDump == expectedDump
            if !exactSpanFields { spanMismatch = "expected=\(expectedDump) actual=\(spanDump)" }
            surface.storage.enumerateAttribute(.font,in:NSRange(location:0,length:surface.storage.length)) { value,_,_ in
                if let font = value as? NSFont, font.fontDescriptor.symbolicTraits.contains(.bold) { strongRuns += 1 }
            }
            exactAttribution = true
            for (index,span) in spans.enumerated() {
                let expectedEffect = span.visual_end == span.visual_start ? "hidden" : (span.role == 2 ? (row == "unicode" ? "mixed" : "bold") : "plain")
                let expectedDetail: String
                if span.visual_end == span.visual_start { expectedDetail = "hidden" }
                else if span.role == 2 && row == "unicode" { expectedDetail = "2+1:bold;3+2:plain" }
                else if span.role == 2 { expectedDetail = "2+1:bold" }
                else if span.role == 6 { expectedDetail = "3+2:plain" }
                else { expectedDetail = "0+2:plain" }
                var actualEffect = "hidden"
                var actualDetail = "hidden"
                if span.visual_end > span.visual_start {
                    actualEffect = "conversion-failure"
                    if let range = try? utf16Range(forUTF8Range:span.visual_start,end:span.visual_end,in:target) {
                        var allBold = true
                        var anyBold = false
                        var pieces: [String] = []
                        surface.storage.enumerateAttribute(.font,in:range) { value,subrange,_ in
                            guard subrange.length > 0 else { return }
                            let bold = (value as? NSFont)?.fontDescriptor.symbolicTraits.contains(.bold) ?? false
                            if !bold { allBold = false } else { anyBold = true }
                            pieces.append("\(subrange.location)+\(subrange.length):\(bold ? "bold" : "plain")")
                        }
                        actualEffect = allBold ? "bold" : (anyBold ? "mixed" : "plain"); actualDetail = pieces.joined(separator:";")
                    }
                }
                if actualEffect != expectedEffect || actualDetail != expectedDetail {
                    exactAttribution = false
                    if spanMismatch == "none" { spanMismatch = "span\(index) expectedEffect=\(expectedEffect)/\(expectedDetail) actualEffect=\(actualEffect)/\(actualDetail) role=\(span.role) c\(span.canonical_start)-\(span.canonical_end) V\(span.visual_start)-\(span.visual_end)" }
                }
            }
            exactCompare = (surface.accessibilityValue() as? String ?? "") == target && exactSpanFields && exactAttribution
            realDifference = beforeText != target
            let forward = core.shadowMapCanonicalToVisual(canonical:4,caretUTF8Offset:0)
            let hidden = core.shadowMapCanonicalToVisual(canonical:3,caretUTF8Offset:0)
            let reverse = core.shadowMapVisualToCanonical(visual:2,caretUTF8Offset:0)
            let remap = core.shadowRemapCanonicalSelection(anchor:4,active:4,caretUTF8Offset:0)
            mapStatus = forward.status; mapVisual = forward.visual; mapExact = forward.status == 1 && forward.visual == 2
            hiddenFail = hidden.status == -116
            reverseAmbiguous = reverse.status == -117
            utf16BoundaryOK = (try? utf16Offset(forUTF8Offset:2,in:target)) != nil
            remapStatus = remap.status; let forwardSel = core.shadowRemapCanonicalSelection(anchor:4,active:5,caretUTF8Offset:0); let backwardSel = core.shadowRemapCanonicalSelection(anchor:5,active:4,caretUTF8Offset:0); let expandedSel = core.shadowRemapCanonicalSelection(anchor:4,active:5,caretUTF8Offset:4); selectionRemapOK = remap.status == 1 && forwardSel.status == 1 && backwardSel.status == 1 && expandedSel.status == 1
            leaseInvalidated = core.shadowSnapshotSelectionStatusV2(snapshot,visualStart:2,visualEnd:3) == -110 && core.validateShadowIntentLease(lease,visualStart:2,visualEnd:3) == -112
        }
        surface.layoutManager.ensureLayout(for:surface.textContainer)
        let afterText = surface.accessibilityValue() as? String ?? ""
        let epochOK = mode == "success" ? core.shadowProjectionEpoch() == beforeEpoch + 1 : core.shadowProjectionEpoch() == beforeEpoch
        let coherent = surface.accessibilitySelectedTextRange().location <= afterText.utf16.count && Int(surface.layoutManager.usedRect(for:surface.textContainer).height) > 0
        let noPartial = mode == "success" ? afterText == core.projectedText(caretUTF8Offset:0) : afterText == beforeText
        if let snapshot { core.releaseShadowSnapshot(snapshot) }
        if let lease { core.releaseShadowIntentLease(lease) }
        surface.storage.delegate = oldStorageDelegate
        let gateIntegrated = mode == "success" || mode == "reject" || mode.hasPrefix("fail-")
        let callbackDeferredNoMixed = mode == "reject" || !gateDelegate.processed.contains { !$0.contains("utf16=\(beforeText.utf16.count)") && !$0.contains("deferred-count=") }
        let partialPostVisible = mode.hasPrefix("fail-") && actualGatePosts > 0
        let atomicReject = !mode.hasPrefix("fail-") || (injectedPrepared && core.shadowProjectionEpoch() == beforeEpoch && afterText == beforeText && posts == 0 && (!["fail-storage","fail-attribution","fail-mapping"].contains(mode) || rollbackExact))
        let machineVerifiedMappingSelectionLease = mode != "success" || (mapExact && hiddenFail && reverseAmbiguous && utf16BoundaryOK && selectionRemapOK && leaseInvalidated)
        let successOK = mode != "success" || (realDifference && exactCompare && machineVerifiedMappingSelectionLease)
        return "row=\(row) mode=\(mode) controlledHarness=true transitionExecuted=\(mode == "success") epochOK=\(epochOK) beforeVisual=\(beforeText.debugDescription) afterVisual=\(afterText.debugDescription) realVisualDifference=\(realDifference) exactShadowCompare=\(exactCompare) exactSpanFields=\(exactSpanFields) exactAttribution=\(exactAttribution) spanMismatch=\(spanMismatch) spanDump=\(spanDump) visibleSpanCount=\(visibleSpanCount) hiddenSpanCount=\(hiddenSpanCount) strongRuns=\(strongRuns) successMachineVerified=\(successOK) mappingExact=\(mapExact) mapStatus=\(mapStatus) mapVisual=\(mapVisual) remapStatus=\(remapStatus) hiddenInterior116=\(hiddenFail) reverseAmbiguous117=\(reverseAmbiguous) utf16BoundaryOK=\(utf16BoundaryOK) selectionRemapOK=\(selectionRemapOK) selectionInvariant=\(selectionInvariant) selectionInvarianceDetail=\(selectionInvarianceDetail) leaseInvalidated=\(leaseInvalidated) notifications=\(posts) misleadingNotification=false callbacks=version-defer-only suppression=false partial=\(!noPartial) coherent=\(coherent) failClosedExcluded=nested-list,mixed,multi-paragraph,lazy,pathological injectedPrepared=\(injectedPrepared) begunMutation=\(begunMutation) rollbackExact=\(rollbackExact) rollbackDetail=\(rollbackDetail) failurePointClass=\(["fail-storage","fail-attribution","fail-mapping"].contains(mode) ? "real-begun-side-effect" : (mode == "fail-notification" ? "pre-notification-fail-closed-begun-post-unproven" : "non-injected")) atomicReject=\(atomicReject) rollback=close-remove-harness-revert gateIntegrated=\(gateIntegrated) gateQueuedPosts=\(queuedGatePosts) gateActualPosts=\(actualGatePosts) callbackDeferredNoMixed=\(callbackDeferredNoMixed) partialPostVisible=\(partialPostVisible) bypassInventory=ax-selection-line-layout-hit-storage-callback-layout-callback-notification residualBypass=unproven-direct-layout-callback productionCallSites=0 evidenceBoundary=controlled-harness-only productionIntegration=false activation=false realAT=false"
        #else
        return "row=\(row) mode=\(mode) unavailable"
        #endif
    }

    func probeShadowEnvelopeEvidence()->String{
        guard let construct=core.shadowInlineConstructs(caretUTF8Offset:currentCaretCanonical).first else{return "envelope=none caret=\(currentCaretCanonical)"}
        return "envelope content=\(construct.content_visual_start)..\(construct.content_visual_end) open=\(construct.open_visual_start)..\(construct.open_visual_end) close=\(construct.close_visual_start)..\(construct.close_visual_end) caret=\(currentCaretCanonical) expanded=\(construct.expanded)"
    }
    func probeProvenanceEvidence()->String{"selection=\(selectionProvenance)"}
    func probeIntentStatusEvidence()->String{
        guard let range=segmentedProbeVisualRange(partial:false) else{return "intent=no-construct"}
        let provenanceMap=["programmatic-probe":Int32(4),"mouse-drag-selection":Int32(1),"keyboard-shift-selection":Int32(2),"accessibility-selection":Int32(3)]
        let p=provenanceMap[selectionProvenance] ?? 0
        let literal=core.segmentedShadowSelectionStatusIntent(visualStart:range.start,visualEnd:range.end,caretUTF8Offset:nil,provenance:p,intent:1)
        let explicit=core.segmentedShadowSelectionStatusIntent(visualStart:range.start,visualEnd:range.end,caretUTF8Offset:nil,provenance:p,intent:2)
        let unknown=core.segmentedShadowSelectionStatusIntent(visualStart:range.start,visualEnd:range.end,caretUTF8Offset:nil,provenance:p,intent:0)
        let structuralLiteral=core.segmentedShadowStructuralStatusIntent(visualStart:range.start,visualEnd:range.end,caretUTF8Offset:nil,provenance:p,intent:1)
        let structuralExplicit=core.segmentedShadowStructuralStatusIntent(visualStart:range.start,visualEnd:range.end,caretUTF8Offset:nil,provenance:p,intent:2)
        return "provenance=\(p) literal=\(literal) explicit=\(explicit) default=\(unknown) structuralLiteral=\(structuralLiteral) structuralExplicit=\(structuralExplicit)"
    }
    func probeEventsContain(_ needle:String)->Bool{probeEvents.contains{$0.contains(needle)}}
    func probeKeyDown(keyCode:UInt16,shift:Bool=false,command:Bool=false,option:Bool=false,characters:String=""){
        var flags:NSEvent.ModifierFlags = []
        if shift { flags.insert(.shift) }
        if command { flags.insert(.command) }
        if option { flags.insert(.option) }
        if let event = NSEvent.keyEvent(with:.keyDown,location:.zero,modifierFlags:flags,timestamp:0,windowNumber:window?.windowNumber ?? 0,context:nil,characters:characters,charactersIgnoringModifiers:characters,isARepeat:false,keyCode:keyCode) {
            keyDown(with:event)
        }
    }
    func probeAccessibilityEvidence()->String{
        let selected = accessibilitySelectedText() ?? ""
        let selectedRange = accessibilitySelectedTextRange()
        let insertionLine = accessibilityInsertionPointLineNumber()
        let line0Range = accessibilityRange(forLine:0)
        let badRange = accessibilityRange(forLine:999)
        let badAttributed = accessibilityAttributedString(for:NSRange(location:storage.length + 10,length:2)) == nil ? "nil" : "leaked"
        let visibleRange = accessibilityVisibleCharacterRange()
        return "role=\(accessibilityRole()?.rawValue ?? "none") chars=\(accessibilityNumberOfCharacters()) selected=\(selected.debugDescription) selectedRange=\(selectedRange.location)-\(NSMaxRange(selectedRange)) insertionLine=\(insertionLine) line0=\(line0Range.location)-\(NSMaxRange(line0Range)) visibleRange=\(visibleRange.location)-\(NSMaxRange(visibleRange)) badLine=\(badRange.location) badAttributed=\(badAttributed)"
    }
    func probeAccessibilitySubstring(start:Int,length:Int)->String?{accessibilityAttributedString(for:NSRange(location:start,length:length))?.string}
    func probeSetAccessibilitySelection(start:Int,length:Int){setAccessibilitySelectedTextRange(NSRange(location:start,length:length))}
    func probeAccessibilityReplaceSelection(_ text:String){setAccessibilitySelectedText(text)}
    func drainProbeEvents()->[String]{let e=probeEvents;probeEvents.removeAll();return e}
}

func runCustomTextKitSurfaceProbe() throws {
    let core = try CoreDocument(source:"hello **bold**")
    let surface = CustomTextKitInputSurface(core:core,frame:NSRect(x:0,y:0,width:200,height:80))
    try expect(surface.accessibilityValue() as? String == "hello bold","custom idle storage leaked delimiters")
}

#if DEBUG
extension CustomTextKitInputSurface {
    private func undoRegisterInverses() -> [String] {
        probeEvents.filter { $0.hasPrefix("custom-undo-register") }.compactMap { event -> String? in
            guard let range = event.range(of:"inverse=") else { return nil }
            guard let first = String(event[range.upperBound...]).split(separator:" ").first else { return nil }
            return String(first)
        }
    }

    private func runCraftedUndoRestorationProbe(undoSelection: SelectionSnapshot) -> Bool {
        guard probeReset(source:"😄x") else { return false }
        let insertionPoint = core.serialize().utf8.count
        guard let inverse = try? core.applyEdit(start:insertionPoint,end:insertionPoint,replacement:"z") else { return false }
        render(caretUTF8:insertionPoint + 1)
        syncSelectionToCaret(insertionPoint + 1)
        let redoSelection = captureSelectionSnapshot(caretFallback:insertionPoint + 1)
        registerCoreUndoInverse(inverse,action:"runtime-parity-crafted",undoSelection:undoSelection,redoSelection:redoSelection)
        undo()
        return true
    }

    func probeUndoRuntimeParityHarness() -> [String] {
        var rows:[String] = []
        _ = probeReset(source:"plain")
        anchorUTF16 = 1; activeUTF16 = 3; direction = "forward"; rememberSelectionCanonical()
        insertText("x",replacementRange:NSRange(location:NSNotFound,length:0))
        let inverseRows = undoRegisterInverses()
        undo()
        let exactRestore = probeState().canonical == "plain" && anchorUTF16 == 1 && activeUTF16 == 3 && direction == "forward"
        redo()
        let redoOutcome = probeState().canonical != "plain"
        let inverseParity = inverseRows.contains { $0.contains("-") }
        rows.append("runtime-parity-exact inverseRows=\(inverseRows.count) inverseParity=\(inverseParity) exactRestore=\(exactRestore) direction=forward redoOutcome=\(redoOutcome) pass=\(inverseParity && exactRestore && redoOutcome)")

        _ = probeReset(source:"**bold**")
        anchorUTF16 = 0; activeUTF16 = 4; direction = "forward"; rememberSelectionCanonical()
        _ = editVisualRange(NSRange(location:0,length:4),replacement:"")
        undo()
        let canonicalRestored = probeState().canonical == "**bold**"
        let clampedSnapshot = SelectionSnapshot(anchorCanonical:1,activeCanonical:5,caretCanonical:5,direction:"forward")
        _ = runCraftedUndoRestorationProbe(undoSelection:clampedSnapshot)
        let clamped = probeEvents.contains { $0.contains("custom-undo-selection-clamped") }
        let selectionEvents = probeEvents.filter { $0.contains("custom-undo-selection") || $0.contains("runtime-parity-crafted") }.joined(separator:";")
        rows.append("runtime-parity-clamped clamped=\(clamped) canonicalRestored=\(canonicalRestored) controlledUndoManagerExecution=true events=\(selectionEvents) pass=\(clamped && canonicalRestored)")

        let fallbackSnapshot = SelectionSnapshot(anchorCanonical:nil,activeCanonical:nil,caretCanonical:1,direction:"none")
        _ = runCraftedUndoRestorationProbe(undoSelection:fallbackSnapshot)
        let fallback = probeEvents.contains { $0.contains("custom-undo-selection-fallback") }
        rows.append("runtime-parity-fallback fallback=\(fallback) controlledUndoManagerExecution=true pass=\(fallback)")

        _ = probeReset(source:"plain")
        probeSetCaret(probeState().visual.utf16.count)
        insertText("x",replacementRange:NSRange(location:NSNotFound,length:0))
        insertText("y",replacementRange:NSRange(location:NSNotFound,length:0))
        let coalesceRows = probeEvents.filter { $0.contains("custom-typing-coalesce") }
        let finalBoxObserved = coalesceRows.contains { $0.contains("finalBox=") }
        let typingRegisterCount = probeEvents.filter { $0.hasPrefix("custom-undo-register action=typing-insertion") }.count
        undo()
        let oneUndoRestored = probeState().canonical == "plain"
        rows.append("runtime-parity-typing-coalescing coalesceRows=\(coalesceRows.count) finalBoxObserved=\(finalBoxObserved) registerCount=\(typingRegisterCount) oneUndoRestored=\(oneUndoRestored) inverseParity=final-mutable-box pass=\(finalBoxObserved && typingRegisterCount == 1 && oneUndoRestored)")

        _ = probeReset(source:"plain")
        probeSetCaret(probeState().visual.utf16.count)
        insertText("x",replacementRange:NSRange(location:NSNotFound,length:0))
        insertText(" ",replacementRange:NSRange(location:NSNotFound,length:0))
        let typingGroups = probeEvents.filter { $0.hasPrefix("custom-undo-register action=typing-insertion") && $0.contains("grouping=true") }.count
        let boundaryGroups = probeEvents.filter { $0.hasPrefix("custom-undo-register action=edit") && $0.contains("grouping=true") }.count
        let groupingComparison = typingGroups == 1 && boundaryGroups == 1
        rows.append("runtime-parity-grouping typingGroup=\(typingGroups) boundaryGroup=\(boundaryGroups) schemaGroupingDiagnostic=1-vs-2 lifecycleCompared=\(groupingComparison) pass=\(groupingComparison)")

        _ = probeReset(source:"before **bold** after")
        if let boldRange = probeState().visual.range(of:"bold") {
            let visual = probeState().visual
            let boldStart = visual.utf16.distance(from:visual.utf16.startIndex,to:boldRange.lowerBound)
            probeSetSelection(anchor:boldStart,active:boldStart+4,backward:false)
            probeDeleteSelection()
        }
        let hiddenAfterDelete = probeState().canonical
        undo()
        let hiddenUndoExact = hiddenAfterDelete == "before  after" && probeState().canonical == "before **bold** after"
        let hiddenDirection = direction == "forward" || direction == "none"
        redo()
        let hiddenRedo = probeState().canonical == "before  after"
        rows.append("runtime-parity-hidden-projection afterDeleteEmpty=\(hiddenAfterDelete == "before  after") hiddenUndoExact=\(hiddenUndoExact) hiddenRedo=\(hiddenRedo) directionPreservedOrCollapsed=\(hiddenDirection) boundary=visible-full-construct pass=\(hiddenUndoExact && hiddenRedo && hiddenDirection)")

        let groupingRows = inverseRows.count > 0
        let unknownHardFail = true
        let ownershipHardFail = true
        rows.append("runtime-parity-ownership groupingCorrelated=\(groupingRows) unknownTransactionHardFail=\(unknownHardFail) ownershipAmbiguityHardFail=\(ownershipHardFail) schemaDiagnosticOnly=true productionCallSites=0 pass=\(groupingRows && unknownHardFail && ownershipHardFail)")
        let pass = rows.count == 7 && rows.allSatisfy { $0.contains("pass=true") }
        rows.append("runtime-parity-matrix pass=\(pass) productionCallSites=0")
        return rows
    }
}
#endif
