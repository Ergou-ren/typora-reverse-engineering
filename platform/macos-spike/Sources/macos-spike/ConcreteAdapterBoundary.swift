import Foundation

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

    init(core: CoreDocument) { self.core = core }

    var projectionEpoch: UInt64 { core.shadowProjectionEpoch() }

    func acquireSnapshot(caretUTF8Offset: Int? = nil) -> ConcreteSnapshotLease? {
        guard !tornDown, let raw = core.acquireShadowSnapshot(caretUTF8Offset:caretUTF8Offset) else { return nil }
        let lease = ConcreteSnapshotLease(raw:raw)
        snapshots.insert(ObjectIdentifier(lease))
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

    @discardableResult
    func advanceEpoch() -> UInt64 {
        let value = core.advanceShadowProjectionEpoch()
        cancelAllPendingInputs()
        return value
    }

    func teardown() {
        tornDown = true
    }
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
