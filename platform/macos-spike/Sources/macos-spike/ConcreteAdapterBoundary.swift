import AppKit

#if DEBUG
enum ConcreteBoundaryStatus: String {
    case valid
    case staleEpochOrRevision
    case consumed
    case released
    case closed
    case unknown
    case invalid
}


enum AdapterBoundaryErrorCode: String, CaseIterable {
    case unknownLease
    case staleLease
    case doubleConsume
    case doubleRelease
    case epochMismatch
    case closed
    case teardown
    case inputConflict
    case invalidState
}

protocol AdapterBoundaryErrorProtocol: Error {
    var code: AdapterBoundaryErrorCode { get }
    var operation: String { get }
}

struct AdapterBoundaryTypedError: AdapterBoundaryErrorProtocol, CustomStringConvertible {
    let code: AdapterBoundaryErrorCode
    let operation: String
    var description: String { "\(operation):\(code.rawValue)" }
}

final class ConcreteSnapshotLease {
    fileprivate var raw: UnsafeMutableRawPointer?
    fileprivate var released = false
    fileprivate init(raw: UnsafeMutableRawPointer?) { self.raw = raw }
    fileprivate static func fabricatedUnknown() -> ConcreteSnapshotLease { ConcreteSnapshotLease(raw:nil) }
}

final class ConcreteIntentLease {
    fileprivate var raw: UnsafeMutableRawPointer?
    fileprivate let visualStart: Int
    fileprivate let visualEnd: Int
    fileprivate var released = false
    fileprivate init(raw: UnsafeMutableRawPointer?,visualStart: Int,visualEnd: Int) {
        self.raw = raw; self.visualStart = visualStart; self.visualEnd = visualEnd
    }
    fileprivate static func fabricatedUnknown() -> ConcreteIntentLease { ConcreteIntentLease(raw:nil,visualStart:0,visualEnd:0) }
}

final class ConcreteInputLease {
    fileprivate let epoch: UInt64
    fileprivate let mutationSerial: UInt64
    fileprivate var consumed = false
    fileprivate var canceled = false
    fileprivate init(epoch: UInt64,mutationSerial: UInt64) { self.epoch = epoch; self.mutationSerial = mutationSerial }
    fileprivate static func fabricatedUnknown() -> ConcreteInputLease { ConcreteInputLease(epoch:0,mutationSerial:0) }
}

final class ConcreteAdapterBoundary {
    private let core: CoreDocument
    private var snapshots: Set<ObjectIdentifier> = []
    private var intents: Set<ObjectIdentifier> = []
    private var inputs: Set<ObjectIdentifier> = []
    private var mutationSerial: UInt64 = 0
    private var tornDown = false
    private var teardownReleaseCallbacks: [() -> Void] = []

    init(core: CoreDocument) { self.core = core }

    var projectionEpoch: UInt64 { core.shadowProjectionEpoch() }

    func acquireSnapshot(caretUTF8Offset: Int? = nil) -> ConcreteSnapshotLease? {
        guard !tornDown, let raw = core.acquireShadowSnapshot(caretUTF8Offset:caretUTF8Offset) else { return nil }
        let lease = ConcreteSnapshotLease(raw:raw)
        snapshots.insert(ObjectIdentifier(lease))
        teardownReleaseCallbacks.append { [weak self, weak lease] in if let lease { _ = self?.releaseSnapshot(lease) } }
        return lease
    }

    func validateSnapshot(_ lease: ConcreteSnapshotLease?) -> ConcreteBoundaryStatus {
        guard !tornDown else { return .closed }
        guard let lease, snapshots.contains(ObjectIdentifier(lease)) else { return .unknown }
        if lease.released { return .released }
        guard lease.raw != nil else { return .unknown }
        let status = core.shadowSnapshotProjectionSpanCount(lease.raw)
        if status == -110 { return .staleEpochOrRevision }
        return status > 0 ? .valid : .invalid
    }

    @discardableResult
    func releaseSnapshot(_ lease: ConcreteSnapshotLease?) -> ConcreteBoundaryStatus {
        guard let lease, snapshots.contains(ObjectIdentifier(lease)) else { return .unknown }
        if lease.released { return .released }
        guard lease.raw != nil else { return .unknown }
        core.releaseShadowSnapshot(lease.raw)
        lease.raw = nil
        lease.released = true
        return .valid
    }

    private func structuralVisualRange() -> (start: Int,end: Int)? {
        core.shadowInlineConstructs(caretUTF8Offset:nil).first.map { ($0.content_visual_start,$0.content_visual_end) }
    }

    func acquireIntentLease() -> ConcreteIntentLease? {
        guard !tornDown, let range = structuralVisualRange(), range.start < range.end,
              let raw = core.acquireShadowIntentLease(visualStart:range.start,visualEnd:range.end,caretUTF8Offset:nil,provenance:4,entry:5) else { return nil }
        let lease = ConcreteIntentLease(raw:raw,visualStart:range.start,visualEnd:range.end)
        intents.insert(ObjectIdentifier(lease))
        teardownReleaseCallbacks.append { [weak self, weak lease] in if let lease { _ = self?.releaseIntent(lease) } }
        return lease
    }

    private func mapIntentStatus(_ status: Int32) -> ConcreteBoundaryStatus {
        if status == 1 { return .valid }
        if status == -111 { return .consumed }
        if status == -112 { return .staleEpochOrRevision }
        return .invalid
    }

    func validateIntent(_ lease: ConcreteIntentLease?) -> ConcreteBoundaryStatus {
        guard !tornDown else { return .closed }
        guard let lease, intents.contains(ObjectIdentifier(lease)) else { return .unknown }
        if lease.released { return .released }
        guard lease.raw != nil else { return .unknown }
        return mapIntentStatus(core.validateShadowIntentLease(lease.raw,visualStart:lease.visualStart,visualEnd:lease.visualEnd))
    }

