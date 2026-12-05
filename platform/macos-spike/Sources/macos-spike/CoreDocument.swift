import Foundation
import CTyporaCore

struct CoreEditInverse {
    let start: Int
    let end: Int
    let replacement: String
}

enum CoreDocumentError: Error, CustomStringConvertible {
    case invalidUTF8Input
    case nullDocument
    case ffiFailure(Int32)

    var description: String {
        switch self {
        case .invalidUTF8Input: return "input was not valid UTF-8"
        case .nullDocument: return "Rust core returned a null document"
        case .ffiFailure(let code): return "Rust core FFI failure \(code)"
        }
    }
}

final class CoreDocument {
    private let pointer: UnsafeMutableRawPointer

    init(source: String) throws {
        let bytes = Array(source.utf8)
        let created = bytes.withUnsafeBufferPointer { buffer -> UnsafeMutableRawPointer? in
            typora_core_document_parse(buffer.baseAddress, buffer.count)
        }
        guard let created else {
            throw CoreDocumentError.nullDocument
        }
        pointer = created
    }

    deinit {
        typora_core_document_free(pointer)
    }

    func serialize() -> String {
        var output = CoreByteBuffer(ptr: nil, len: 0, capacity: 0)
        let status = typora_core_document_serialize(pointer, &output)
        precondition(status == 1, "serialize failed")
        defer { typora_core_byte_buffer_free(output) }
        guard let ptr = output.ptr, output.len > 0 else { return "" }
        let bytes = Array(UnsafeBufferPointer(start: ptr, count: output.len))
        return String(decoding: bytes, as: UTF8.self)
    }

    @discardableResult
    func applyEdit(start: Int, end: Int, replacement: String) throws -> CoreEditInverse {
        var inverseStart = 0
        var inverseEnd = 0
        var inverseBuffer = CoreByteBuffer(ptr: nil, len: 0, capacity: 0)
        let replacementBytes = Array(replacement.utf8)
        let status = replacementBytes.withUnsafeBufferPointer { buffer in
            typora_core_document_apply_edit(
                pointer,
                start,
                end,
                buffer.baseAddress,
                buffer.count,
                &inverseStart,
                &inverseEnd,
                &inverseBuffer
            )
        }
        guard status == 1 else {
            throw CoreDocumentError.ffiFailure(status)
        }
        defer { typora_core_byte_buffer_free(inverseBuffer) }
        let inverseText: String
        if let ptr = inverseBuffer.ptr, inverseBuffer.len > 0 {
            inverseText = String(decoding: UnsafeBufferPointer(start: ptr, count: inverseBuffer.len), as: UTF8.self)
        } else {
            inverseText = ""
        }
        return CoreEditInverse(start: inverseStart, end: inverseEnd, replacement: inverseText)
    }


    func shadowProjectedText(caretUTF8Offset: Int?) -> String {
        var output = CoreByteBuffer(ptr: nil, len: 0, capacity: 0)
        let status = typora_core_document_shadow_projected_text(pointer, caretUTF8Offset ?? -1, &output)
        precondition(status == 1, "shadow projected text failed")
        defer { typora_core_byte_buffer_free(output) }
        guard let ptr = output.ptr, output.len > 0 else { return "" }
        return String(decoding: UnsafeBufferPointer(start: ptr, count: output.len), as: UTF8.self)
    }

    static func visualUTF8Offset(forUTF16Offset target: Int, in text: String) -> Int? {
        var utf16 = 0
        var utf8 = 0
        if target == 0 { return 0 }
        for scalar in text.unicodeScalars {
            if utf16 == target { return utf8 }
            utf16 += scalar.utf16.count
            utf8 += scalar.utf8.count
            if utf16 == target { return utf8 }
            if utf16 > target { return nil }
        }
        return target == utf16 ? utf8 : nil
    }

    static func visualUTF16Offset(forUTF8Offset target: Int, in text: String) -> Int? {
        var utf16 = 0
        var utf8 = 0
        if target == 0 { return 0 }
        for scalar in text.unicodeScalars {
            if utf8 == target { return utf16 }
            utf16 += scalar.utf16.count
            utf8 += scalar.utf8.count
            if utf8 == target { return utf16 }
            if utf8 > target { return nil }
        }
        return target == utf8 ? utf16 : nil
    }

    func canonicalRange(forVisualStart visualStart: Int, visualEnd: Int, caretUTF8Offset: Int?) throws -> (start: Int, end: Int) {
        var start = 0
        var end = 0
        let status = typora_core_document_canonical_range_for_visual(
            pointer,
            caretUTF8Offset ?? -1,
            visualStart,
            visualEnd,
            &start,
            &end
        )
        guard status == 1 else { throw CoreDocumentError.ffiFailure(status) }
        return (start, end)
    }

