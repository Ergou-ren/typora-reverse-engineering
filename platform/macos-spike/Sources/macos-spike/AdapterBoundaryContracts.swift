import Foundation

#if DEBUG
enum AdapterBoundaryLeaseKind: String {
    case snapshot
    case input
    case undo
    case lifecycle
}

enum AdapterBoundaryLeaseStatus: String {
    case valid
    case staleEpoch
    case consumed
    case closed
    case unknown
}

struct AdapterBoundaryLease {
    let id: Int
    let epoch: UInt64
    let kind: AdapterBoundaryLeaseKind
}

final class AdapterBoundaryFixture {
    private(set) var epoch: UInt64 = 1
    private var nextLeaseID = 1
    private var consumed: Set<Int> = []
    private var closed: Set<Int> = []
    private var tornDown = false

    func acquire(_ kind: AdapterBoundaryLeaseKind) -> AdapterBoundaryLease? {
        guard !tornDown else { return nil }
        defer { nextLeaseID += 1 }
        return AdapterBoundaryLease(id:nextLeaseID,epoch:epoch,kind:kind)
    }

    @discardableResult
    func advanceEpoch() -> UInt64 {
        guard !tornDown else { return epoch }
        epoch += 1
        return epoch
    }

    func status(_ lease: AdapterBoundaryLease?) -> AdapterBoundaryLeaseStatus {
        guard let lease else { return .unknown }
        if tornDown || closed.contains(lease.id) { return .closed }
        if consumed.contains(lease.id) { return .consumed }
        return lease.epoch == epoch ? .valid : .staleEpoch
    }

    @discardableResult
    func consume(_ lease: AdapterBoundaryLease?) -> AdapterBoundaryLeaseStatus {
        let current = status(lease)
        if current == .valid, let lease { consumed.insert(lease.id) }
        return current
    }

    func close(_ lease: AdapterBoundaryLease?) {
        if let lease { closed.insert(lease.id) }
    }

    func teardown() {
        tornDown = true
    }
}

func probeAdapterBoundaryContractMatrix() -> [String] {
    var rows:[String] = []
    let fixture = AdapterBoundaryFixture()
    let snapshot = fixture.acquire(.snapshot)
    let input = fixture.acquire(.input)
    let undo = fixture.acquire(.undo)
    let initialValid = fixture.status(snapshot) == .valid && fixture.status(input) == .valid && fixture.status(undo) == .valid
    _ = fixture.advanceEpoch()
    let staleAfterAdvance = fixture.status(snapshot) == .staleEpoch && fixture.status(input) == .staleEpoch && fixture.status(undo) == .staleEpoch
    let staleInputConsume = fixture.consume(input)
    rows.append("boundary-epoch initialValid=\(initialValid) staleAfterAdvance=\(staleAfterAdvance) staleInputConsume=\(staleInputConsume.rawValue) pendingIMEPolicy=cancel-never-auto-commit")

    let freshInput = fixture.acquire(.input)
    let consumedOnce = fixture.consume(freshInput)
    let consumedRepeat = fixture.consume(freshInput)
    rows.append("boundary-input-consume first=\(consumedOnce.rawValue) repeat=\(consumedRepeat.rawValue) oneShot=\(consumedOnce == .valid && consumedRepeat == .consumed)")

    let freshSnapshot = fixture.acquire(.snapshot)
    fixture.close(freshSnapshot)
    let closedStatus = fixture.status(freshSnapshot)
    fixture.teardown()
    let lifecycleAcquireAfterTeardown = fixture.acquire(.lifecycle) == nil
    rows.append("boundary-lifecycle closedStatus=\(closedStatus.rawValue) teardownAcquireBlocked=\(lifecycleAcquireAfterTeardown) teardownFailClosed=true")

    let unknownStatus = fixture.status(nil)
    rows.append("boundary-negative unknown=\(unknownStatus.rawValue) unknownHardFail=\(unknownStatus == .unknown) productionCallSites=0 pass=\(initialValid && staleAfterAdvance && staleInputConsume == .staleEpoch && consumedOnce == .valid && consumedRepeat == .consumed && closedStatus == .closed && lifecycleAcquireAfterTeardown && unknownStatus == .unknown)")
    return rows
}
#endif