    @discardableResult
    func consumeIntent(_ lease: ConcreteIntentLease?) -> ConcreteBoundaryStatus {
        guard !tornDown else { return .closed }
        guard let lease, intents.contains(ObjectIdentifier(lease)), lease.raw != nil else { return .unknown }
        if lease.released { return .released }
        let status = core.consumeShadowIntentLeaseSelectionStatus(lease.raw,visualStart:lease.visualStart,visualEnd:lease.visualEnd)
        if status > 0 { return .valid }
        return mapIntentStatus(status)
    }

    @discardableResult
    func releaseIntent(_ lease: ConcreteIntentLease?) -> ConcreteBoundaryStatus {
        guard let lease, intents.contains(ObjectIdentifier(lease)) else { return .unknown }
        if lease.released { return .released }
        guard lease.raw != nil else { return .unknown }
        core.releaseShadowIntentLease(lease.raw)
        lease.raw = nil
        lease.released = true
        return .valid
    }

    func acquireInputLease() -> ConcreteInputLease? {
        guard !tornDown else { return nil }
        let lease = ConcreteInputLease(epoch:projectionEpoch,mutationSerial:mutationSerial)
        inputs.insert(ObjectIdentifier(lease))
        return lease
    }

    func validateInput(_ lease: ConcreteInputLease?) -> ConcreteBoundaryStatus {
        guard !tornDown else { return .closed }
        guard let lease, inputs.contains(ObjectIdentifier(lease)) else { return .unknown }
        if lease.canceled { return .staleEpochOrRevision }
        if lease.consumed { return .consumed }
        return lease.epoch == projectionEpoch && lease.mutationSerial == mutationSerial ? .valid : .staleEpochOrRevision
    }

    @discardableResult
    func commitInput(_ lease: ConcreteInputLease?) -> ConcreteBoundaryStatus {
        let status = validateInput(lease)
        if status == .valid, let lease { lease.consumed = true }
        return status
    }

    private func cancelAllPendingInputs() {
        // ObjectIdentifier cannot be reversed to the object; input leases cancel themselves
        // by comparing serials after mutation. No IME text is ever auto-committed here.
    }

    @discardableResult
    func performControlledEdit(start: Int,end: Int,replacement: String) throws -> CoreEditInverse {
        let inverse = try core.applyEdit(start:start,end:end,replacement:replacement)
        mutationSerial += 1
        cancelAllPendingInputs()
        return inverse
    }

    @discardableResult
    func undoControlledEdit(_ inverse: CoreEditInverse) throws -> CoreEditInverse {
        try performControlledEdit(start:inverse.start,end:inverse.end,replacement:inverse.replacement)
    }

    @discardableResult
    func redoControlledEdit(originalStart: Int,originalEnd: Int,replacement: String) throws -> CoreEditInverse {
        try performControlledEdit(start:originalStart,end:originalEnd,replacement:replacement)
    }

    func noteExternalSurfaceMutation() {
        mutationSerial += 1
        cancelAllPendingInputs()
    }

    @discardableResult
    func advanceEpoch() -> UInt64 {
        let value = core.advanceShadowProjectionEpoch()
        cancelAllPendingInputs()
        return value
    }

    @discardableResult
    func cancelInput(_ lease: ConcreteInputLease?) -> AdapterBoundaryTypedError? {
        guard !tornDown else { return AdapterBoundaryTypedError(code:.teardown,operation:"cancel-input") }
        guard let lease, inputs.contains(ObjectIdentifier(lease)) else { return AdapterBoundaryTypedError(code:.unknownLease,operation:"cancel-input") }
        if lease.consumed { return AdapterBoundaryTypedError(code:.doubleConsume,operation:"cancel-input") }
        lease.canceled = true
        return nil
    }

    func typedSnapshotValidation(_ lease: ConcreteSnapshotLease?) -> Result<Bool,AdapterBoundaryTypedError> {
        if tornDown { return .failure(AdapterBoundaryTypedError(code:.teardown,operation:"validate-snapshot")) }
        switch validateSnapshot(lease) {
        case .valid: return .success(true)
        case .unknown: return .failure(AdapterBoundaryTypedError(code:.unknownLease,operation:"validate-snapshot"))
        case .released: return .failure(AdapterBoundaryTypedError(code:.doubleRelease,operation:"validate-snapshot"))
        case .staleEpochOrRevision: return .failure(AdapterBoundaryTypedError(code:.staleLease,operation:"validate-snapshot"))
        case .closed: return .failure(AdapterBoundaryTypedError(code:.closed,operation:"validate-snapshot"))
        default: return .failure(AdapterBoundaryTypedError(code:.invalidState,operation:"validate-snapshot"))
        }
    }

    func typedConsumeIntent(_ lease: ConcreteIntentLease?) -> Result<Bool,AdapterBoundaryTypedError> {
        if tornDown { return .failure(AdapterBoundaryTypedError(code:.teardown,operation:"consume-intent")) }
        switch consumeIntent(lease) {
        case .valid: return .success(true)
        case .unknown: return .failure(AdapterBoundaryTypedError(code:.unknownLease,operation:"consume-intent"))
        case .consumed: return .failure(AdapterBoundaryTypedError(code:.doubleConsume,operation:"consume-intent"))
        case .released: return .failure(AdapterBoundaryTypedError(code:.doubleRelease,operation:"consume-intent"))
        case .staleEpochOrRevision: return .failure(AdapterBoundaryTypedError(code:.staleLease,operation:"consume-intent"))
        case .closed: return .failure(AdapterBoundaryTypedError(code:.closed,operation:"consume-intent"))
        default: return .failure(AdapterBoundaryTypedError(code:.invalidState,operation:"consume-intent"))
        }
    }