    func projectedText(caretUTF8Offset: Int?) -> String {
        var output = CoreByteBuffer(ptr: nil, len: 0, capacity: 0)
        let status = typora_core_document_projected_text(pointer, caretUTF8Offset ?? -1, &output)
        precondition(status == 1, "projected text failed")
        defer { typora_core_byte_buffer_free(output) }
        guard let ptr = output.ptr, output.len > 0 else { return "" }
        return String(decoding: UnsafeBufferPointer(start: ptr, count: output.len), as: UTF8.self)
    }

    func visualOffset(forCanonicalOffset canonicalOffset: Int, caretUTF8Offset: Int?) throws -> Int {
        var output = 0
        let status = typora_core_document_visual_offset_for_canonical(
            pointer,
            caretUTF8Offset ?? -1,
            canonicalOffset,
            &output
        )
        guard status == 1 else { throw CoreDocumentError.ffiFailure(status) }
        return output
    }

    func canonicalOffset(forVisualOffset visualOffset: Int, caretUTF8Offset: Int?) throws -> Int {
        var output = 0
        let status = typora_core_document_canonical_offset_for_visual(
            pointer,
            caretUTF8Offset ?? -1,
            visualOffset,
            &output
        )
        guard status == 1 else { throw CoreDocumentError.ffiFailure(status) }
        return output
    }

    func applySegmentedDelete(ranges: [(start: Int, end: Int)]) throws -> [CoreEditInverse] {
        let ordered = ranges.sorted { $0.start < $1.start }
        for pair in zip(ordered, ordered.dropFirst()) {
            guard pair.0.end <= pair.1.start else { throw CoreDocumentError.ffiFailure(-2) }
        }
        var inverses: [CoreEditInverse] = []
        for range in ordered.reversed() {
            inverses.append(try applyEdit(start: range.start, end: range.end, replacement: ""))
        }
        return inverses
    }

    func undoSegmentedDelete(inverses: [CoreEditInverse]) throws {
        for inverse in inverses.reversed() {
            _ = try applyEdit(start: inverse.start, end: inverse.end, replacement: inverse.replacement)
        }
    }

    func abiVersion() -> Int32 {
        typora_core_abi_version()
    }

    func inlineConstructCount(caretUTF8Offset: Int?) -> Int {
        typora_core_document_inline_construct_count(pointer, caretUTF8Offset ?? -1)
    }

    func inlineConstructs(caretUTF8Offset: Int?) -> [CoreInlineConstruct] {
        let caret = caretUTF8Offset ?? -1
        let count = typora_core_document_inline_construct_count(pointer, caret)
        guard count > 0 else { return [] }
        var constructs = Array(repeating: CoreInlineConstruct(family: 0, open_start: 0, open_end: 0, content_start: 0, content_end: 0, close_start: 0, close_end: 0, open_visual_start: 0, open_visual_end: 0, content_visual_start: 0, content_visual_end: 0, close_visual_start: 0, close_visual_end: 0, expanded: 0), count: count)
        let written = typora_core_document_inline_construct_write(pointer, caret, &constructs, count)
        precondition(written >= 0, "inline construct write failed")
        return Array(constructs.prefix(Int(written)))
    }

    func shadowInlineConstructs(caretUTF8Offset: Int?) -> [CoreInlineConstruct] {
        let caret = caretUTF8Offset ?? -1
        let count = typora_core_document_inline_construct_shadow_count(pointer, caret)
        guard count > 0 else { return [] }
        var constructs = Array(repeating: CoreInlineConstruct(family: 0, open_start: 0, open_end: 0, content_start: 0, content_end: 0, close_start: 0, close_end: 0, open_visual_start: 0, open_visual_end: 0, content_visual_start: 0, content_visual_end: 0, close_visual_start: 0, close_visual_end: 0, expanded: 0), count: count)
        let written = typora_core_document_inline_construct_shadow_write(pointer, caret, &constructs, count)
        precondition(written >= 0, "shadow inline construct write failed")
        return Array(constructs.prefix(Int(written)))
    }

    func segmentedShadowRanges(caretUTF8Offset: Int?) -> [CoreSegmentedRange] {
        let caret = caretUTF8Offset ?? -1
        let count = typora_core_document_segmented_shadow_range_count(pointer, caret)
        guard count > 0 else { return [] }
        var ranges = Array(repeating: CoreSegmentedRange(construct_index: 0, kind: 0, canonical_start: 0, canonical_end: 0), count: count)
        let written = typora_core_document_segmented_shadow_range_write(pointer, caret, &ranges, count)
        precondition(written >= 0, "segmented shadow range write failed")
        return Array(ranges.prefix(Int(written)))
    }

