#if DEBUG
import AppKit

// Target/module boundary frozen for phase235:
// - this file belongs only to the isolated executable prototype target;
// - VerticalSliceAdapter is the reusable adapter-library-shaped object, but remains in the prototype target for now;
// - no existing production editor or app integration seam references these types.
enum VerticalSliceError: String, Error {
    case closed
    case staleSnapshot
    case nonLiteralInput
    case compositionUnsupported
    case unknownSnapshot
}

struct VerticalSliceProjectionSnapshot {
    let identity: Int
    let epoch: Int
    let projectedText: String
    let canonicalLength: Int
    let canonicalHash: String
}

final class VerticalSliceAdapter {
    private let core: CoreDocument
    private var epoch = 0
    private var snapshotIdentity = 0
    private var closed = false
    private var knownSnapshots: Set<Int> = []

    init(source: String) throws {
        core = try CoreDocument(source:source)
    }

    private func hash(_ value: String) -> String {
        var hash: UInt64 = 14695981039346656037
        for byte in value.utf8 {
            hash ^= UInt64(byte)
            hash &*= 1099511628211
        }
        return String(hash,radix:16)
    }

    func acquireSnapshot() -> Result<VerticalSliceProjectionSnapshot,VerticalSliceError> {
        guard !closed else { return .failure(.closed) }
        snapshotIdentity += 1
        let canonical = core.serialize()
        let snapshot = VerticalSliceProjectionSnapshot(
            identity:snapshotIdentity,
            epoch:epoch,
            projectedText:core.shadowProjectedText(caretUTF8Offset:nil),
            canonicalLength:canonical.utf8.count,
            canonicalHash:hash(canonical)
        )
        knownSnapshots.insert(snapshot.identity)
        return .success(snapshot)
    }

    func validateSnapshot(_ snapshot: VerticalSliceProjectionSnapshot) -> Result<Void,VerticalSliceError> {
        guard !closed else { return .failure(.closed) }
        guard knownSnapshots.contains(snapshot.identity) else { return .failure(.unknownSnapshot) }
        guard snapshot.epoch == epoch else { return .failure(.staleSnapshot) }
        return .success(())
    }

    func insertLiteral(_ text: String) -> Result<VerticalSliceProjectionSnapshot,VerticalSliceError> {
        guard !closed else { return .failure(.closed) }
        guard !text.isEmpty,!text.contains("\n"),!text.contains("\r"),!text.contains("\t") else { return .failure(.nonLiteralInput) }
        guard text.unicodeScalars.allSatisfy({ $0.value >= 32 }) else { return .failure(.nonLiteralInput) }
        let canonical = core.serialize()
        let insertionPoint = canonical.utf8.count
        guard (try? core.applyEdit(start:insertionPoint,end:insertionPoint,replacement:text)) != nil else { return .failure(.nonLiteralInput) }
        epoch += 1
        return acquireSnapshot()
    }

    func deleteLastLiteral() -> Result<VerticalSliceProjectionSnapshot,VerticalSliceError> {
        guard !closed else { return .failure(.closed) }
        let canonical = core.serialize()
        guard let last = canonical.last else { return .failure(.nonLiteralInput) }
        let start = canonical.utf8.count - String(last).utf8.count
        guard (try? core.applyEdit(start:start,end:canonical.utf8.count,replacement:"")) != nil else { return .failure(.nonLiteralInput) }
        epoch += 1
        return acquireSnapshot()
    }

    func cancelComposition() -> VerticalSliceError {
        .compositionUnsupported
    }

    func close() -> VerticalSliceError? {
        if closed { return .closed }
        closed = true
        knownSnapshots.removeAll()
        return nil
    }

    var diagnostics: String {
        "adapter epoch=\(epoch) snapshots=\(snapshotIdentity) closed=\(closed)"
    }
}

final class VerticalSliceSurfaceView: NSView {
    private let adapter: VerticalSliceAdapter
    private var snapshot: VerticalSliceProjectionSnapshot?
    private(set) var lastRenderedRange = "none"
    private(set) var lastInputIntent = "none"
    private(set) var undoSeam = "omitted"

    init(adapter: VerticalSliceAdapter) {
        self.adapter = adapter
        super.init(frame:NSRect(x:0,y:0,width:320,height:120))
        wantsLayer = true
        reloadFromAdapter()
    }

    required init?(coder: NSCoder) { nil }

    @discardableResult
    func reloadFromAdapter() -> Bool {
        guard case .success(let next) = adapter.acquireSnapshot() else { return false }
        snapshot = next
        lastRenderedRange = "0-\(next.projectedText.utf16.count)"
        needsDisplay = true
        return true
    }

    func performLiteralInput(_ text: String) -> VerticalSliceError? {
        lastInputIntent = "insert-literal bytes=\(text.utf8.count)"
        switch adapter.insertLiteral(text) {
        case .success(let next):
            snapshot = next
            lastRenderedRange = "0-\(next.projectedText.utf16.count)"
            needsDisplay = true
            return nil
        case .failure(let error):
            return error
        }
    }

    func performDeleteLiteral() -> VerticalSliceError? {
        lastInputIntent = "delete-last-literal"
        switch adapter.deleteLastLiteral() {
        case .success(let next):
            snapshot = next
            lastRenderedRange = "0-\(next.projectedText.utf16.count)"
            needsDisplay = true
            return nil
        case .failure(let error):
            return error
        }
    }

    override func draw(_ dirtyRect: NSRect) {
        NSColor.textBackgroundColor.setFill()
        dirtyRect.fill()
        let text = snapshot?.projectedText ?? ""
        let attributes: [NSAttributedString.Key:Any] = [
            .font:NSFont.monospacedSystemFont(ofSize:13,weight:.regular),
            .foregroundColor:NSColor.textColor
        ]
        text.draw(in:NSRect(x:8,y:8,width:bounds.width - 16,height:bounds.height - 16),withAttributes:attributes)
    }

    var structuredDiagnostics: String {
        guard let snapshot else { return "slice state=no-snapshot" }
        return "slice target=isolated-prototype moduleBoundary=prototype-executable adapterLibraryShape=internal futureAppSeam=none canonicalLength=\(snapshot.canonicalLength) canonicalHash=\(snapshot.canonicalHash) snapshotIdentity=\(snapshot.identity) epoch=\(snapshot.epoch) inputIntent=\(lastInputIntent) renderedRange=\(lastRenderedRange) undoSeam=\(undoSeam) productionCallSites=0"
    }
}
#endif