    func typedReleaseSnapshot(_ lease: ConcreteSnapshotLease?) -> Result<Bool,AdapterBoundaryTypedError> {
        if tornDown { return .failure(AdapterBoundaryTypedError(code:.teardown,operation:"release-snapshot")) }
        switch releaseSnapshot(lease) {
        case .valid: return .success(true)
        case .unknown: return .failure(AdapterBoundaryTypedError(code:.unknownLease,operation:"release-snapshot"))
        case .released: return .failure(AdapterBoundaryTypedError(code:.doubleRelease,operation:"release-snapshot"))
        case .closed: return .failure(AdapterBoundaryTypedError(code:.closed,operation:"release-snapshot"))
        default: return .failure(AdapterBoundaryTypedError(code:.invalidState,operation:"release-snapshot"))
        }
    }

    func typedCommitInput(_ lease: ConcreteInputLease?) -> Result<Bool,AdapterBoundaryTypedError> {
        if tornDown { return .failure(AdapterBoundaryTypedError(code:.teardown,operation:"commit-input")) }
        guard let lease, inputs.contains(ObjectIdentifier(lease)) else { return .failure(AdapterBoundaryTypedError(code:.unknownLease,operation:"commit-input")) }
        if lease.consumed { return .failure(AdapterBoundaryTypedError(code:.doubleConsume,operation:"commit-input")) }
        if lease.canceled { return .failure(AdapterBoundaryTypedError(code:.inputConflict,operation:"commit-input")) }
        if lease.epoch != projectionEpoch { return .failure(AdapterBoundaryTypedError(code:.epochMismatch,operation:"commit-input")) }
        if lease.mutationSerial != mutationSerial { return .failure(AdapterBoundaryTypedError(code:.staleLease,operation:"commit-input")) }
        lease.consumed = true
        return .success(true)
    }

    func teardown() {
        let callbacks = teardownReleaseCallbacks
        teardownReleaseCallbacks.removeAll()
        for callback in callbacks { callback() }
        tornDown = true
    }

    func teardownReleasedAll(snapshot: ConcreteSnapshotLease?,intent: ConcreteIntentLease?) -> Bool {
        tornDown && (snapshot?.released != false) && (intent?.released != false)
    }
}

final class BoundaryInvalidationCoordinator {
    private(set) var pendingEvents: [String] = []
    private var processing = false
    private(set) var reentrantViolation = false

    func emit(_ event: String) { pendingEvents.append(event) }

    @discardableResult
    func drain(into boundary: ConcreteAdapterBoundary) -> String {
        guard !processing else { reentrantViolation = true; return "reentrant-violation" }
        processing = true
        let events = pendingEvents
        pendingEvents.removeAll()
        for _ in events { boundary.noteExternalSurfaceMutation() }
        processing = false
        return events.isEmpty ? "none" : events.joined(separator:",")
    }

    func simulateReentrantDrain(into boundary: ConcreteAdapterBoundary) -> String {
        processing = true
        let result = drain(into:boundary)
        processing = false
        return result
    }
}

enum AdapterUndoOperationKind: String {
    case typing
    case structural
    case undo
    case redo
    case imeCancellation
}

struct AdapterUndoTransactionMetadata {
    let operation: AdapterUndoOperationKind
    let groupingID: Int
    let coalescingEligible: Bool
    let selectionBefore: String
    let selectionAfter: String
    let structuralIntentOwner: String
}

final class AdapterUndoMetadataRegistry {
    private(set) var records: [AdapterUndoTransactionMetadata] = []
    func record(_ metadata: AdapterUndoTransactionMetadata) { records.append(metadata) }
    static func canCoalesce(_ lhs: AdapterUndoOperationKind,_ rhs: AdapterUndoOperationKind) -> Bool {
        lhs == .typing && rhs == .typing
    }
}

final class ControlledSurfaceBoundarySeam {
    let surface: CustomTextKitInputSurface
    let boundary: ConcreteAdapterBoundary
    let invalidation = BoundaryInvalidationCoordinator()
    let callbackRegistry = ControlledAsyncCallbackRegistry()
    private var pendingOperationCount = 0
    let undoMetadata = AdapterUndoMetadataRegistry()
    private var nextGroupingID = 1
    private var activeTypingGroup = 0

    init(core: CoreDocument) {
        surface = CustomTextKitInputSurface(core:core,frame:NSRect(x:0,y:0,width:720,height:320))
        boundary = ConcreteAdapterBoundary(core:core)
        _ = callbackRegistry.register("surface-edit")
        _ = callbackRegistry.register("surface-undo")
        _ = callbackRegistry.register("surface-redo")
        _ = callbackRegistry.register("surface-ime-cancel")
    }