    func segmentedShadowSelectionStatus(visualStart: Int, visualEnd: Int, caretUTF8Offset: Int?) -> Int32 {
        typora_core_document_segmented_shadow_selection_count(pointer, caretUTF8Offset ?? -1, visualStart, visualEnd)
    }

    func segmentedShadowSelection(visualStart: Int, visualEnd: Int, caretUTF8Offset: Int?) -> [CoreSegmentedRange] {
        let caret = caretUTF8Offset ?? -1
        let count = segmentedShadowSelectionStatus(visualStart: visualStart, visualEnd: visualEnd, caretUTF8Offset: caretUTF8Offset)
        guard count > 0 else { return [] }
        var ranges = Array(repeating: CoreSegmentedRange(construct_index: 0, kind: 0, canonical_start: 0, canonical_end: 0), count: Int(count))
        let written = typora_core_document_segmented_shadow_selection_write(pointer, caret, visualStart, visualEnd, &ranges, Int(count))
        precondition(written >= 0, "segmented selection write failed")
        return Array(ranges.prefix(Int(written)))
    }

    func segmentedShadowStructuralDeleteStatus(visualStart: Int, visualEnd: Int, caretUTF8Offset: Int?) -> Int32 {
        typora_core_document_segmented_shadow_structural_delete_count(pointer, caretUTF8Offset ?? -1, visualStart, visualEnd)
    }

    func shadowMapCanonicalToVisual(canonical: Int, caretUTF8Offset: Int?) -> (status: Int32, visual: Int) {
        var visual = 0
        let status = typora_core_shadow_map_canonical_to_visual(pointer,caretUTF8Offset ?? -1,canonical,&visual)
        return (status,visual)
    }

    func shadowMapVisualToCanonical(visual: Int, caretUTF8Offset: Int?) -> (status: Int32, canonical: Int) {
        var canonical = 0
        let status = typora_core_shadow_map_visual_to_canonical(pointer,caretUTF8Offset ?? -1,visual,&canonical)
        return (status,canonical)
    }

    func shadowRemapCanonicalSelection(anchor: Int, active: Int, caretUTF8Offset: Int?) -> (status: Int32, anchor: Int, active: Int) {
        var visualAnchor = 0
        var visualActive = 0
        let status = typora_core_shadow_remap_canonical_selection(pointer,caretUTF8Offset ?? -1,anchor,active,&visualAnchor,&visualActive)
        return (status,visualAnchor,visualActive)
    }

    func revision() -> UInt64 {
        typora_core_document_revision(pointer)
    }

    func projectionModel() -> Int32 {
        typora_core_document_projection_model(pointer)
    }

    func validateProjectionCommit(targetModel: Int32) -> Int32 {
        typora_core_document_projection_commit_validate(pointer,targetModel)
    }

    func commitProjection(targetModel: Int32) -> Int32 {
        typora_core_document_projection_commit(pointer,targetModel)
    }

    func shadowProjectionEpoch() -> UInt64 {
        typora_core_document_shadow_projection_epoch(pointer)
    }

    func advanceShadowProjectionEpoch() -> UInt64 {
        typora_core_document_shadow_projection_epoch_advance(pointer)
    }

    func acquireShadowSnapshot(caretUTF8Offset: Int?) -> UnsafeMutableRawPointer? {
        typora_core_shadow_snapshot_acquire(pointer, caretUTF8Offset ?? -1)
    }

    func releaseShadowSnapshot(_ snapshot: UnsafeMutableRawPointer?) {
        typora_core_shadow_snapshot_release(snapshot)
    }

    func shadowSnapshotProjectionSpanCount(_ snapshot: UnsafeMutableRawPointer?) -> Int32 {
        typora_core_shadow_snapshot_projection_span_count(snapshot)
    }

    func shadowSnapshotInlineConstructCount(_ snapshot: UnsafeMutableRawPointer?) -> Int32 {
        typora_core_shadow_snapshot_inline_construct_count(snapshot)
    }

    func shadowSnapshotSegmentedRangeCount(_ snapshot: UnsafeMutableRawPointer?) -> Int32 {
        typora_core_shadow_snapshot_segmented_range_count(snapshot)
    }

    func shadowSnapshotSelectionStatusV2(_ snapshot: UnsafeMutableRawPointer?, visualStart: Int, visualEnd: Int) -> Int32 {
        typora_core_shadow_snapshot_selection_status_v2(snapshot, visualStart, visualEnd)
    }

