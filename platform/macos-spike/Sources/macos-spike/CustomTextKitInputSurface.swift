import AppKit

struct CustomProbeState {
    var canonical = ""
    var visual = ""
    var anchor = 0
    var active = 0
    var direction = "none"
    var transactions = 0
    var marked = ""
}

final class CustomTextKitInputSurface: NSView, NSTextInputClient {
    private struct CompositionState { let canonicalStart: Int; let canonicalEnd: Int }

    let core: CoreDocument
    private let storage = NSTextStorage()
    private let layoutManager = NSLayoutManager()
    private let textContainer = NSTextContainer(size: NSSize(width: 720, height: 430))
    private var visualText = ""
    private var currentCaretCanonical = 0
    private var anchorUTF16 = 0
    private var activeUTF16 = 0
    private var direction = "none"
    private var composition: CompositionState?
    private var markedText = ""
    private var undoStack: [CoreEditInverse] = []
    private(set) var probeEvents: [String] = []
    var probeLog: ((String) -> Void)?

    init(core: CoreDocument, frame frameRect: NSRect) {
        self.core = core
        super.init(frame: frameRect)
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

    private func canonicalRange(forVisualRange range: NSRange) throws -> (start: Int, end: Int) {
        let start = try utf8Offset(forUTF16Offset: range.location, in: visualText)
        let end = try utf8Offset(forUTF16Offset: range.location + range.length, in: visualText)
        let r = try core.canonicalRange(forVisualStart: start, visualEnd: end, caretUTF8Offset: currentCaretCanonical)
        return (min(r.start,r.end),max(r.start,r.end))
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
        storage.beginEditing()
        if mode != "no-content-change" { storage.replaceCharacters(in: editRange, with: replacement) }
        let full = NSRange(location:0,length:visual.utf16.count)
        storage.setAttributes([.font:NSFont.monospacedSystemFont(ofSize:13,weight:.regular),.foregroundColor:NSColor.labelColor],range:full)
        for span in core.projectionSpans(caretUTF8Offset: caretUTF8) where span.visual_end > span.visual_start {
            guard let r = try? utf16Range(forUTF8Range: span.visual_start,end: span.visual_end,in: visual) else { continue }
            if span.role == 2 { storage.addAttributes([.font:NSFont.monospacedSystemFont(ofSize:13,weight:.bold)],range:r) }
            if (span.role == 1 || span.role == 3) && span.visibility == 2 { storage.addAttributes([.foregroundColor:NSColor.systemOrange],range:r) }
        }
        storage.endEditing()
        visualText = visual
        needsDisplay = true
    }

    private func render(caretUTF8: Int) {
        currentCaretCanonical = caretUTF8
        let visual = core.projectedText(caretUTF8Offset: caretUTF8)
        applyNarrowVisual(visual, caretUTF8: caretUTF8)
    }

    private func canonicalCaret() -> Int {
        (try? core.canonicalOffset(forVisualOffset: (try? utf8Offset(forUTF16Offset: activeUTF16, in: visualText)) ?? 0, caretUTF8Offset: currentCaretCanonical)) ?? 0
    }

    private func syncSelectionToCaret(_ canonical: Int) {
        guard let visualUTF8 = try? core.visualOffset(forCanonicalOffset: canonical, caretUTF8Offset: canonical),
              let utf16 = try? utf16Offset(forUTF8Offset: visualUTF8, in: visualText) else { return }
        anchorUTF16 = utf16; activeUTF16 = utf16; direction = "none"
    }

    private func editVisualRange(_ range: NSRange, replacement: String) {
        do {
            let canonical = try canonicalRange(forVisualRange: range)
            let inverse = try core.applyEdit(start: canonical.start,end: canonical.end,replacement: replacement)
            undoStack.append(inverse)
            probeEvents.append("custom-edit \(canonical.start)-\(canonical.end) replacement=\(replacement.debugDescription) inverse=\(inverse.start)-\(inverse.end):\(inverse.replacement.debugDescription)")
            let caret = canonical.start + replacement.utf8.count
            render(caretUTF8: caret)
            syncSelectionToCaret(caret)
        } catch { probeEvents.append("custom-edit-rejected:\(error)") }
    }

    override func draw(_ dirtyRect: NSRect) {
        NSColor.textBackgroundColor.setFill(); dirtyRect.fill()
        let origin = NSPoint(x:4,y:4)
        layoutManager.drawGlyphs(forGlyphRange: layoutManager.glyphRange(for: textContainer), at: origin)
        let sel = selectedVisualRange()
        if sel.length > 0 {
            NSColor.selectedTextBackgroundColor.withAlphaComponent(0.35).setFill(); localRect(forCharacterRange: sel).fill()
        }
        if !markedText.isEmpty {
            let attrs:[NSAttributedString.Key:Any]=[.font:NSFont.monospacedSystemFont(ofSize:13,weight:.regular),.underlineStyle:NSUnderlineStyle.single.rawValue,.foregroundColor:NSColor.systemBlue]
            NSAttributedString(string:markedText,attributes:attrs).draw(at:NSPoint(x:8+CGFloat(activeUTF16)*4,y:26))
        }
    }

    override func keyDown(with event: NSEvent) {
        let shift = event.modifierFlags.contains(.shift)
        switch event.keyCode {
        case 123: moveActive(-1, extend: shift, dir: "backward")
        case 124: moveActive(1, extend: shift, dir: "forward")
        case 125 where event.modifierFlags.contains(.command):
            let end = core.serialize().utf8.count
            render(caretUTF8: end)
            syncSelectionToCaret(end)
            needsDisplay = true
        case 51: editVisualRange(selectedVisualRange().length > 0 ? selectedVisualRange() : NSRange(location:max(0,activeUTF16-1),length:activeUTF16 == 0 ? 0 : 1), replacement:"")
        default: interpretKeyEvents([event])
        }
    }
    private func moveActive(_ delta:Int,extend:Bool,dir:String) {
        activeUTF16 = max(0,min(visualText.utf16.count,activeUTF16+delta))
        if extend { direction = dir } else { anchorUTF16 = activeUTF16; direction = "none" }
        let caret = canonicalCaret()
        render(caretUTF8:caret)
        if extend {
            anchorUTF16 = min(anchorUTF16,visualText.utf16.count)
            activeUTF16 = min(activeUTF16,visualText.utf16.count)
        } else {
            syncSelectionToCaret(caret)
        }
        needsDisplay = true
    }
    override func mouseDown(with event:NSEvent) {
        let point = convert(event.locationInWindow,from:nil)
        let idx = characterIndex(for: point)
        probeEvents.append("custom-mouse-down point=\(point.x),\(point.y) index=\(idx)")
        anchorUTF16=idx; activeUTF16=idx; direction="none"
        let caret = canonicalCaret()
        render(caretUTF8: caret)
        syncSelectionToCaret(caret)
        needsDisplay=true
    }
    override func mouseDragged(with event:NSEvent) {
        let point = convert(event.locationInWindow,from:nil)
        activeUTF16=characterIndex(for:point)
        direction=activeUTF16<anchorUTF16 ? "backward-mouse" : "forward-mouse"
        probeEvents.append("custom-mouse-drag point=\(point.x),\(point.y) index=\(activeUTF16) direction=\(direction)")
        needsDisplay=true
    }
    override func mouseUp(with event:NSEvent) {
        if activeUTF16 == anchorUTF16 { direction = "none" }
    }

    func insertText(_ string: Any, replacementRange: NSRange) {
        let text = (string as? NSAttributedString)?.string ?? (string as? String) ?? String(describing:string)
        probeEvents.append("custom-insert value=\(text.debugDescription)")
        if let comp = composition {
            do {
                let inverse = try core.applyEdit(start:comp.canonicalStart,end:comp.canonicalEnd,replacement:text)
                undoStack.append(inverse)
                probeEvents.append("custom-commit-marked \(comp.canonicalStart)-\(comp.canonicalEnd) replacement=\(text.debugDescription)")
                composition=nil; markedText=""
                let caret=comp.canonicalStart+text.utf8.count; render(caretUTF8:caret); syncSelectionToCaret(caret)
            } catch { probeEvents.append("custom-commit-rejected:\(error)") }
        } else {
            editVisualRange(selectedVisualRange(),replacement:text)
        }
    }
    func setMarkedText(_ string: Any, selectedRange: NSRange, replacementRange: NSRange) {
        let text = (string as? NSAttributedString)?.string ?? (string as? String) ?? String(describing:string)
        probeEvents.append("custom-set-marked value=\(text.debugDescription) replacement=\(replacementRange.location),\(replacementRange.length)")
        if text.isEmpty { cancelComposition(); return }
        if composition == nil {
            let r = replacementRange.location == NSNotFound ? selectedVisualRange() : replacementRange
            if let c = try? canonicalRange(forVisualRange:r) { composition=CompositionState(canonicalStart:c.start,canonicalEnd:c.end); probeEvents.append("custom-begin-marked \(c.start)-\(c.end)") }
        }
        markedText=text; needsDisplay=true
    }
    func unmarkText() { probeEvents.append("custom-unmark"); cancelComposition() }
    private func cancelComposition() {
        if let comp=composition { probeEvents.append("custom-cancel-marked \(comp.canonicalStart)-\(comp.canonicalEnd)") }
        composition=nil; markedText=""; needsDisplay=true
    }
    func selectedRange()->NSRange{selectedVisualRange()}
    func markedRange()->NSRange{markedText.isEmpty ? NSRange(location:NSNotFound,length:0) : NSRange(location:activeUTF16,length:markedText.utf16.count)}
    func hasMarkedText()->Bool{!markedText.isEmpty}
    func attributedSubstring(forProposedRange range:NSRange,actualRange:NSRangePointer?)->NSAttributedString?{storage.attributedSubstring(from:NSIntersectionRange(range,NSRange(location:0,length:storage.length)))}
    func validAttributesForMarkedText()->[NSAttributedString.Key]{[.font,.foregroundColor,.underlineStyle]}
    private func localRect(forCharacterRange range:NSRange)->NSRect{
        var rect = layoutManager.boundingRect(forGlyphRange:layoutManager.glyphRange(forCharacterRange:range,actualCharacterRange:nil),in:textContainer)
        rect.origin.x += 4
        rect.origin.y += 4
        return rect
    }
    func firstRect(forCharacterRange range:NSRange,actualRange:NSRangePointer?)->NSRect{
        let local = localRect(forCharacterRange:range)
        guard let window else { return local }
        return window.convertToScreen(convert(local,to:nil))
    }
    func characterIndex(for point:NSPoint)->Int{
        layoutManager.ensureLayout(for:textContainer)
        return min(visualText.utf16.count,layoutManager.characterIndex(for:NSPoint(x:point.x-4,y:point.y-4),in:textContainer,fractionOfDistanceBetweenInsertionPoints:nil))
    }
    override func accessibilityValue()->Any?{storage.string}
    @objc func copy(_ sender:Any?){let r=selectedVisualRange(); if r.length>0 {NSPasteboard.general.clearContents(); NSPasteboard.general.setString((storage.string as NSString).substring(with:r),forType:.string)}}
    func undo(){guard let inv=undoStack.popLast() else{return}; _=try?core.applyEdit(start:inv.start,end:inv.end,replacement:inv.replacement); render(caretUTF8:inv.start); syncSelectionToCaret(inv.start)}
    func probeSetCaret(_ location: Int) {
        anchorUTF16 = max(0,min(visualText.utf16.count,location)); activeUTF16 = anchorUTF16; direction = "none"
        let caret = canonicalCaret()
        render(caretUTF8: caret)
        syncSelectionToCaret(caret)
        needsDisplay = true
    }
    func probeExtendSelection(_ location: Int, backward: Bool) {
        activeUTF16 = max(0,min(visualText.utf16.count,location)); direction = backward ? "backward" : "forward"; needsDisplay = true
    }
    func probeSetSelection(anchor: Int, active: Int, backward: Bool) {
        anchorUTF16 = max(0,min(visualText.utf16.count,anchor))
        activeUTF16 = max(0,min(visualText.utf16.count,active))
        direction = backward ? "backward" : "forward"
        needsDisplay = true
    }
    func probeDeleteSelection() {
        editVisualRange(selectedVisualRange(), replacement: "")
    }
    func probeCopySelection() -> String? {
        let r = selectedVisualRange(); guard r.length > 0 else { return nil }
        return (storage.string as NSString).substring(with:r)
    }
    func probeState()->CustomProbeState{CustomProbeState(canonical:core.serialize(),visual:visualText,anchor:anchorUTF16,active:activeUTF16,direction:direction,transactions:undoStack.count,marked:markedText)}
    func drainProbeEvents()->[String]{let e=probeEvents;probeEvents.removeAll();return e}
}

func runCustomTextKitSurfaceProbe() throws {
    let core = try CoreDocument(source:"hello **bold**")
    let surface = CustomTextKitInputSurface(core:core,frame:NSRect(x:0,y:0,width:200,height:80))
    try expect(surface.accessibilityValue() as? String == "hello bold","custom idle storage leaked delimiters")
}