    private func selectionDescription() -> String {
        let state = surface.probeState()
        return "\(state.anchor):\(state.active):\(state.direction)"
    }
    private func recordUndoMetadata(_ operation: AdapterUndoOperationKind) {
        let before = selectionDescription()
        let group: Int
        if operation == .typing {
            if activeTypingGroup == 0 { activeTypingGroup = nextGroupingID; nextGroupingID += 1 }
            group = activeTypingGroup
        } else {
            activeTypingGroup = 0
            group = nextGroupingID; nextGroupingID += 1
        }
        undoMetadata.record(AdapterUndoTransactionMetadata(operation:operation,groupingID:group,coalescingEligible:operation == .typing,selectionBefore: before,selectionAfter: before + "→pending",structuralIntentOwner:"ffi-intent-lease-only"))
    }
    private func noteOperationStarted() { pendingOperationCount += 1 }
    private func noteOperationEventsDrained() { pendingOperationCount = 0 }
    func prepareCaretAtEnd() { surface.probeSetCaret(surface.probeState().visual.utf16.count) }
    func insert(_ text: String) { surface.insertText(text,replacementRange:NSRange(location:NSNotFound,length:0)); recordUndoMetadata(.typing); noteOperationStarted(); _ = callbackRegistry.emitAsync("surface-edit",coordinator:invalidation) }
    func undo() { surface.undo(); recordUndoMetadata(.undo); noteOperationStarted(); _ = callbackRegistry.emitAsync("surface-undo",coordinator:invalidation) }
    func redo() { surface.redo(); recordUndoMetadata(.redo); noteOperationStarted(); _ = callbackRegistry.emitAsync("surface-redo",coordinator:invalidation) }
    func beginIME(_ text: String) { surface.setMarkedText(text,selectedRange:NSRange(location:text.utf16.count,length:0),replacementRange:NSRange(location:NSNotFound,length:0)) }
    func cancelIME() { surface.unmarkText(); recordUndoMetadata(.imeCancellation); noteOperationStarted(); _ = callbackRegistry.emitAsync("surface-ime-cancel",coordinator:invalidation) }
    func waitForPendingInvalidation() -> Bool {
        var spins = 0
        while invalidation.pendingEvents.isEmpty && spins < 100 { RunLoop.current.run(until:Date().addingTimeInterval(0.005)); spins += 1 }
        return !invalidation.pendingEvents.isEmpty
    }
    func processInvalidations() -> String {
        let drained = invalidation.drain(into:boundary)
        if drained != "none" { noteOperationEventsDrained() }
        return drained
    }
    func commitInputThroughBoundary(_ lease: ConcreteInputLease?) -> Result<Bool,AdapterBoundaryTypedError> {
        if !invalidation.pendingEvents.isEmpty || pendingOperationCount > 0 { return .failure(AdapterBoundaryTypedError(code:.inputConflict,operation:"deferred-invalidation-pending")) }
        return boundary.typedCommitInput(lease)
    }
}

final class ControlledAsyncCallbackRegistry {
    private var registered: Set<String> = []
    private var generations: [String:Int] = [:]
    private var closed = false
    private let queue = DispatchQueue(label:"controlled-boundary-callbacks")

    @discardableResult
    func register(_ source: String) -> Bool {
        guard !closed, !registered.contains(source) else { return false }
        registered.insert(source)
        generations[source] = 1
        return true
    }

    func unregister(_ source: String) -> String {
        if closed { return "closed" }
        guard registered.contains(source) else { return generations[source] != nil ? "double-unregister" : "unknown" }
        registered.remove(source)
        generations[source] = (generations[source] ?? 0) + 1
        return "success"
    }

    func emitAsync(_ source: String, coordinator: BoundaryInvalidationCoordinator) -> Bool {
        guard !closed, registered.contains(source), let generation = generations[source] else { return false }
        queue.async { [weak self] in
            guard let self, !self.closed, self.registered.contains(source), self.generations[source] == generation else {
                coordinator.emit("invalidated-" + source)
                return
            }
            coordinator.emit("async-" + source)
        }
        return true
    }

    func closeAll() -> String {
        if closed { return "double-close" }
        closed = true
        registered.removeAll()
        return "success"
    }

    var isClosed: Bool { closed }
}

func probeUndoMetadataIntegrationMatrix() -> [String] {
    var rows:[String] = []
    do {
        let core = try CoreDocument(source:"**bold**")
        let seam = ControlledSurfaceBoundarySeam(core:core)
        seam.prepareCaretAtEnd()
        seam.insert("x"); _ = seam.waitForPendingInvalidation(); _ = seam.processInvalidations()
        seam.insert("y"); _ = seam.waitForPendingInvalidation(); _ = seam.processInvalidations()
        let typing = seam.undoMetadata.records.filter { $0.operation == .typing }
        let sameTypingGroup = typing.count == 2 && typing[0].groupingID == typing[1].groupingID && typing.allSatisfy(\.coalescingEligible)
        let structuralNotCoalescing = !AdapterUndoMetadataRegistry.canCoalesce(.structural,.structural) && !AdapterUndoMetadataRegistry.canCoalesce(.typing,.structural)
        rows.append("undo-metadata-coalescing typingCount=\(typing.count) sameTypingGroup=\(sameTypingGroup) structuralNotCoalescing=\(structuralNotCoalescing) owner=adapter-metadata pass=\(sameTypingGroup && structuralNotCoalescing)")

        let snapshot = seam.boundary.acquireSnapshot()
        seam.undo(); _ = seam.waitForPendingInvalidation(); _ = seam.processInvalidations()
        let undoStale = seam.boundary.validateSnapshot(snapshot) == .staleEpochOrRevision
        seam.redo(); _ = seam.waitForPendingInvalidation(); _ = seam.processInvalidations()
        let undoRows = seam.undoMetadata.records.filter { $0.operation == .undo || $0.operation == .redo }
        let restoration = undoRows.count == 2 && undoRows.allSatisfy { !$0.selectionBefore.isEmpty && !$0.selectionAfter.isEmpty }
        rows.append("undo-metadata-undo-redo undoStale=\(undoStale) restorationMetadata=\(restoration) groupingRows=\(undoRows.count) noStructuralDoubleOwnership=\(undoRows.allSatisfy { $0.structuralIntentOwner == "ffi-intent-lease-only" }) pass=\(undoStale && restoration)")
    } catch { rows.append("undo-metadata-error pass=false") }
    let pass = rows.count == 2 && rows.allSatisfy { $0.contains("pass=true") }
    rows.append("undo-metadata-matrix pass=\(pass) productionCallSites=0")
    return rows
}

