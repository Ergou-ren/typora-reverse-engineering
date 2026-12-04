import AppKit

/// Minimal custom TextKit/NSView input-surface prototype. It owns projected visual text
/// instead of canonical Markdown and exposes input-method callbacks explicitly. It is not
/// a complete editor: selection geometry, accessibility, scrolling, and incremental layout
/// remain unimplemented.
final class CustomTextKitInputSurface: NSView, NSTextInputClient {
    private let storage = NSTextStorage()
    private let layoutManager = NSLayoutManager()
    private let textContainer = NSTextContainer(size: NSSize(width: 740, height: 442))
    private var markedText = ""
    private var markedTextRange = NSRange(location: NSNotFound, length: 0)
    private var selected = NSRange(location: 0, length: 0)
    private(set) var lastCommittedText = ""

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        textContainer.lineFragmentPadding = 0
        layoutManager.addTextContainer(textContainer)
        storage.addLayoutManager(layoutManager)
    }

    required init?(coder: NSCoder) {
        nil
    }

    override var acceptsFirstResponder: Bool { true }
    override var isFlipped: Bool { true }

    func setProjectedVisualText(_ text: String) {
        storage.setAttributedString(NSAttributedString(string: text, attributes: [
            .font: NSFont.monospacedSystemFont(ofSize: 13, weight: .regular),
            .foregroundColor: NSColor.labelColor,
        ]))
        needsDisplay = true
    }

    override func draw(_ dirtyRect: NSRect) {
        NSColor.textBackgroundColor.setFill()
        dirtyRect.fill()
        layoutManager.drawGlyphs(forGlyphRange: layoutManager.glyphRange(for: textContainer), at: NSPoint(x: 4, y: 4))
        if hasMarkedText() {
            let marked = NSAttributedString(string: markedText, attributes: [
                .font: NSFont.monospacedSystemFont(ofSize: 13, weight: .regular),
                .underlineStyle: NSUnderlineStyle.single.rawValue,
            ])
            marked.draw(at: NSPoint(x: 4, y: 24))
        }
    }

    func insertText(_ string: Any, replacementRange: NSRange) {
        if let attributed = string as? NSAttributedString {
            lastCommittedText = attributed.string
        } else if let text = string as? String {
            lastCommittedText = text
        } else {
            lastCommittedText = String(describing: string)
        }
        markedText = ""
        markedTextRange = NSRange(location: NSNotFound, length: 0)
        selected = NSRange(location: replacementRange.location, length: 0)
        needsDisplay = true
    }

    func setMarkedText(_ string: Any, selectedRange: NSRange, replacementRange: NSRange) {
        if let attributed = string as? NSAttributedString {
            markedText = attributed.string
        } else if let text = string as? String {
            markedText = text
        } else {
            markedText = String(describing: string)
        }
        markedTextRange = replacementRange.location == NSNotFound ? selectedRange : replacementRange
        selected = selectedRange
        needsDisplay = true
    }

    func unmarkText() {
        markedText = ""
        markedTextRange = NSRange(location: NSNotFound, length: 0)
        needsDisplay = true
    }

    func selectedRange() -> NSRange {
        selected
    }

    func markedRange() -> NSRange {
        markedTextRange
    }

    func hasMarkedText() -> Bool {
        markedTextRange.location != NSNotFound && !markedText.isEmpty
    }

    func attributedSubstring(forProposedRange range: NSRange, actualRange: NSRangePointer?) -> NSAttributedString? {
        let bounded = NSIntersectionRange(range, NSRange(location: 0, length: storage.length))
        actualRange?.pointee = bounded
        return storage.attributedSubstring(from: bounded)
    }

    func validAttributesForMarkedText() -> [NSAttributedString.Key] {
        [.font, .foregroundColor, .underlineStyle]
    }

    func firstRect(forCharacterRange range: NSRange, actualRange: NSRangePointer?) -> NSRect {
        actualRange?.pointee = range
        let glyphRange = layoutManager.glyphRange(forCharacterRange: range, actualCharacterRange: nil)
        return layoutManager.boundingRect(forGlyphRange: glyphRange, in: textContainer)
    }

    func characterIndex(for point: NSPoint) -> Int {
        layoutManager.characterIndex(for: point, in: textContainer, fractionOfDistanceBetweenInsertionPoints: nil)
    }

    override func doCommand(by selector: Selector) {}
}

func runCustomTextKitSurfaceProbe() throws {
    let surface = CustomTextKitInputSurface(frame: NSRect(x: 0, y: 0, width: 200, height: 80))
    surface.setProjectedVisualText("hello bold")
    try expect(!surface.attributedSubstring(forProposedRange: NSRange(location: 0, length: 10), actualRange: nil)!.string.contains("**"), "custom surface storage leaked strong delimiters")
    let end = NSRange(location: 10, length: 0)
    surface.setMarkedText("zhong", selectedRange: end, replacementRange: end)
    try expect(surface.hasMarkedText(), "custom surface did not retain marked text")
    surface.insertText("中", replacementRange: surface.markedRange())
    try expect(surface.lastCommittedText == "中", "custom surface commit callback mismatch")
    try expect(!surface.hasMarkedText(), "custom surface did not clear marked text")
}
