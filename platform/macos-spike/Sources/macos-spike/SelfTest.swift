import Foundation

let spikeInitialDocument = """
# Title

Paragraph text.
hello **bold**
- item
[link](dest) and `code`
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

    func expectGraphemeRejection(_ body: () throws -> Int, _ message: String) throws {
        do {
            _ = try body()
            throw SelfTestFailure(message)
        } catch OffsetConversionError.insideGraphemeCluster {
        }
    }
    try expectGraphemeRejection({ try utf8Offset(forUTF16Offset: 2, in: "a😄z") }, "surrogate-interior UTF16 offset was accepted")
    try expectGraphemeRejection({ try utf8Offset(forUTF16Offset: 1, in: "e\u{301}x") }, "grapheme-interior UTF16 offset was accepted")
    try expectGraphemeRejection({ try utf16Offset(forUTF8Offset: 2, in: "😄x") }, "grapheme-interior UTF8 offset was accepted")
    try expect(utf8Offset(forUTF16Offset: 3, in: "a😄z") == 5, "valid post-emoji UTF16 boundary rejected")
    try expect(utf16Offset(forUTF8Offset: 4, in: "😄x") == 2, "valid post-emoji UTF8 boundary rejected")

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

    let idleVisual = core.projectedText(caretUTF8Offset: nil)
    try expect(!idleVisual.contains("**"), "idle projected visual text leaks strong delimiters")
    try expect(idleVisual.contains("hello bold"), "idle projected visual text missing strong content")

    let mappingCore = try CoreDocument(source: "hello **bold** 中😄")
    try expect(mappingCore.projectedText(caretUTF8Offset: nil) == "hello bold 中😄", "projected visual text mismatch")
    let canonicalBoldStart = try mappingCore.canonicalOffset(forVisualOffset: 6, caretUTF8Offset: nil)
    try expect(canonicalBoldStart == 8, "visual→canonical hidden open delimiter mapping mismatch")
    let visualBoldStart = try mappingCore.visualOffset(forCanonicalOffset: 8, caretUTF8Offset: nil)
    try expect(visualBoldStart == 6, "canonical→visual hidden open delimiter mapping mismatch")

    let visualBeforeEdit = mappingCore.projectedText(caretUTF8Offset: nil)
    let visualEndUTF8 = try utf8Offset(forUTF16Offset: visualBeforeEdit.utf16.count, in: visualBeforeEdit)
    let canonicalEnd = try mappingCore.canonicalOffset(forVisualOffset: visualEndUTF8, caretUTF8Offset: nil)
    let mappedInsertInverse = try mappingCore.applyEdit(start: canonicalEnd, end: canonicalEnd, replacement: " 好")
    try expect(mappingCore.serialize().hasSuffix(" 好"), "visual-mapped insertion did not update canonical source")
    _ = try mappingCore.applyEdit(start: mappedInsertInverse.start, end: mappedInsertInverse.end, replacement: mappedInsertInverse.replacement)
    try expect(mappingCore.serialize() == "hello **bold** 中😄", "visual-mapped inverse did not restore canonical source")
    try expect(mappingCore.projectedText(caretUTF8Offset: nil) == "hello bold 中😄", "visual projection did not restore after inverse")

    let visualForDelete = mappingCore.projectedText(caretUTF8Offset: nil)
    let boldRange = visualForDelete.range(of: "bold")!
    let boldVisualStartUTF16 = visualForDelete.utf16.distance(from: visualForDelete.utf16.startIndex, to: boldRange.lowerBound)
    let boldVisualEndUTF16 = visualForDelete.utf16.distance(from: visualForDelete.utf16.startIndex, to: boldRange.upperBound)
    let boldVisualStart = try utf8Offset(forUTF16Offset: boldVisualStartUTF16, in: visualForDelete)
    let boldVisualEnd = try utf8Offset(forUTF16Offset: boldVisualEndUTF16, in: visualForDelete)
    let deleteCanonicalRange = try mappingCore.canonicalRange(forVisualStart: boldVisualStart, visualEnd: boldVisualEnd, caretUTF8Offset: nil)
    let deleteCanonicalStart = deleteCanonicalRange.start
    let deleteCanonicalEnd = deleteCanonicalRange.end
    let visualDeleteInverse = try mappingCore.applyEdit(start: deleteCanonicalStart, end: deleteCanonicalEnd, replacement: "")
    try expect(deleteCanonicalStart == 6 && deleteCanonicalEnd == 14, "visual-mapped strong ownership expansion mismatch")
    try expect(mappingCore.serialize() == "hello  中😄", "visual-mapped delete canonical mismatch")
    _ = try mappingCore.applyEdit(start: visualDeleteInverse.start, end: visualDeleteInverse.end, replacement: visualDeleteInverse.replacement)
    try expect(mappingCore.serialize() == "hello **bold** 中😄", "visual-mapped delete inverse mismatch")

    let visualReplaceInverse = try mappingCore.applyEdit(start: deleteCanonicalStart, end: deleteCanonicalEnd, replacement: "strong")
    try expect(mappingCore.serialize() == "hello strong 中😄", "visual-mapped replace canonical mismatch")
    _ = try mappingCore.applyEdit(start: visualReplaceInverse.start, end: visualReplaceInverse.end, replacement: visualReplaceInverse.replacement)
    try expect(mappingCore.serialize() == "hello **bold** 中😄", "visual-mapped replace inverse mismatch")

    try expect(core.abiVersion() >= 3, "additive segmented-ownership ABI v3 missing")
    try expect(core.inlineConstructCount(caretUTF8Offset: nil) == 0, "legacy projection unexpectedly emits inline sidecar before migration")
    try expect(core.inlineConstructs(caretUTF8Offset: nil).isEmpty, "legacy inline sidecar write unexpectedly non-empty")

    let segmentedContainer = try CoreDocument(source: "> **a\n> b**")
    let segmentedRanges = segmentedContainer.segmentedShadowRanges(caretUTF8Offset: nil)
    let segmentedOwnershipKind: Int32 = 1
    let segmentedMarkerHoleKind: Int32 = 3
    let ownershipRanges = segmentedRanges.filter { $0.kind == segmentedOwnershipKind }.map { ($0.canonical_start, $0.canonical_end) }
    let holeRanges = segmentedRanges.filter { $0.kind == segmentedMarkerHoleKind }.map { ($0.canonical_start, $0.canonical_end) }
    try expect(ownershipRanges.map { "\($0.0)..\($0.1)" } == ["2..6", "8..11"], "Swift segmented ownership decode mismatch")
    try expect(holeRanges.map { "\($0.0)..\($0.1)" } == ["6..8"], "Swift segmented marker-hole decode mismatch")

    let shadowEnvelopes = segmentedContainer.shadowInlineConstructs(caretUTF8Offset: nil)
    try expect(shadowEnvelopes.count == 1, "Swift shadow envelope count mismatch")
    try expect(segmentedRanges.allSatisfy { $0.construct_index < shadowEnvelopes.count }, "Swift unified snapshot construct index inconsistency")
    try expect(shadowEnvelopes[0].content_visual_end >= shadowEnvelopes[0].content_visual_start, "Swift shadow envelope visual range invalid")

    let selectionRecords = segmentedContainer.segmentedShadowSelection(
        visualStart: shadowEnvelopes[0].content_visual_start,
        visualEnd: shadowEnvelopes[0].content_visual_end,
        caretUTF8Offset: nil
    )
    let selectionUnionKind: Int32 = 5
    let selectionMembershipKind: Int32 = 6
    let unionRanges = selectionRecords.filter { $0.kind == selectionUnionKind }.map { "\($0.canonical_start)..\($0.canonical_end)" }
    let membershipCount = selectionRecords.filter { $0.kind == selectionMembershipKind }.count
    try expect(unionRanges == ["2..6", "8..11"], "Swift selection-union decode mismatch")
    try expect(membershipCount == 1, "Swift selection membership count mismatch")


    let conversionText = "a中😄e\u{0301}\r\nx"
    var utf8Boundaries: [Int] = [0]
    var accumulatedUTF8 = 0
    for scalar in conversionText.unicodeScalars {
        accumulatedUTF8 += scalar.utf8.count
        utf8Boundaries.append(accumulatedUTF8)
    }
    var sawWideUTF16Difference = false
    for utf8Offset in utf8Boundaries {
        let utf16Offset = CoreDocument.visualUTF16Offset(forUTF8Offset: utf8Offset, in: conversionText)
        try expect(utf16Offset != nil, "UTF-8 to UTF-16 visual conversion failed")
        let roundtrip = CoreDocument.visualUTF8Offset(forUTF16Offset: utf16Offset!, in: conversionText)
        try expect(roundtrip == utf8Offset, "UTF-16 visual conversion roundtrip mismatch")
        sawWideUTF16Difference = sawWideUTF16Difference || utf16Offset != utf8Offset
    }
    try expect(sawWideUTF16Difference, "conversion matrix did not cover non-ASCII width differences")
    try expect(CoreDocument.visualUTF8Offset(forUTF16Offset: 3, in: "😄") == nil, "surrogate-interior UTF-16 offset unexpectedly accepted")

    let shadowVisual = segmentedContainer.shadowProjectedText(caretUTF8Offset: nil)
    let utf16Start = CoreDocument.visualUTF16Offset(forUTF8Offset: shadowEnvelopes[0].content_visual_start, in: shadowVisual)!
    let utf16End = CoreDocument.visualUTF16Offset(forUTF8Offset: shadowEnvelopes[0].content_visual_end, in: shadowVisual)!
    let utf8Start = CoreDocument.visualUTF8Offset(forUTF16Offset: utf16Start, in: shadowVisual)!
    let utf8End = CoreDocument.visualUTF8Offset(forUTF16Offset: utf16End, in: shadowVisual)!
    let convertedRecords = segmentedContainer.segmentedShadowSelection(visualStart: utf8Start, visualEnd: utf8End, caretUTF8Offset: nil)
    let convertedUnion = convertedRecords.filter { $0.kind == selectionUnionKind }.map { "\($0.canonical_start)..\($0.canonical_end)" }
    try expect(convertedUnion == unionRanges, "AppKit UTF-16 converted selection union mismatch")

    let expandedEnvelope = segmentedContainer.shadowInlineConstructs(caretUTF8Offset: 4)[0]
    let expandedRecords = segmentedContainer.segmentedShadowSelection(
        visualStart: expandedEnvelope.content_visual_start,
        visualEnd: expandedEnvelope.content_visual_end,
        caretUTF8Offset: 4
    )
    try expect(expandedRecords.filter { $0.kind == selectionMembershipKind }.count == 1, "expanded selection membership mismatch")

    let partialRecords = segmentedContainer.segmentedShadowSelection(
        visualStart: shadowEnvelopes[0].content_visual_start,
        visualEnd: shadowEnvelopes[0].content_visual_start + 1,
        caretUTF8Offset: nil
    )
    try expect(partialRecords.count == 1 && partialRecords[0].canonical_start == 4 && partialRecords[0].canonical_end == 5, "partial inside-content adapter union mismatch")
    let crossingStatus = segmentedContainer.segmentedShadowSelectionStatus(
        visualStart: 1,
        visualEnd: shadowEnvelopes[0].content_visual_start + 1,
        caretUTF8Offset: nil
    )
    try expect(crossingStatus == -5, "crossing hidden ownership was not fail-closed in adapter")

    let deleteRanges: [(start: Int, end: Int)] = [(2, 6), (8, 11)]
    let deleteInverses = try segmentedContainer.applySegmentedDelete(ranges: deleteRanges)
    try expect(segmentedContainer.serialize() == "> > ", "segmented deletion swallowed container markers or softbreak contract mismatch")
    try segmentedContainer.undoSegmentedDelete(inverses: deleteInverses)
    try expect(segmentedContainer.serialize() == "> **a\n> b**", "segmented undo inverse byte restoration mismatch")

    let unicodeContainer = try CoreDocument(source: "> **中文\n> 粗体**")
    let unicodeEnvelope = unicodeContainer.shadowInlineConstructs(caretUTF8Offset: nil)[0]
    let unicodeVisual = unicodeContainer.shadowProjectedText(caretUTF8Offset: nil)
    let unicodeStart16 = CoreDocument.visualUTF16Offset(forUTF8Offset: unicodeEnvelope.content_visual_start, in: unicodeVisual)!
    let unicodeEnd16 = CoreDocument.visualUTF16Offset(forUTF8Offset: unicodeEnvelope.content_visual_end, in: unicodeVisual)!
    let unicodeStart8 = CoreDocument.visualUTF8Offset(forUTF16Offset: unicodeStart16, in: unicodeVisual)!
    let unicodeEnd8 = CoreDocument.visualUTF8Offset(forUTF16Offset: unicodeEnd16, in: unicodeVisual)!
    let unicodeUnion = unicodeContainer.segmentedShadowSelection(visualStart: unicodeStart8, visualEnd: unicodeEnd8, caretUTF8Offset: nil)
        .filter { $0.kind == selectionUnionKind }
        .map { "\($0.canonical_start)..\($0.canonical_end)" }
    try expect(unicodeUnion == ["2..11", "13..21"], "Unicode container adapter union mismatch")

    let crlfContainer = try CoreDocument(source: "> **a\r\n> b**")
    let crlfEnvelope = crlfContainer.shadowInlineConstructs(caretUTF8Offset: nil)[0]
    let crlfUnion = crlfContainer.segmentedShadowSelection(
        visualStart: crlfEnvelope.content_visual_start,
        visualEnd: crlfEnvelope.content_visual_end,
        caretUTF8Offset: nil
    ).filter { $0.kind == selectionUnionKind }.map { "\($0.canonical_start)..\($0.canonical_end)" }
    try expect(crlfUnion == ["2..7", "9..12"], "CRLF container adapter union mismatch")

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

    try expect(measureVisualDamage(before: "hello bold", after: "hello boldX") == VisualDamage(start: 10, beforeEnd: 10, afterEnd: 11), "insert damage measurement mismatch")
    try expect(measureVisualDamage(before: "hello bold", after: "hello **bold**") == VisualDamage(start: 6, beforeEnd: 10, afterEnd: 14), "delimiter expansion damage measurement mismatch")
    try expect(measureVisualDamage(before: "same", after: "same") == nil, "unchanged visual text produced damage")

    try runCustomTextKitSurfaceProbe()

    print("macos-spike self-test: PASS")
    print("ffi-roundtrip utf16-utf8 insert-delete-replace inverse projection-idle-expanded custom-surface-marked-text: PASS")
}