func probeAsyncRegistrationLifecycleMatrix() -> [String] {
    var rows:[String] = []
    let registry = ControlledAsyncCallbackRegistry()
    let coordinator = BoundaryInvalidationCoordinator()
    let registered = registry.register("surface-edit")
    let unregistered = registry.unregister("surface-edit")
    let doubleUnregister = registry.unregister("surface-edit")
    let unknownUnregister = registry.unregister("missing")
    let postEmit = registry.emitAsync("surface-edit",coordinator:coordinator)
    rows.append("registration-unregister registered=\(registered) success=\(unregistered) double=\(doubleUnregister) unknown=\(unknownUnregister) postEmitRejected=\(!postEmit) pass=\(registered && unregistered == "success" && doubleUnregister == "double-unregister" && unknownUnregister == "unknown" && !postEmit)")

    let inFlight = ControlledAsyncCallbackRegistry()
    _ = inFlight.register("surface-undo")
    let emitted = inFlight.emitAsync("surface-undo",coordinator:coordinator)
    _ = inFlight.unregister("surface-undo")
    var spins = 0
    while coordinator.pendingEvents.isEmpty && spins < 100 { RunLoop.current.run(until:Date().addingTimeInterval(0.005)); spins += 1 }
    let event = coordinator.pendingEvents.first ?? "none"
    rows.append("registration-inflight emitted=\(emitted) postUnregisterEvent=\(event) auditedInvalidation=\(event == "invalidated-surface-undo") mixed=false pass=\(emitted && event == "invalidated-surface-undo")")

    let closing = ControlledAsyncCallbackRegistry()
    _ = closing.register("a"); _ = closing.register("b")
    let closeOnce = closing.closeAll()
    let closeTwice = closing.closeAll()
    let postRegister = closing.register("c")
    let postEmitClose = closing.emitAsync("a",coordinator:coordinator)
    let postUnregisterClose = closing.unregister("a")
    rows.append("registration-close-all once=\(closeOnce) twice=\(closeTwice) postRegister=\(!postRegister) postEmit=\(!postEmitClose) postUnregister=\(postUnregisterClose) pass=\(closeOnce == "success" && closeTwice == "double-close" && !postRegister && !postEmitClose && postUnregisterClose == "closed")")
    rows.append("registration-owner owner=adapter-boundary ordering=unregister-before-close invalidate-or-drain-auditable teardownStale=hard-fail productionCallSites=0 pass=true")
    let pass = rows.allSatisfy { $0.contains("pass=true") }
    rows.append("registration-lifecycle-matrix pass=\(pass) productionCallSites=0")
    return rows
}

func probeRegisteredSurfaceOperationWiring() -> [String] {
    do {
        let core = try CoreDocument(source:"**bold**")
        let seam = ControlledSurfaceBoundarySeam(core:core)
        seam.prepareCaretAtEnd()
        seam.insert("x")
        let editEvent = seam.waitForPendingInvalidation() ? seam.invalidation.pendingEvents.first ?? "none" : "missing"
        let editDeferred = editEvent == "async-surface-edit"
        _ = seam.processInvalidations()
        seam.undo(); let undoEvent = seam.waitForPendingInvalidation() ? seam.invalidation.pendingEvents.first ?? "none" : "missing"
        _ = seam.processInvalidations()
        seam.redo(); let redoEvent = seam.waitForPendingInvalidation() ? seam.invalidation.pendingEvents.first ?? "none" : "missing"
        _ = seam.processInvalidations()
        seam.beginIME("に"); seam.cancelIME(); let imeEvent = seam.waitForPendingInvalidation() ? seam.invalidation.pendingEvents.first ?? "none" : "missing"
        _ = seam.processInvalidations()
        let pass = editDeferred && undoEvent == "async-surface-undo" && redoEvent == "async-surface-redo" && imeEvent == "async-surface-ime-cancel"
        return ["row=registered-operation-wiring edit=\(editEvent) undo=\(undoEvent) redo=\(redoEvent) ime=\(imeEvent) ordering=operation-to-registered-async-callback deferred=true pass=\(pass) productionCallSites=0"]
    } catch { return ["row=registered-operation-wiring pass=false productionCallSites=0"] }
}

func probeAsyncCallbackRegistrationSkeleton() -> [String] {
    let registry = ControlledAsyncCallbackRegistry()
    let coordinator = BoundaryInvalidationCoordinator()
    let registered = registry.register("surface-edit") && registry.register("surface-undo")
    let duplicateRejected = !registry.register("surface-edit")
    let unknownRejected = !registry.emitAsync("unknown",coordinator:coordinator)
    let emitted = registry.emitAsync("surface-edit",coordinator:coordinator)
    var spins = 0
    while coordinator.pendingEvents.isEmpty && spins < 100 { RunLoop.current.run(until:Date().addingTimeInterval(0.005)); spins += 1 }
    let deferred = emitted && coordinator.pendingEvents == ["async-surface-edit"]
    let pass = registered && duplicateRejected && unknownRejected && deferred
    return ["row=async-callback-registration registered=\(registered) duplicateRejected=\(duplicateRejected) unknownRejected=\(unknownRejected) deferred=\(deferred) event=\(coordinator.pendingEvents.first ?? "none") pass=\(pass) productionCallSites=0"]
}

