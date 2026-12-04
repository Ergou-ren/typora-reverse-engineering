#if DEBUG
import Foundation

enum NativeTransitionState: String {
    case idle, preparing, committed, aborted
}

enum NativeTransitionViolation: String {
    case directReadDuringActive
    case directMutationOutsideFacade
    case unknownPath
    case mixedRead
    case callbackProcessingDuringActive
    case notificationBeforeCommit
}

struct NativeVersionedSnapshot {
    let epoch: Int
    let text: String
}

final class NativeTransitionFacadeFixture {
    private(set) var state: NativeTransitionState = .idle
    private var committed = NativeVersionedSnapshot(epoch:0,text:"before")
    private var staged: NativeVersionedSnapshot?
    private var before: NativeVersionedSnapshot?
    private var queuedNotifications = 0
    private(set) var flushedNotifications = 0
    private(set) var violations: [NativeTransitionViolation] = []
    private(set) var callbackProcessedStates: [String] = []

    func begin() {
        guard state == .idle else { violations.append(.unknownPath); return }
        before = committed
        staged = nil
        state = .preparing
    }

    func stageMutation(text: String) {
        guard state == .preparing else { violations.append(.directMutationOutsideFacade); return }
        staged = NativeVersionedSnapshot(epoch:committed.epoch + 1,text:text)
    }

    func read() -> String {
        switch state {
        case .idle, .committed: return "complete-after:\(committed.text)@\(committed.epoch)"
        case .preparing:
            if let before { return "complete-before:\(before.text)@\(before.epoch)" }
            violations.append(.mixedRead)
            return "fail-closed"
        case .aborted: return "complete-after:\(committed.text)@\(committed.epoch)"
        }
    }

    func failClosedHitRead() -> Int { state == .preparing ? -1 : 0 }

    func fireCallback(processImmediately: Bool) {
        if state == .preparing {
            if processImmediately { violations.append(.callbackProcessingDuringActive) }
        } else {
            callbackProcessedStates.append("\(state.rawValue):\(committed.text)@\(committed.epoch)")
        }
    }

    func requestNotification() {
        guard state == .preparing else { violations.append(.notificationBeforeCommit); return }
        queuedNotifications += 1
    }

    func commit() {
        guard state == .preparing, let staged else { violations.append(.unknownPath); return }
        committed = staged
        state = .committed
        flushedNotifications += queuedNotifications
        queuedNotifications = 0
    }

    func abort() {
        guard state == .preparing else { violations.append(.unknownPath); return }
        if let before { committed = before }
        staged = nil
        queuedNotifications = 0
        state = .aborted
    }
}

func probeNativeTransitionFacadeSkeleton() -> [String] {
    var rows: [String] = []
    let success = NativeTransitionFacadeFixture()
    success.begin()
    let beforeRead = success.read()
    success.stageMutation(text:"after")
    let duringRead = success.read()
    let hitClosed = success.failClosedHitRead() == -1
    success.fireCallback(processImmediately:false)
    success.requestNotification()
    success.commit()
    let afterRead = success.read()
    rows.append("row=success beforeRead=\(beforeRead) duringRead=\(duringRead) afterRead=\(afterRead) hitClosed=\(hitClosed) flushed=\(success.flushedNotifications) violations=\(success.violations.count) pass=\(beforeRead.hasPrefix("complete-before:before@0") && duringRead.hasPrefix("complete-before:before@0") && afterRead.hasPrefix("complete-after:after@1") && hitClosed && success.flushedNotifications == 1 && success.violations.isEmpty)")

    let abort = NativeTransitionFacadeFixture()
    abort.begin(); abort.stageMutation(text:"after"); abort.requestNotification(); abort.abort()
    rows.append("row=abort read=\(abort.read()) flushed=\(abort.flushedNotifications) violations=\(abort.violations.count) rollbackExact=\(abort.read().contains("before@0")) pass=\(abort.flushedNotifications == 0 && abort.read().contains("before@0") && abort.violations.isEmpty)")

    let violation = NativeTransitionFacadeFixture()
    violation.stageMutation(text:"outside")
    violation.requestNotification()
    violation.begin(); violation.fireCallback(processImmediately:true)
    rows.append("row=violations violations=\(violation.violations.map{$0.rawValue}.joined(separator:"|")) hardFail=\(!violation.violations.isEmpty) pass=\(violation.violations.contains(.directMutationOutsideFacade) && violation.violations.contains(.notificationBeforeCommit) && violation.violations.contains(.callbackProcessingDuringActive))")
    return rows
}
#endif