    func segmentedShadowSelectionStatusIntent(visualStart: Int, visualEnd: Int, caretUTF8Offset: Int?, provenance: Int32, intent: Int32) -> Int32 {
        typora_core_document_segmented_shadow_selection_status_intent(pointer, caretUTF8Offset ?? -1, visualStart, visualEnd, provenance, intent)
    }

    func segmentedShadowStructuralStatusIntent(visualStart: Int, visualEnd: Int, caretUTF8Offset: Int?, provenance: Int32, intent: Int32) -> Int32 {
        typora_core_document_segmented_shadow_structural_status_intent(pointer, caretUTF8Offset ?? -1, visualStart, visualEnd, provenance, intent)
    }

    func acquireShadowIntentLease(visualStart: Int, visualEnd: Int, caretUTF8Offset: Int?, provenance: Int32, entry: Int32) -> UnsafeMutableRawPointer? {
        typora_core_shadow_intent_lease_acquire(pointer, caretUTF8Offset ?? -1, visualStart, visualEnd, provenance, entry)
    }

    func releaseShadowIntentLease(_ lease: UnsafeMutableRawPointer?) {
        typora_core_shadow_intent_lease_release(lease)
    }

    func validateShadowIntentLease(_ lease: UnsafeMutableRawPointer?, visualStart: Int, visualEnd: Int) -> Int32 {
        typora_core_shadow_intent_lease_validate(pointer, lease, visualStart, visualEnd)
    }

    func consumeShadowIntentLeaseStructuralStatus(_ lease: UnsafeMutableRawPointer?, visualStart: Int, visualEnd: Int) -> Int32 {
        typora_core_shadow_intent_lease_structural_status_consume(pointer, lease, visualStart, visualEnd)
    }

    func consumeShadowIntentLeaseSelectionStatus(_ lease: UnsafeMutableRawPointer?, visualStart: Int, visualEnd: Int) -> Int32 {
        typora_core_shadow_intent_lease_selection_status_consume(pointer, lease, visualStart, visualEnd)
    }

    func segmentedShadowSelectionStatusV2(visualStart: Int, visualEnd: Int, caretUTF8Offset: Int?) -> Int32 {
        typora_core_document_segmented_shadow_selection_status_v2(pointer, caretUTF8Offset ?? -1, visualStart, visualEnd)
    }

    func segmentedShadowStructuralDeleteStatusV2(visualStart: Int, visualEnd: Int, caretUTF8Offset: Int?) -> Int32 {
        typora_core_document_segmented_shadow_structural_delete_status_v2(pointer, caretUTF8Offset ?? -1, visualStart, visualEnd)
    }

    func segmentedShadowStructuralDelete(visualStart: Int, visualEnd: Int, caretUTF8Offset: Int?) -> [CoreSegmentedRange] {
        let caret = caretUTF8Offset ?? -1
        let count = segmentedShadowStructuralDeleteStatus(visualStart: visualStart, visualEnd: visualEnd, caretUTF8Offset: caretUTF8Offset)
        guard count > 0 else { return [] }
        var ranges = Array(repeating: CoreSegmentedRange(construct_index: 0, kind: 0, canonical_start: 0, canonical_end: 0), count: Int(count))
        let written = typora_core_document_segmented_shadow_structural_delete_write(pointer, caret, visualStart, visualEnd, &ranges, Int(count))
        precondition(written >= 0, "segmented structural delete write failed")
        return Array(ranges.prefix(Int(written)))
    }

    func shadowProjectionSpans(caretUTF8Offset: Int?) -> [CoreSyntaxSpan] {
        let caret = caretUTF8Offset ?? -1
        let count = typora_core_document_shadow_projection_span_count(pointer, caret)
        guard count > 0 else { return [] }
        var spans = Array(repeating: CoreSyntaxSpan(canonical_start: 0, canonical_end: 0, visual_start: 0, visual_end: 0, role: 0, visibility: 0, block_index: 0), count: count)
        let written = typora_core_document_shadow_projection_write(pointer, caret, &spans, count)
        precondition(written >= 0, "shadow projection write failed")
        return Array(spans.prefix(Int(written)))
    }

    func projectionSpans(caretUTF8Offset: Int?) -> [CoreSyntaxSpan] {
        let caret = caretUTF8Offset ?? -1
        let count = typora_core_document_projection_span_count(pointer, caret)
        guard count > 0 else { return [] }
        var spans = Array(repeating: CoreSyntaxSpan(canonical_start: 0, canonical_end: 0, visual_start: 0, visual_end: 0, role: 0, visibility: 0, block_index: 0), count: count)
        let written = typora_core_document_projection_write(pointer, caret, &spans, count)
        precondition(written >= 0, "projection write failed")
        return Array(spans.prefix(Int(written)))
    }
}