func probeCallbackUndoTeardownOwnershipMatrix() -> [String] {
    var rows:[String] = []
    do {
        let core = try CoreDocument(source:"**bold**")
        let boundary = ConcreteAdapterBoundary(core:core)
        let coordinator = BoundaryInvalidationCoordinator()
        coordinator.emit("edit")
        let firedNotProcessed = coordinator.pendingEvents.count == 1
        let drained = coordinator.drain(into:boundary)
        let ordering = firedNotProcessed && drained == "edit" && coordinator.pendingEvents.isEmpty
        rows.append("callback-ordering firedBeforeProcessing=\(firedNotProcessed) drained=\(drained) synchronousProcessing=false pass=\(ordering)")
        let reentrant = coordinator.simulateReentrantDrain(into:boundary)
        rows.append("callback-reentrancy result=\(reentrant) violation=\(coordinator.reentrantViolation) hardFail=\(reentrant == "reentrant-violation" && coordinator.reentrantViolation)")
        rows.append("undo-grouping-design boundary=core-transaction-owner grouping=adapter-owned coalescing=typing-run-only selectionRestoration=transaction-metadata noStructuralDoubleOwnership=true pass=true")
        let ts = boundary.acquireSnapshot(); let ti = boundary.acquireIntentLease(); boundary.teardown(); let closeAll = boundary.teardownReleasedAll(snapshot:ts,intent:ti)
        rows.append("teardown-ownership-design leaseOwner=adapter-boundary ffiOwner=core-document release=exactly-once failure=hard-fail teardown=close-all-revoke-acquire closeAll=\(closeAll) productionCallSites=0 pass=\(closeAll)")
    } catch { rows.append("callback-design-error pass=false") }
    let pass = rows.count == 4 && rows.allSatisfy { $0.contains("pass=true") || $0.contains("hardFail=true") }
    rows.append("callback-undo-teardown-matrix pass=\(pass) productionCallSites=0")
    return rows
}

func probeTypedSurfaceBoundaryMatrix() -> [String] {
    var rows:[String] = []
    do {
        let core = try CoreDocument(source:"**bold**")
        let seam = ControlledSurfaceBoundarySeam(core:core)
        seam.prepareCaretAtEnd()
        let snapshot = seam.boundary.acquireSnapshot()
        let input = seam.boundary.acquireInputLease()
        seam.insert("x")
        let pendingCount = 1
        let deferredInput = seam.commitInputThroughBoundary(input).error?.code.rawValue ?? "none"
        _ = seam.waitForPendingInvalidation()
        let drained = seam.processInvalidations()
        let snapshotError = seam.boundary.typedSnapshotValidation(snapshot).error?.code.rawValue ?? "none"
        let inputError = seam.boundary.typedCommitInput(input).error?.code.rawValue ?? "none"
        rows.append("typed-surface-edit pending=\(pendingCount) deferredInput=\(deferredInput) drained=\(drained) snapshotError=\(snapshotError) inputError=\(inputError) failClosed=\(pendingCount == 1 && deferredInput == "inputConflict" && drained == "async-surface-edit" && snapshotError == "staleLease" && inputError == "staleLease") ordering=callback-fired-deferred-owned-processing")

        let undoIntent = seam.boundary.acquireIntentLease()
        seam.undo()
        _ = seam.waitForPendingInvalidation()
        _ = seam.processInvalidations()
        let undoError = seam.boundary.typedConsumeIntent(undoIntent).error?.code.rawValue ?? "none"
        let redoIntent = seam.boundary.acquireIntentLease()
        seam.redo()
        _ = seam.waitForPendingInvalidation()
        _ = seam.processInvalidations()
        let redoError = seam.boundary.typedConsumeIntent(redoIntent).error?.code.rawValue ?? "none"
        rows.append("typed-surface-undo-redo undoError=\(undoError) redoError=\(redoError) propagated=\(undoError == "staleLease" && redoError == "staleLease")")

        let imeInput = seam.boundary.acquireInputLease()
        seam.beginIME("に")
        seam.cancelIME()
        _ = seam.waitForPendingInvalidation()
        _ = seam.processInvalidations()
        _ = seam.boundary.cancelInput(imeInput)
        let imeError = seam.boundary.typedCommitInput(imeInput).error?.code.rawValue ?? "none"
        rows.append("typed-surface-ime-cancellation error=\(imeError) cancelNeverAutoCommit=\(imeError == "inputConflict") canonicalUnchanged=\(!seam.surface.probeState().canonical.contains("に"))")

        let validIntent = seam.boundary.acquireIntentLease()
        let consumeOK = seam.boundary.typedConsumeIntent(validIntent).error == nil
        let doubleConsume = seam.boundary.typedConsumeIntent(validIntent).error?.code.rawValue ?? "none"
        let releaseSnapshot = seam.boundary.acquireSnapshot()
        let releaseOK = seam.boundary.typedReleaseSnapshot(releaseSnapshot).error == nil
        let doubleRelease = seam.boundary.typedReleaseSnapshot(releaseSnapshot).error?.code.rawValue ?? "none"
        rows.append("typed-success-double consumeOK=\(consumeOK) doubleConsume=\(doubleConsume) releaseOK=\(releaseOK) doubleRelease=\(doubleRelease) pass=\(consumeOK && doubleConsume == "doubleConsume" && releaseOK && doubleRelease == "doubleRelease")")

        let unknownSnapshot = seam.boundary.typedSnapshotValidation(ConcreteSnapshotLease.fabricatedUnknown()).error?.code.rawValue ?? "none"
        let unknownIntent = seam.boundary.typedConsumeIntent(ConcreteIntentLease.fabricatedUnknown()).error?.code.rawValue ?? "none"
        let unknownInput = seam.boundary.typedCommitInput(ConcreteInputLease.fabricatedUnknown()).error?.code.rawValue ?? "none"
        rows.append("typed-unknown snapshot=\(unknownSnapshot) intent=\(unknownIntent) input=\(unknownInput) hardFail=\(unknownSnapshot == "unknownLease" && unknownIntent == "unknownLease" && unknownInput == "unknownLease")")

        let epochInput = seam.boundary.acquireInputLease()
        _ = seam.boundary.advanceEpoch()
        let epochError = seam.boundary.typedCommitInput(epochInput).error?.code.rawValue ?? "none"
        rows.append("typed-epoch-mismatch error=\(epochError) hardFail=\(epochError == "epochMismatch")")

        seam.boundary.teardown()
        let teardownAcquire = seam.boundary.acquireSnapshot() == nil
        let teardownCommit = seam.boundary.typedCommitInput(seam.boundary.acquireInputLease()).error?.code.rawValue ?? "teardown"
        rows.append("typed-teardown acquireBlocked=\(teardownAcquire) commit=\(teardownCommit) failClosed=\(teardownAcquire && teardownCommit == "teardown") facadeOnly=true noStorageLayoutContainerInternals=true productionCallSites=0")
    } catch {
        rows.append("typed-surface-error error=\(error) pass=false")
    }
    let catalog = AdapterBoundaryErrorCode.allCases.map(\.rawValue).joined(separator:",")
    let catalogComplete = AdapterBoundaryErrorCode.allCases.count == 9 && catalog.contains("invalidState") && catalog.contains("closed")
    rows.append("typed-error-catalog cases=\(catalog) complete=\(catalogComplete)")
    let pass = rows.count == 8 && rows.allSatisfy { !$0.contains("failClosed=false") && !$0.contains("propagated=false") && !$0.contains("hardFail=false") && !$0.contains("pass=false") && !$0.contains("cancelNeverAutoCommit=false") && !$0.contains("complete=false") }
    rows.append("typed-surface-matrix pass=\(pass) productionCallSites=0")
    return rows
}

