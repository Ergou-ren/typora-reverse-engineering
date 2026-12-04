import Foundation

let spikeInitialDocument = """
# Title

Paragraph text.
hello **bold**
- item
中文 😄 text
"""

struct SelfTestFailure: Error, CustomStringConvertible {
    let description: String
    init(_ message: String) { description = message }
}

func expect(_ condition: Bool, _ message: String) throws {
    if !condition { throw SelfTestFailure(message) }
}

func runIntegrationSelfTest() throws {
    let core = try CoreDocument(source: spikeInitialDocument)
    try expect(core.serialize() == spikeInitialDocument, "FFI canonical roundtrip mismatch")

    let probe = "a中😄z"
    try expect(utf8Offset(forUTF16Offset: 0, in: probe) == 0, "UTF16 zero offset mismatch")
    try expect(utf8Offset(forUTF16Offset: 1, in: probe) == 1, "ASCII conversion mismatch")
    try expect(utf8Offset(forUTF16Offset: 2, in: probe) == 4, "CJK UTF16→UTF8 conversion mismatch")
    try expect(utf8Offset(forUTF16Offset: 4, in: probe) == 8, "emoji UTF16→UTF8 conversion mismatch")
    try expect(utf16Offset(forUTF8Offset: 8, in: probe) == 4, "emoji UTF8→UTF16 conversion mismatch")
    try expect(utf16Offset(forUTF8Offset: 9, in: probe) == 5, "post-emoji UTF8→UTF16 conversion mismatch")

    let canonical = core.serialize()
    let insertionUTF16 = canonical.utf16.count
    let insertionUTF8 = try utf8Offset(forUTF16Offset: insertionUTF16, in: canonical)
    let inverse = try core.applyEdit(start: insertionUTF8, end: insertionUTF8, replacement: " inserted 中😄")
    try expect(core.serialize().hasSuffix(" inserted 中😄"), "core insert did not become canonical authority")

    _ = try core.applyEdit(start: inverse.start, end: inverse.end, replacement: inverse.replacement)
    try expect(core.serialize() == spikeInitialDocument, "inverse undo did not restore canonical source")

    let deleteInverse = try core.applyEdit(start: 0, end: 1, replacement: "")
    try expect(!core.serialize().hasPrefix("#"), "core delete did not remove first byte")
    _ = try core.applyEdit(start: deleteInverse.start, end: deleteInverse.end, replacement: deleteInverse.replacement)
    try expect(core.serialize() == spikeInitialDocument, "delete inverse did not restore source")

    let replaceInverse = try core.applyEdit(start: 0, end: 1, replacement: "##")
    try expect(core.serialize().hasPrefix("##"), "core replace did not replace first byte")
    _ = try core.applyEdit(start: replaceInverse.start, end: replaceInverse.end, replacement: replaceInverse.replacement)
    try expect(core.serialize() == spikeInitialDocument, "replace inverse did not restore source")

    let idleSpans = core.projectionSpans(caretUTF8Offset: nil)
    let openIdle = idleSpans.first { $0.role == 1 }
    let content = idleSpans.first { $0.role == 2 }
    let closeIdle = idleSpans.first { $0.role == 3 }
    try expect(openIdle?.visibility == 1, "idle strong open delimiter is not hidden")
    try expect(content?.visibility == 0, "strong content is not visible")
    try expect(closeIdle?.visibility == 1, "idle strong close delimiter is not hidden")

    let boldLowerBound = spikeInitialDocument.range(of: "bold")!.lowerBound
    let boldStart = String(spikeInitialDocument[..<boldLowerBound]).utf8.count
    let expandedSpans = core.projectionSpans(caretUTF8Offset: boldStart + 1)
    try expect(expandedSpans.first { $0.role == 1 }?.visibility == 2, "caret-expanded strong open delimiter missing")
    try expect(expandedSpans.first { $0.role == 3 }?.visibility == 2, "caret-expanded strong close delimiter missing")

    print("macos-spike self-test: PASS")
    print("ffi-roundtrip utf16-utf8 insert-delete-replace inverse projection-idle-expanded: PASS")
}
