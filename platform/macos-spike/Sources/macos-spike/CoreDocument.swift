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

    func projectionSpans(caretUTF8Offset: Int?) -> [CoreSyntaxSpan] {
        let caret = caretUTF8Offset ?? -1
        let count = typora_core_document_projection_span_count(pointer, caret)
        guard count > 0 else { return [] }
        var spans = Array(repeating: CoreSyntaxSpan(start: 0, end: 0, role: 0, visibility: 0, block_index: 0), count: count)
        let written = typora_core_document_projection_write(pointer, caret, &spans, count)
        precondition(written >= 0, "projection write failed")
        return Array(spans.prefix(Int(written)))
    }
}