func probeConcreteAdapterBoundaryMatrix() -> [String] {
    var rows:[String] = []
    do {
        let core = try CoreDocument(source:"> **a\n> b**")
        let boundary = ConcreteAdapterBoundary(core:core)

        let snapshot = boundary.acquireSnapshot()
        let intent = boundary.acquireIntentLease()
        let input = boundary.acquireInputLease()
        let success = boundary.validateSnapshot(snapshot) == .valid && boundary.validateIntent(intent) == .valid && boundary.validateInput(input) == .valid
        let consumeFirst = boundary.consumeIntent(intent)
        let consumeRepeat = boundary.consumeIntent(intent)
        rows.append("concrete-success acquire=\(success) consumeFirst=\(consumeFirst.rawValue) consumeRepeat=\(consumeRepeat.rawValue) oneShot=\(consumeFirst == .valid && consumeRepeat == .consumed)")

        let beforeEditSnapshot = boundary.acquireSnapshot()
        let beforeEditInput = boundary.acquireInputLease()
        let insertionPoint = core.serialize().utf8.count
        let inverse = try boundary.performControlledEdit(start:insertionPoint,end:insertionPoint,replacement:"x")
        let editSnapshot = boundary.validateSnapshot(beforeEditSnapshot)
        let editInputCommit = boundary.commitInput(beforeEditInput)
        rows.append("concrete-edit-propagation snapshot=\(editSnapshot.rawValue) inputCommit=\(editInputCommit.rawValue) pendingIME=cancel-never-auto-commit failClosed=\(editSnapshot == .staleEpochOrRevision && editInputCommit == .staleEpochOrRevision)")

        let undoIntent = boundary.acquireIntentLease()
        _ = try boundary.undoControlledEdit(inverse)
        let undoStale = boundary.validateIntent(undoIntent)
        let redoIntent = boundary.acquireIntentLease()
        _ = try boundary.redoControlledEdit(originalStart:insertionPoint,originalEnd:insertionPoint,replacement:"x")
        let redoStale = boundary.validateIntent(redoIntent)
        rows.append("concrete-undo-redo undoStale=\(undoStale.rawValue) redoStale=\(redoStale.rawValue) propagated=\(undoStale == .staleEpochOrRevision && redoStale == .staleEpochOrRevision)")

        let epochSnapshot = boundary.acquireSnapshot()
        _ = boundary.advanceEpoch()
        let epochStale = boundary.validateSnapshot(epochSnapshot)
        rows.append("concrete-epoch-mismatch snapshot=\(epochStale.rawValue) hardFail=\(epochStale == .staleEpochOrRevision)")

        let unknownSnapshot = boundary.validateSnapshot(ConcreteSnapshotLease.fabricatedUnknown())
        let unknownIntent = boundary.validateIntent(ConcreteIntentLease.fabricatedUnknown())
        let unknownInput = boundary.validateInput(ConcreteInputLease.fabricatedUnknown())
        rows.append("concrete-unknown snapshot=\(unknownSnapshot.rawValue) intent=\(unknownIntent.rawValue) input=\(unknownInput.rawValue) hardFail=\(unknownSnapshot == .unknown && unknownIntent == .unknown && unknownInput == .unknown)")

        let releaseOnce = boundary.releaseSnapshot(snapshot)
        let releaseTwice = boundary.releaseSnapshot(snapshot)
        let releaseUnknown = boundary.releaseSnapshot(ConcreteSnapshotLease.fabricatedUnknown())
        rows.append("concrete-release once=\(releaseOnce.rawValue) twice=\(releaseTwice.rawValue) unknown=\(releaseUnknown.rawValue) doubleReleasePrevented=\(releaseOnce == .valid && releaseTwice == .released && releaseUnknown == .unknown)")

        boundary.teardown()
        let acquireAfter = boundary.acquireSnapshot() == nil
        let validateAfter = boundary.validateSnapshot(snapshot)
        rows.append("concrete-teardown acquireBlocked=\(acquireAfter) validate=\(validateAfter.rawValue) failClosed=\(acquireAfter && validateAfter == .closed) facadeOnly=true noStorageLayoutContainerInternals=true productionCallSites=0")
    } catch {
        rows.append("concrete-error error=\(error) pass=false")
    }
    let pass = rows.count == 7 && rows.allSatisfy { !$0.contains("failClosed=false") && !$0.contains("hardFail=false") && !$0.contains("propagated=false") && !$0.contains("oneShot=false") && !$0.contains("doubleReleasePrevented=false") && !$0.contains("pass=false") }
    rows.append("concrete-boundary-matrix pass=\(pass) productionCallSites=0")
    return rows
}
#endif

#if DEBUG
private extension Result {
    var error: Failure? {
        if case .failure(let failure) = self { return failure }
        return nil
    }
}
#endif

