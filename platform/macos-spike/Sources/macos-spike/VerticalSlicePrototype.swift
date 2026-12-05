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
    private(set) var inputChannel = "none"
    private var machineEvents: [String] = []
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
        inputChannel = "direct-test-method"
        machineEvents.append("input channel=direct-test-method intent=insert-literal bytes=\(text.utf8.count) appendOnly=true")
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

    override var acceptsFirstResponder: Bool { true }

    override func keyDown(with event: NSEvent) {
        guard inputEnabled else {
            lastInputIntent = "input-disabled"
            return
        }
        if event.keyCode == 51 {
            lastError = performDeleteLiteral()
            inputChannel = "event-loop-keydown"
            machineEvents.append("input channel=event-loop-keydown intent=delete-last-literal appendOnly=true")
            return
        }
        guard let characters = event.charactersIgnoringModifiers, characters.count == 1, let scalar = characters.unicodeScalars.first, scalar.value >= 32, scalar != "\u{7f}" else {
            lastInputIntent = "unsupported-nonliteral keyCode=\(event.keyCode)"
            lastError = .nonLiteralInput
            inputChannel = "event-loop-keydown"
            machineEvents.append("input channel=event-loop-keydown intent=unsupported-nonliteral appendOnly=true")
            return
        }
        lastError = performLiteralInput(characters)
        inputChannel = "event-loop-keydown"
        machineEvents.append("input channel=event-loop-keydown intent=insert-literal bytes=\(characters.utf8.count) appendOnly=true")
    }

    func pasteUnsupportedForProbe(_ sender: Any?) {
        lastInputIntent = "paste-unsupported"
        lastError = .nonLiteralInput
    }

    var inputEnabled = true
    private(set) var lastError: VerticalSliceError?

    func invalidateForClose() {
        inputEnabled = false
        snapshot = nil
        lastRenderedRange = "invalidated"
        needsDisplay = true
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

    var machineEventDiagnostics: String { machineEvents.joined(separator:"|") }

    var structuredDiagnostics: String {
        guard let snapshot else { return "slice state=no-snapshot undoSeam=omitted selection=unsupported caret=diagnostic-only inputError=\(lastError?.rawValue ?? "none") inputChannel=\(inputChannel) editingPath=append-at-end-narrow leaseLifecycle=thin-prototype-not-protocol-v1 productionCallSites=0" }
        return "slice target=isolated-prototype moduleBoundary=prototype-executable adapterLibraryShape=internal futureAppSeam=none canonicalLength=\(snapshot.canonicalLength) canonicalHash=\(snapshot.canonicalHash) snapshotIdentity=\(snapshot.identity) epoch=\(snapshot.epoch) inputIntent=\(lastInputIntent) renderedRange=\(lastRenderedRange) undoSeam=\(undoSeam) selection=unsupported caret=diagnostic-only inputError=\(lastError?.rawValue ?? "none") leaseLifecycle=thin-prototype-not-protocol-v1 productionCallSites=0"
    }
}


final class VerticalSliceWindowController: NSObject, NSWindowDelegate {
    let window: NSWindow
    let surface: VerticalSliceSurfaceView
    private let adapter: VerticalSliceAdapter
    private(set) var closeLifecycle = "open"

    init(adapter: VerticalSliceAdapter) {
        self.adapter = adapter
        surface = VerticalSliceSurfaceView(adapter:adapter)
        window = NSWindow(contentRect:NSRect(x:180,y:160,width:420,height:180),styleMask:[.titled,.closable],backing:.buffered,defer:false)
        super.init()
        window.title = "Isolated vertical slice prototype"
        window.contentView = surface
        window.delegate = self
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(surface)
    }

    func synthesizeKey(_ character: String, keyCode: UInt16 = 0) {
        guard let event = NSEvent.keyEvent(with:.keyDown,location:.zero,modifierFlags:[],timestamp:0,windowNumber:window.windowNumber,context:nil,characters:character,charactersIgnoringModifiers:character,isARepeat:false,keyCode:keyCode) else { return }
        surface.keyDown(with:event)
    }

    func closeForProbe() {
        closeLifecycle = "input-disabled"
        surface.invalidateForClose()
        closeLifecycle = adapter.close() == nil ? "input-disabled>surface-invalidated>adapter-closed" : "input-disabled>surface-invalidated>adapter-close-error"
        window.close()
    }

    func windowWillClose(_ notification: Notification) {
        if closeLifecycle == "open" {
            closeLifecycle = "external-close-not-probe-ordered"
        }
    }

    var finalDiagnostics: String {
        "realWindow entry=isolated-prototype closeLifecycle=\(closeLifecycle) machineEvents=\(surface.machineEventDiagnostics) \(surface.structuredDiagnostics) \(adapter.diagnostics)"
    }
}

#endif