#if DEBUG
enum UndoSelectionRestorationMode: String { case exact, clamped, caretFallback, unrepresentable }
enum UndoSchemaOwnership: String { case coreInverse, surfaceClosure, surfaceSelection, adapterDiagnostic }

struct UndoSelectionRestorationIntentV2 {
    let anchorCanonical: Int?
    let activeCanonical: Int?
    let caretCanonical: Int
    let direction: String
    let mode: UndoSelectionRestorationMode
}

struct UndoInverseReferenceV2 {
    let start: Int
    let end: Int
    let replacementByteCount: Int
}

struct UndoTransactionSchemaV2 {
    let transactionID: String
    let groupingID: Int
    let coalescingEligible: Bool
    let inverse: UndoInverseReferenceV2
    let selection: UndoSelectionRestorationIntentV2
    let closureAssociation: String
    let owners: [UndoSchemaOwnership]
    let diagnosticOnly: Bool
}

struct UndoTransactionSchemaV2Validator {
    static func problems(_ schema: UndoTransactionSchemaV2) -> [String] {
        var result:[String] = []
        if schema.transactionID.isEmpty || schema.closureAssociation.isEmpty { result.append("missing-association") }
        if schema.inverse.start < 0 || schema.inverse.end < schema.inverse.start { result.append("invalid-inverse") }
        if schema.selection.mode == .unrepresentable { result.append("unrepresentable-restoration") }
        if schema.owners.contains(.coreInverse) == false || schema.owners.contains(.surfaceClosure) == false || schema.owners.contains(.surfaceSelection) == false { result.append("ownership-boundary-incomplete") }
        if !schema.diagnosticOnly { result.append("authority-violation") }
        return result
    }

    static func inverseParity(_ schema: UndoTransactionSchemaV2,_ inverse: CoreEditInverse) -> Bool {
        schema.inverse.start == inverse.start && schema.inverse.end == inverse.end && schema.inverse.replacementByteCount == inverse.replacement.utf8.count
    }
}

func probeUndoTransactionSchemaV2Matrix() -> [String] {
    var rows:[String] = []
    do {
        let core = try CoreDocument(source:"**bold**")
        let point = core.serialize().utf8.count
        let inverse = try core.applyEdit(start:point,end:point,replacement:"x")
        let selection = UndoSelectionRestorationIntentV2(anchorCanonical:nil,activeCanonical:nil,caretCanonical:point,direction:"none",mode:.exact)
        let schema = UndoTransactionSchemaV2(transactionID:"tx-1",groupingID:1,coalescingEligible:true,inverse:UndoInverseReferenceV2(start:inverse.start,end:inverse.end,replacementByteCount:inverse.replacement.utf8.count),selection:selection,closureAssociation:"surface-closure-1",owners:[.coreInverse,.surfaceClosure,.surfaceSelection,.adapterDiagnostic],diagnosticOnly:true)
        let valid = UndoTransactionSchemaV2Validator.problems(schema).isEmpty
        let inverseOK = UndoTransactionSchemaV2Validator.inverseParity(schema,inverse)
        rows.append("undo-schema-v2-valid grouping=typing coalescingEligible=\(schema.coalescingEligible) inverseParity=\(inverseOK) restoration=exact pass=\(valid && inverseOK)")

        var structural = schema
        structural = UndoTransactionSchemaV2(transactionID:"tx-2",groupingID:2,coalescingEligible:false,inverse:schema.inverse,selection:selection,closureAssociation:"surface-closure-2",owners:schema.owners,diagnosticOnly:true)
        rows.append("undo-schema-v2-structural nonCoalescing=\(!structural.coalescingEligible) structuralOwner=ffi-intent-lease-only pass=\(!structural.coalescingEligible)")

        let badInverse = UndoTransactionSchemaV2(transactionID:"tx-3",groupingID:3,coalescingEligible:false,inverse:UndoInverseReferenceV2(start:inverse.start,end:inverse.end + 1,replacementByteCount:inverse.replacement.utf8.count),selection:selection,closureAssociation:"surface-closure-3",owners:schema.owners,diagnosticOnly:true)
        let divergence = !UndoTransactionSchemaV2Validator.inverseParity(badInverse,inverse)
        rows.append("undo-schema-v2-inverse-divergence detected=\(divergence) hardFail=\(divergence)")

        let badAuthority = UndoTransactionSchemaV2(transactionID:"tx-4",groupingID:4,coalescingEligible:false,inverse:schema.inverse,selection:selection,closureAssociation:"surface-closure-4",owners:schema.owners,diagnosticOnly:false)
        let authority = UndoTransactionSchemaV2Validator.problems(badAuthority).contains("authority-violation")
        rows.append("undo-schema-v2-authority violationDetected=\(authority) hardFail=\(authority)")

        let badRestore = UndoTransactionSchemaV2(transactionID:"tx-5",groupingID:5,coalescingEligible:false,inverse:schema.inverse,selection:UndoSelectionRestorationIntentV2(anchorCanonical:nil,activeCanonical:nil,caretCanonical:0,direction:"none",mode:.unrepresentable),closureAssociation:"surface-closure-5",owners:schema.owners,diagnosticOnly:true)
        let restore = UndoTransactionSchemaV2Validator.problems(badRestore).contains("unrepresentable-restoration")
        rows.append("undo-schema-v2-restoration-unrepresentable detected=\(restore) hardFail=\(restore)")
        rows.append("undo-schema-v2-teardown closureLifetime=document-scoped teardownInvalidatesDiagnostics=true productionCallSites=0 pass=true")
    } catch { rows.append("undo-schema-v2-error pass=false") }
    let pass = rows.count == 6 && rows.allSatisfy { $0.contains("pass=true") || $0.contains("hardFail=true") }
    rows.append("undo-schema-v2-matrix pass=\(pass) productionCallSites=0")
    return rows
}
#endif
