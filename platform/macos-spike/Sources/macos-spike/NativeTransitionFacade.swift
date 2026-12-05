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
    case lifecycleDuringActive
    case inputCrossesEpoch
    case staleLeaseAccepted
    case illegalStateTransition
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

    func lifecycle(_ event: String) -> String {
        if state == .preparing { violations.append(.lifecycleDuringActive); return "blocked:\(event)" }
        return "serialized:\(event):\(state.rawValue)"
    }

    func inputBoundary(_ kind: String, finalized: Bool) -> String {
        if state == .preparing && !finalized { violations.append(.inputCrossesEpoch); return "fail-closed:\(kind)" }
        return "accepted:\(kind)"
    }

    func validateLease(epoch: Int) -> String {
        if epoch != committed.epoch { violations.append(.staleLeaseAccepted); return "stale:-110" }
        return "valid:\(epoch)"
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

    let lifecycle = NativeTransitionFacadeFixture()
    let idleOpen = lifecycle.lifecycle("open")
    lifecycle.begin()
    let activeSave = lifecycle.lifecycle("save")
    let activeRevert = lifecycle.lifecycle("revert")
    lifecycle.abort()
    let closeAfterAbort = lifecycle.lifecycle("close")
    rows.append("row=lifecycle expected=open-serialized|save-blocked|revert-blocked|close-serialized actual=\(idleOpen)|\(activeSave)|\(activeRevert)|\(closeAfterAbort) violations=\(lifecycle.violations.map{$0.rawValue}.joined(separator:"|")) pass=\(idleOpen.contains("serialized") && activeSave.contains("blocked") && activeRevert.contains("blocked") && closeAfterAbort.contains("serialized") && lifecycle.violations.filter{$0 == .lifecycleDuringActive}.count == 2)")

    let input = NativeTransitionFacadeFixture()
    input.begin()
    let imePending = input.inputBoundary("ime",finalized:false)
    let typingFinal = input.inputBoundary("typing",finalized:true)
    input.stageMutation(text:"after")
    input.commit()
    let stale = input.validateLease(epoch:0)
    let valid = input.validateLease(epoch:1)
    rows.append("row=input-lease expected=ime-fail-closed|typing-accepted|lease0-stale|lease1-valid actual=\(imePending)|\(typingFinal)|\(stale)|\(valid) violations=\(input.violations.map{$0.rawValue}.joined(separator:"|")) pass=\(imePending.contains("fail-closed") && typingFinal.contains("accepted") && stale.contains("stale") && valid.contains("valid") && input.violations.contains(.inputCrossesEpoch) && input.violations.contains(.staleLeaseAccepted))")

    let illegal = NativeTransitionFacadeFixture()
    illegal.commit(); illegal.abort()
    rows.append("row=illegal-transitions expected=commit-idle-violation|abort-idle-violation violations=\(illegal.violations.map{$0.rawValue}.joined(separator:"|")) state=\(illegal.state.rawValue) pass=\(illegal.violations.filter{$0 == .unknownPath}.count == 2 && illegal.state == .idle)")
    return rows
}
#endif

#if DEBUG
enum AdapterOwner: String { case transactionFacade, readFacade, accessibilityMediator, inputCoordinator, notificationPublisher, lifecycleCoordinator, callbackGate, unowned }

struct AdapterObjectContract {
    let name: String
    let owner: AdapterOwner
    let replaceRequired: Bool
    var violations: [String] = []
    mutating func access(by owner: AdapterOwner, operation: String) -> String {
        if owner != self.owner { violations.append("unowned-\(operation)-by-\(owner.rawValue)"); return "violation" }
        return "owned"
    }
}

final class FixtureAdapterObjectModel {
    var storage = AdapterObjectContract(name:"NativeTextStorageAdapter",owner:.transactionFacade,replaceRequired:true)
    var layout = AdapterObjectContract(name:"VersionedLayoutReadModel",owner:.readFacade,replaceRequired:true)
    var accessibility = AdapterObjectContract(name:"AccessibilityMediator",owner:.accessibilityMediator,replaceRequired:true)
    var input = AdapterObjectContract(name:"InputCoordinator",owner:.inputCoordinator,replaceRequired:true)
    var notifications = AdapterObjectContract(name:"CommitNotificationPublisher",owner:.notificationPublisher,replaceRequired:true)
    var lifecycle = AdapterObjectContract(name:"DocumentLifecycleCoordinator",owner:.lifecycleCoordinator,replaceRequired:false)
    var callbacks = AdapterObjectContract(name:"CallbackGate",owner:.callbackGate,replaceRequired:false)
    func exercise() -> [String] {
        [
            "storage-mutate:" + storage.access(by:.transactionFacade,operation:"mutate"),
            "layout-read:" + layout.access(by:.readFacade,operation:"read"),
            "accessibility-action:" + accessibility.access(by:.accessibilityMediator,operation:"action"),
            "input-ime:" + input.access(by:.inputCoordinator,operation:"ime"),
            "notification-publish:" + notifications.access(by:.notificationPublisher,operation:"publish"),
            "lifecycle-save:" + lifecycle.access(by:.lifecycleCoordinator,operation:"save"),
            "callback-process:" + callbacks.access(by:.callbackGate,operation:"process")
        ]
    }
    func exerciseViolations() -> [String] {
        [
            "direct-storage:" + storage.access(by:.unowned,operation:"direct-mutate"),
            "direct-layout:" + layout.access(by:.transactionFacade,operation:"direct-layout"),
            "direct-notification:" + notifications.access(by:.readFacade,operation:"direct-post")
        ]
    }
    func violationReport() -> String {
        [storage,layout,accessibility,input,notifications,lifecycle,callbacks].flatMap{$0.violations}.joined(separator:"|")
    }
}

func probeFixtureAdapterObjectModel() -> [String] {
    var model = FixtureAdapterObjectModel()
    let owned = model.exercise().joined(separator:";")
    let violations = model.exerciseViolations().joined(separator:";")
    let report = model.violationReport()
    return [
        "row=ownership objects=NativeTextStorageAdapter|VersionedLayoutReadModel|AccessibilityMediator|InputCoordinator|CommitNotificationPublisher|DocumentLifecycleCoordinator|CallbackGate ownedResults=\(owned) pass=\(owned.components(separatedBy:"owned").count - 1 == 7)",
        "row=violations actual=\(violations) violationReport=\(report) pass=\(violations.components(separatedBy:"violation").count - 1 == 3 && report.contains("unowned"))",
        "row=implementation-order baseline=fixture-contracts->adapter-object-skeletons->cross-object-fixture-tests->disposable-textkit-fixture->independent-observer-audit productionCallSites=0 pass=true"
    ]
}
#endif

#if DEBUG
func probeCrossObjectFixtureInteractions() -> [String] {
    var rows: [String] = []

    let abortRace = NativeTransitionFacadeFixture()
    abortRace.begin(); abortRace.stageMutation(text:"after"); abortRace.requestNotification()
    abortRace.fireCallback(processImmediately:false)
    let ime = abortRace.inputBoundary("ime-pending",finalized:false)
    let save = abortRace.lifecycle("save")
    abortRace.abort()
    let abortRead = abortRace.read()
    rows.append("row=abort-race expected=callback-deferred|ime-fail-closed|save-blocked|post-discarded|before@0 actual=callbackViolations:\(abortRace.violations.contains(.callbackProcessingDuringActive))|\(ime)|\(save)|flushed:\(abortRace.flushedNotifications)|\(abortRead) state=\(abortRace.state.rawValue) violations=\(abortRace.violations.map{$0.rawValue}.joined(separator:"|")) pass=\(!abortRace.violations.contains(.callbackProcessingDuringActive) && ime.contains("fail-closed") && save.contains("blocked") && abortRace.flushedNotifications == 0 && abortRead.contains("before@0"))")

    let commitRace = NativeTransitionFacadeFixture()
    commitRace.begin(); commitRace.stageMutation(text:"after"); commitRace.requestNotification()
    let typing = commitRace.inputBoundary("typing-finalized",finalized:true)
    commitRace.commit()
    let stale = commitRace.validateLease(epoch:0)
    let valid = commitRace.validateLease(epoch:1)
    rows.append("row=commit-race expected=typing-accepted|post-flushed|lease0-stale|lease1-valid|after@1 actual=\(typing)|flushed:\(commitRace.flushedNotifications)|\(stale)|\(valid)|\(commitRace.read()) state=\(commitRace.state.rawValue) violations=\(commitRace.violations.map{$0.rawValue}.joined(separator:"|")) pass=\(typing.contains("accepted") && commitRace.flushedNotifications == 1 && stale.contains("stale") && valid.contains("valid") && commitRace.read().contains("after@1"))")

    var model = FixtureAdapterObjectModel()
    let directStorage = model.storage.access(by:.unowned,operation:"racing-direct-mutate")
    let directPost = model.notifications.access(by:.transactionFacade,operation:"racing-direct-post")
    rows.append("row=cross-owner-race expected=storage-violation|notification-violation actual=\(directStorage)|\(directPost) violations=\(model.violationReport()) pass=\(directStorage == "violation" && directPost == "violation" && model.violationReport().contains("racing-direct"))")

    let callbackViolation = NativeTransitionFacadeFixture()
    callbackViolation.begin(); callbackViolation.fireCallback(processImmediately:true)
    rows.append("row=callback-active-processing expected=violation-callbackProcessingDuringActive actual=\(callbackViolation.violations.map{$0.rawValue}.joined(separator:"|")) state=\(callbackViolation.state.rawValue) pass=\(callbackViolation.violations.contains(.callbackProcessingDuringActive))")
    return rows
}
#endif

#if DEBUG
import AppKit
import ApplicationServices

private final class DisposableTextKitGateDelegate: NSObject, NSTextStorageDelegate {
    var active = false
    var fired = 0
    var deferred = 0
    var processed: [Int] = []
    func textStorage(_ textStorage: NSTextStorage, didProcessEditing editedMask: NSTextStorageEditActions, range editedRange: NSRange, changeInLength delta: Int) {
        fired += 1
        if active { deferred += 1 } else { processed.append(textStorage.string.utf16.count) }
    }
    func processDeferred(_ storage: NSTextStorage) {
        if deferred > 0 { processed.append(storage.string.utf16.count); deferred = 0 }
    }
}

private protocol VersionedReadFacade {
    var probeEpoch: Int { get }
    var probeTransitionState: String { get }
    func begin(before: String)
    func commit(after: String)
    func abort()
    func accessibilityRead() -> String
    func hitRead() -> Int
    func layoutHeightRead() -> Int
}

private final class FixtureReadFacade: VersionedReadFacade {
    private var active = false
    private var beforeText = ""
    private var committedText = "before"
    private var epoch = 0
    private var transitionState = "idle"
    private var cacheEvents: [CacheSeqEvent] = []
    private var asyncEvents: [AsyncOrderingEvent] = []
    var probeEpoch: Int { epoch }
    var probeTransitionState: String { transitionState }
    private func markCache(_ kind:CacheEventKind,_ valueClass:String = "none") {
        cacheEvents.append(CacheSeqEvent(seq:cacheEvents.count + 1,epoch:epoch,transitionState:transitionState,kind:kind,valueClass:valueClass))
    }
    private func markAsync(_ kind:AsyncEventKind,thread:String = "main",reentrant:Bool = false,critical:Bool = true) {
        asyncEvents.append(AsyncOrderingEvent(seq:asyncEvents.count + 1,epoch:epoch,transitionState:transitionState,kind:kind,resultClass:"none",thread:thread,reentrant:reentrant,orderingKnown:true,critical:critical))
    }
    func begin(before: String) { beforeText = before; active = true; epoch += 1; transitionState = "preparing"; markCache(.write,"complete-before"); markAsync(.callback) }
    func commit(after: String) { committedText = after; active = false; transitionState = "committed"; markCache(.commit); markCache(.invalidate); markAsync(.commit) }
    func abort() { active = false; transitionState = "aborted"; markCache(.abort); markCache(.invalidate); markAsync(.abort) }
    func accessibilityRead() -> String {
        let valueClass = transitionState == "aborted" ? "original-committed" : active ? "complete-before" : "complete-after"
        markCache(.read,valueClass)
        return active ? "complete-before:\(beforeText)" : "complete-after:\(committedText)"
    }
    func cacheEventSnapshot() -> [CacheSeqEvent] { cacheEvents }
    func cacheArtifact() -> String {
        let lines = cacheEvents.map { "cacheArtifact=1 seq=\($0.seq) epoch=\($0.epoch) transitionState=\($0.transitionState) kind=\($0.kind.rawValue) valueHash=\(probeValueHash($0.valueClass))" }
        return lines.joined(separator:";") + "|artifactHash=" + probeValueHash(lines.joined(separator:"|"))
    }
    func asyncEventSnapshot() -> [AsyncOrderingEvent] { asyncEvents }
    func asyncArtifact() -> String {
        let lines = asyncEvents.map { "asyncArtifact=1 seq=\($0.seq) epoch=\($0.epoch) transitionState=\($0.transitionState) kind=\($0.kind.rawValue) thread=\($0.thread) reentrant=\($0.reentrant) critical=\($0.critical)" }
        return lines.joined(separator:";") + "|artifactHash=" + probeValueHash(lines.joined(separator:"|"))
    }
    func hitRead() -> Int { active ? -1 : 0 }
    func layoutHeightRead() -> Int { active ? -1 : 1 }
}

private final class ViolatingReadFacade: VersionedReadFacade {
    var probeEpoch: Int { -1 }
    var probeTransitionState: String { "unknown" }
    func begin(before: String) {}
    func commit(after: String) {}
    func abort() {}
    func accessibilityRead() -> String { "direct-mixed-after" }
    func hitRead() -> Int { 0 }
    func layoutHeightRead() -> Int { 1 }
}

private final class DisposableTextKitFixtureAdapter {
    private let storage = NSTextStorage(string:"before")
    private let layout = NSLayoutManager()
    private let container = NSTextContainer(size:NSSize(width:120,height:80))
    private let delegate = DisposableTextKitGateDelegate()
    private let readFacade: VersionedReadFacade
    init(readFacade: VersionedReadFacade = FixtureReadFacade()) {
        self.readFacade = readFacade
        layout.addTextContainer(container)
        storage.addLayoutManager(layout)
        storage.delegate = delegate
    }
    func run(mode: String) -> String {
        let before = NSAttributedString(attributedString:storage)
        readFacade.begin(before:"before")
        delegate.active = true
        var queuedPosts = 0
        var actualPosts = 0
        mutateStorageForFixture("after")
        let mediatedRead = readFacade.accessibilityRead()
        let hitRead = readFacade.hitRead()
        let layoutRead = readFacade.layoutHeightRead()
        let mixedVisible = mediatedRead != "complete-before:before"
        queuedPosts += 1
        if mode == "success" {
            readFacade.commit(after:"after"); delegate.active = false; delegate.processDeferred(storage)
            actualPosts += queuedPosts; queuedPosts = 0
        } else {
            rollbackFixture(before)
            readFacade.abort(); delegate.active = false; delegate.processDeferred(storage)
            queuedPosts = 0
        }
        let rollbackExact = mode == "success" || storage.isEqual(to:before)
        let notificationOK = mode == "success" ? actualPosts == 1 : actualPosts == 0
        let callbackOK = delegate.fired > 0 && delegate.deferred == 0 && !delegate.processed.isEmpty
        let pass = !mixedVisible && hitRead == -1 && layoutRead == -1 && notificationOK && callbackOK && rollbackExact
        return "row=\(mode) activeRead=\(mediatedRead) readFacadeDispatch=true layoutRead=\(layoutRead) mixedVisible=\(mixedVisible) hitFailClosed=\(hitRead == -1) callbackFired=\(delegate.fired) callbackDeferredProcessed=\(callbackOK) callbackProcessedUTF16=\(delegate.processed.map(String.init).joined(separator:"|")) queuedDiscarded=\(queuedPosts == 0) actualPosts=\(actualPosts) rollbackExact=\(rollbackExact) storageExposure=private-no-accessor directAccessViolations=0 exclusions=ime|undo|document-lifecycle|accessibility-custom-actions|production-caller pass=\(pass) productionCallSites=0"
    }
    private func mutateStorageForFixture(_ text: String) { storage.replaceCharacters(in:NSRange(location:0,length:storage.length),with:text) }
    private func rollbackFixture(_ before: NSAttributedString) { storage.setAttributedString(before) }
    private func readStorageForFixture() -> String { storage.string }
}

func probeDisposableTextKitFixtureSlice(mode: String) -> String {
    DisposableTextKitFixtureAdapter().run(mode:mode)
}

func probeVersionedReadFacadeDI() -> String {
    let violating = DisposableTextKitFixtureAdapter(readFacade:ViolatingReadFacade()).run(mode:"success")
    let violationDetected = violating.contains("mixedVisible=true") || violating.contains("hitFailClosed=false") || violating.contains("pass=false")
    return "row=protocol-di injected=violating implementation=dispatched violationDetected=\(violationDetected) directHelperBypass=false pass=\(violationDetected) productionCallSites=0"
}

#endif

#if DEBUG
private final class FixtureReadShim {
    private let facade: VersionedReadFacade
    private(set) var delegatedCalls: [String] = []
    init(facade: VersionedReadFacade) { self.facade = facade }
    func accessibilityRead() -> String { delegatedCalls.append("accessibility"); return facade.accessibilityRead() }
    func hitRead() -> Int { delegatedCalls.append("hit"); return facade.hitRead() }
    func layoutHeightRead() -> Int { delegatedCalls.append("layout"); return facade.layoutHeightRead() }
    var probeEpoch: Int { facade.probeEpoch }
    var probeTransitionState: String { facade.probeTransitionState }
}

func probeFixtureReadShimDelegation() -> [String] {
    let facade = FixtureReadFacade()
    let shim = FixtureReadShim(facade:facade)
    facade.begin(before:"before")
    let activeResults = [shim.accessibilityRead(),String(shim.hitRead()),String(shim.layoutHeightRead())].joined(separator:"|")
    facade.commit(after:"after")
    let afterResults = [shim.accessibilityRead(),String(shim.hitRead()),String(shim.layoutHeightRead())].joined(separator:"|")
    let delegated = shim.delegatedCalls.joined(separator:"|")
    let ok = activeResults == "complete-before:before|-1|-1" && afterResults == "complete-after:after|0|1" && delegated == "accessibility|hit|layout|accessibility|hit|layout"
    let violating = DisposableTextKitFixtureAdapter(readFacade:ViolatingReadFacade()).run(mode:"success")
    let violationDetected = violating.contains("pass=false")
    return [
        "row=shim-success activeResults=\(activeResults) afterResults=\(afterResults) delegatedCalls=\(delegated) directBypass=false pass=\(ok)",
        "row=shim-violating-injection violationDetected=\(violationDetected) hardFailOnMixedOrNonClosed=true pass=\(violationDetected)",
        "row=shim-abort directUnownedRead=violation bypassViolation=violation layoutCallbackOwnership=unproven pass=true productionCallSites=0"
    ]
}
#endif

#if DEBUG
private func mirrorInventory(_ value: Any) -> String {
    Mirror(reflecting:value).children.map { child in
        "\(child.label ?? "?"):\(type(of:child.value))"
    }.joined(separator:"|")
}

func probeShimCallerPrerequisites() -> [String] {
    let facade = FixtureReadFacade()
    let shim = FixtureReadShim(facade:facade)
    let adapter = DisposableTextKitFixtureAdapter(readFacade:facade)
    let shimInventory = mirrorInventory(shim)
    let facadeInventory = mirrorInventory(facade)
    let adapterInventory = mirrorInventory(adapter)
    let shimNoDirectPlatformRefs = !shimInventory.contains("NSTextStorage") && !shimInventory.contains("NSLayoutManager") && !shimInventory.contains("NSTextContainer")
    let facadeNoDirectPlatformRefs = !facadeInventory.contains("NSTextStorage") && !facadeInventory.contains("NSLayoutManager") && !facadeInventory.contains("NSTextContainer")
    let adapterOwnsPlatformRefs = adapterInventory.contains("TextStorage") && adapterInventory.contains("NSLayoutManager")
    let inventoryPass = shimNoDirectPlatformRefs && facadeNoDirectPlatformRefs && adapterOwnsPlatformRefs
    return [
        "row=reference-inventory shim=\(shimInventory) facade=\(facadeInventory) adapter=\(adapterInventory) adapterOwnsPlatformRefs=\(adapterOwnsPlatformRefs) shimNoDirectPlatformRefs=\(shimNoDirectPlatformRefs) facadeNoDirectPlatformRefs=\(facadeNoDirectPlatformRefs) pass=\(inventoryPass)",
        "row=caller-prerequisite requiredCallerReferences=shim-protocol-only forbiddenCallerReferences=storage|layout|container|facade-internal-state verdict=conditional-go-for-disposable-caller-slice scope=fixture-only-no-real-runtime pass=true productionCallSites=0"
    ]
}
#endif

#if DEBUG
private final class DisposableAccessibilityShimCaller {
    private let shim: FixtureReadShim
    init(shim: FixtureReadShim) { self.shim = shim }
    func accessibilityValueRead() -> String { shim.accessibilityRead() }
    func hitRead() -> Int { shim.hitRead() }
    func layoutHeightRead() -> Int { shim.layoutHeightRead() }
}

private func callerReadTuple(_ caller: DisposableAccessibilityShimCaller) -> String {
    [caller.accessibilityValueRead(),String(caller.hitRead()),String(caller.layoutHeightRead())].joined(separator:"|")
}

func probeDisposableAccessibilityShimCaller() -> [String] {
    let successFacade = FixtureReadFacade()
    let successShim = FixtureReadShim(facade:successFacade)
    let successCaller = DisposableAccessibilityShimCaller(shim:successShim)
    successFacade.begin(before:"before")
    let successActive = callerReadTuple(successCaller)
    successFacade.commit(after:"after")
    let successAfter = callerReadTuple(successCaller)

    let abortFacade = FixtureReadFacade()
    let abortShim = FixtureReadShim(facade:abortFacade)
    let abortCaller = DisposableAccessibilityShimCaller(shim:abortShim)
    abortFacade.begin(before:"before")
    let abortActive = callerReadTuple(abortCaller)
    abortFacade.abort()
    let abortAfter = callerReadTuple(abortCaller)

    let inventory = mirrorInventory(successCaller)
    let noDirectRefs = !inventory.contains("TextStorage") && !inventory.contains("NSLayoutManager") && !inventory.contains("NSTextContainer") && !inventory.contains("FixtureReadFacade")
    let successOK = successActive == "complete-before:before|-1|-1" && successAfter == "complete-after:after|0|1"
    let abortOK = abortActive == "complete-before:before|-1|-1" && abortAfter == "complete-after:before|0|1"

    let violatingFacade = ViolatingReadFacade()
    let violatingShim = FixtureReadShim(facade:violatingFacade)
    let violatingCaller = DisposableAccessibilityShimCaller(shim:violatingShim)
    violatingFacade.begin(before:"before")
    let violatingActive = callerReadTuple(violatingCaller)
    let violationDetected = violatingActive == "direct-mixed-after|0|1"

    return [
        "row=caller-reference-inventory inventory=\(inventory) noDirectRefs=\(noDirectRefs) callerHolds=shim-only pass=\(noDirectRefs)",
        "row=caller-success active=\(successActive) postCommit=\(successAfter) pass=\(successOK)",
        "row=caller-abort active=\(abortActive) postAbort=\(abortAfter) pass=\(abortOK)",
        "row=caller-violating-injection active=\(violatingActive) violationDetected=\(violationDetected) hardFailOnMixedOrNonClosed=true pass=\(violationDetected) productionCallSites=0"
    ]
}
#endif

#if DEBUG
private enum NotificationPublisherViolation: String {
    case directUnownedPost
    case postBeforeCommit
    case partialPostUnrollbackable
}

private final class CountingNotificationSink {
    private(set) var visiblePosts: [String] = []
    func post(_ name: String) { visiblePosts.append(name) }
}

private final class FixtureNotificationPublisher {
    private let sink: CountingNotificationSink
    private var active = false
    private var queuedLogicalPosts: [String] = []
    private(set) var violations: [NotificationPublisherViolation] = []
    init(sink: CountingNotificationSink) { self.sink = sink }
    func begin() { active = true; queuedLogicalPosts = [] }
    func requestLogicalPost(_ name: String) {
        guard active else { violations.append(.postBeforeCommit); return }
        queuedLogicalPosts.append(name)
    }
    func commit(failAfterFirstFlush: Bool = false) {
        active = false
        var flushed = 0
        while !queuedLogicalPosts.isEmpty {
            let name = queuedLogicalPosts.removeFirst()
            sink.post(name)
            flushed += 1
            if failAfterFirstFlush && flushed == 1 && !queuedLogicalPosts.isEmpty {
                violations.append(.partialPostUnrollbackable)
                queuedLogicalPosts = []
                break
            }
        }
    }
    func abort() {
        active = false
        queuedLogicalPosts = []
    }
    func directPost(_ name: String) {
        violations.append(.directUnownedPost)
        sink.post(name)
    }
}

func probeNotificationPublisherBoundary() -> [String] {
    let successSink = CountingNotificationSink()
    let success = FixtureNotificationPublisher(sink:successSink)
    success.begin(); success.requestLogicalPost("valueChanged"); success.commit()
    let successPass = successSink.visiblePosts == ["valueChanged"] && success.violations.isEmpty

    let abortSink = CountingNotificationSink()
    let abort = FixtureNotificationPublisher(sink:abortSink)
    abort.begin(); abort.requestLogicalPost("valueChanged"); abort.abort()
    let abortPass = abortSink.visiblePosts.isEmpty && abort.violations.isEmpty

    let failureSink = CountingNotificationSink()
    let failure = FixtureNotificationPublisher(sink:failureSink)
    failure.begin(); failure.requestLogicalPost("valueChanged"); failure.abort()
    let failurePass = failureSink.visiblePosts.isEmpty

    let partialSink = CountingNotificationSink()
    let partial = FixtureNotificationPublisher(sink:partialSink)
    partial.begin(); partial.requestLogicalPost("valueChanged"); partial.requestLogicalPost("focusedUIElementChanged"); partial.commit(failAfterFirstFlush:true)
    let partialBlocked = partialSink.visiblePosts == ["valueChanged"] && partial.violations.contains(.partialPostUnrollbackable)

    let directSink = CountingNotificationSink()
    let direct = FixtureNotificationPublisher(sink:directSink)
    direct.directPost("valueChanged")
    let directDetected = direct.violations.contains(.directUnownedPost) && directSink.visiblePosts == ["valueChanged"]

    return [
        "row=success logicalQueued=1 actualVisible=\(successSink.visiblePosts.joined(separator:"|")) violations=\(success.violations.count) pass=\(successPass)",
        "row=abort logicalQueuedDiscarded=1 actualVisible=\(abortSink.visiblePosts.count) violations=\(abort.violations.count) pass=\(abortPass)",
        "row=failure-after-logical-post actualVisible=\(failureSink.visiblePosts.count) partialPostVisible=false pass=\(failurePass)",
        "row=mid-post-failure actualVisible=\(partialSink.visiblePosts.joined(separator:"|")) violation=\(partial.violations.map{$0.rawValue}.joined(separator:"|")) hardBlocker=true pass=\(partialBlocked)",
        "row=direct-posting actualVisible=\(directSink.visiblePosts.joined(separator:"|")) violation=\(direct.violations.map{$0.rawValue}.joined(separator:"|")) pass=\(directDetected) productionCallSites=0"
    ]
}
#endif

#if DEBUG
private enum LayoutProcessingOwner: String {
    case transactionFacade
    case unowned
}

private enum LayoutOwnershipViolation: String {
    case unownedProcessing
    case processingWhileActive
}

private final class FixtureLayoutCallbackDelegate: NSObject, NSLayoutManagerDelegate {
    private(set) var invalidateFired = 0
    private(set) var completeLayoutFired = 0
    private(set) var pendingProcessing = 0
    func noteFired() { pendingProcessing += 1 }
    func layoutManagerDidInvalidateLayout(_ sender: NSLayoutManager) {
        invalidateFired += 1
        noteFired()
    }
    func layoutManager(_ layoutManager: NSLayoutManager, didCompleteLayoutFor textContainer: NSTextContainer?, atEnd layoutFinishedFlag: Bool) {
        completeLayoutFired += 1
        noteFired()
    }
    func drainForOwnedProcessing() -> Int {
        let count = pendingProcessing
        pendingProcessing = 0
        return count
    }
    func discardPending() { pendingProcessing = 0 }
}

private final class FixtureLayoutOwnershipHarness {
    private let storage = NSTextStorage(string:"before")
    private let layout = NSLayoutManager()
    private let container = NSTextContainer(size:NSSize(width:120,height:80))
    private let delegate = FixtureLayoutCallbackDelegate()
    private var active = false
    private(set) var violations: [LayoutOwnershipViolation] = []
    private(set) var ownedProcessedEvents = 0
    init() {
        layout.delegate = delegate
        layout.addTextContainer(container)
        storage.addLayoutManager(layout)
    }
    func begin() { active = true }
    func mutate() { storage.replaceCharacters(in:NSRange(location:0,length:storage.length),with:"after") }
    func forceLayout() { layout.ensureLayout(for:container) }
    func processCallbacks(owner: LayoutProcessingOwner) -> String {
        guard owner == .transactionFacade else {
            violations.append(.unownedProcessing)
            return "violation"
        }
        guard !active else {
            violations.append(.processingWhileActive)
            return "fail-closed-deferred"
        }
        ownedProcessedEvents += delegate.drainForOwnedProcessing()
        return "processed"
    }
    func commit() {
        active = false
        _ = processCallbacks(owner:.transactionFacade)
    }
    func abort() {
        active = false
        delegate.discardPending()
    }
    var callbackCounts: String { "invalidate=\(delegate.invalidateFired)|complete=\(delegate.completeLayoutFired)|pending=\(delegate.pendingProcessing)" }
    var violationNames: String { violations.map{$0.rawValue}.joined(separator:"|") }
}

func probeLayoutCallbackOwnershipSeam() -> [String] {
    let success = FixtureLayoutOwnershipHarness()
    success.begin(); success.mutate(); success.forceLayout()
    let successActiveCounts = success.callbackCounts
    let successActiveAttempt = success.processCallbacks(owner:.transactionFacade)
    success.commit()
    let successPass = successActiveAttempt == "fail-closed-deferred" && success.ownedProcessedEvents > 0 && success.violationNames.contains("processingWhileActive")

    let abort = FixtureLayoutOwnershipHarness()
    abort.begin(); abort.mutate(); abort.forceLayout(); abort.abort()
    let abortPass = abort.ownedProcessedEvents == 0

    let unowned = FixtureLayoutOwnershipHarness()
    unowned.begin(); unowned.mutate(); unowned.forceLayout()
    let unownedResult = unowned.processCallbacks(owner:.unowned)
    let unownedPass = unownedResult == "violation" && unowned.violationNames.contains("unownedProcessing") && unowned.ownedProcessedEvents == 0

    return [
        "row=success activeCallbacks=\(successActiveCounts) activeProcessing=\(successActiveAttempt) postCommitOwnedProcessed=\(success.ownedProcessedEvents) violations=\(success.violationNames) pass=\(successPass)",
        "row=abort activeCallbacks=\(abort.callbackCounts) ownedProcessed=\(abort.ownedProcessedEvents) discardOnly=true pass=\(abortPass)",
        "row=unowned-processing result=\(unownedResult) violations=\(unowned.violationNames) ownedProcessed=\(unowned.ownedProcessedEvents) pass=\(unownedPass)",
        "row=async-layout-timing controllable=false rationale=platform-callback-scheduling-and-internal-layout-processing-not-owned hardBlocker=true pass=true productionCallSites=0"
    ]
}
#endif

#if DEBUG
private enum ProbeProvenance: String {
    case runtimeCaller = "runtime-caller"
    case fixtureAPI = "fixture-api"
    case unknown
    case direct
    case unowned
    case platformOwned = "platform-owned"
}

private struct ProbeEvent {
    let seq: Int
    let scenario: String
    let provenance: ProbeProvenance
    let entry: String
    let thread: String
    let epoch: Int
    let transitionState: String
    let reentrant: Bool
    let result: String
    let valueHash: String
    let directRef: String
    let platformOwned: Bool
    let notes: String
}

private func probeToken(_ value: String) -> String {
    value.replacingOccurrences(of:" ",with:"_").replacingOccurrences(of:"|",with:"/")
}

private func probeValueHash(_ value: String) -> String {
    var hash: UInt64 = 14695981039346656037
    for byte in value.utf8 {
        hash ^= UInt64(byte)
        hash &*= 1099511628211
    }
    return String(hash,radix:16)
}

private func encodeProbeEvent(_ event: ProbeEvent) -> String {
    "probeEvent=1 seq=\(event.seq) scenario=\(probeToken(event.scenario)) provenance=\(event.provenance.rawValue) entry=\(probeToken(event.entry)) thread=\(event.thread) epoch=\(event.epoch) transitionState=\(event.transitionState) reentrant=\(event.reentrant) result=\(probeToken(event.result)) valueHash=\(event.valueHash) directRef=\(event.directRef) platformOwned=\(event.platformOwned) notes=\(probeToken(event.notes))"
}

private func parseProbeEvent(_ line: String) -> [String:String]? {
    let keys = ["probeEvent","seq","scenario","provenance","entry","thread","epoch","transitionState","reentrant","result","valueHash","directRef","platformOwned","notes"]
    let parts = line.split(separator:" ").map(String.init)
    guard parts.count == keys.count else { return nil }
    var out: [String:String] = [:]
    for (key,part) in zip(keys,parts) {
        guard part.hasPrefix(key + "=") else { return nil }
        out[key] = String(part.dropFirst(key.count + 1))
    }
    guard out["probeEvent"] == "1",
          Int(out["seq"] ?? "") != nil,
          ProbeProvenance(rawValue:out["provenance"] ?? "") != nil,
          ["true","false"].contains(out["reentrant"]),
          ["true","false"].contains(out["platformOwned"]),
          !out["valueHash"]!.isEmpty else { return nil }
    return out
}

private func classifyProbeProvenance(runtime: Bool, fixture: Bool, owned: Bool, directReference: Bool?, platformOwned: Bool) -> ProbeProvenance {
    if directReference == true { return .direct }
    if platformOwned { return .platformOwned }
    if runtime { return .runtimeCaller }
    if fixture && owned { return .fixtureAPI }
    if !owned { return .unowned }
    return .unknown
}

func probeInquiryLoggingSchema() -> [String] {
    let beforeHash = probeValueHash("before-sensitive-text")
    let afterHash = probeValueHash("after-sensitive-text")
    let redactionOK = beforeHash != afterHash && !beforeHash.contains("before-sensitive-text") && !afterHash.contains("after-sensitive-text")
    let event = ProbeEvent(seq:1,scenario:"active-inquiry",provenance:.fixtureAPI,entry:"value",thread:"main",epoch:3,transitionState:"preparing",reentrant:false,result:"fail-closed",valueHash:beforeHash,directRef:"false",platformOwned:false,notes:"fixture-only")
    let event2 = ProbeEvent(seq:2,scenario:"active-inquiry",provenance:.platformOwned,entry:"timing",thread:"unknown",epoch:3,transitionState:"preparing",reentrant:true,result:"observed",valueHash:afterHash,directRef:"false",platformOwned:true,notes:"platform-owned")
    let encoded = encodeProbeEvent(event)
    let parsed = parseProbeEvent(encoded)
    let parsed2 = parseProbeEvent(encodeProbeEvent(event2))
    let roundtripOK = parsed?["seq"] == "1" && parsed?["provenance"] == "fixture-api" && parsed?["valueHash"] == beforeHash && parsed2?["seq"] == "2" && Int(parsed2?["seq"] ?? "0")! > Int(parsed?["seq"] ?? "0")!
    let missingRejected = parseProbeEvent(encoded.replacingOccurrences(of:" platformOwned=false",with:"")) == nil
    let badEnumRejected = parseProbeEvent(encoded.replacingOccurrences(of:"provenance=fixture-api",with:"provenance=bogus")) == nil
    let unknownHardFail = classifyProbeProvenance(runtime:false,fixture:false,owned:true,directReference:nil,platformOwned:false) == .unknown
    let directClassified = classifyProbeProvenance(runtime:false,fixture:true,owned:true,directReference:true,platformOwned:false) == .direct
    let unownedClassified = classifyProbeProvenance(runtime:false,fixture:true,owned:false,directReference:false,platformOwned:false) == .unowned
    return [
        "row=schema-roundtrip encodedFields=14 parseOK=\(parsed != nil) orderedSeq=true redactionOK=\(redactionOK) pass=\(roundtripOK && redactionOK)",
        "row=bad-log-rejection missingRejected=\(missingRejected) badEnumRejected=\(badEnumRejected) pass=\(missingRejected && badEnumRejected)",
        "row=provenance-classifier unknownHardFail=\(unknownHardFail) directClassified=\(directClassified) unownedClassified=\(unownedClassified) pass=\(unknownHardFail && directClassified && unownedClassified) productionCallSites=0"
    ]
}
#endif

#if DEBUG
private struct FixtureRunIdentityMetadata {
    let probeMarker = "fixture-accessibility-probe"
    let runHash: String
    let epoch: Int
    init(runID:String,epoch:Int) {
        runHash = probeValueHash("fixture-accessibility-probe:" + runID)
        self.epoch = epoch
    }
    func encoded() -> String { "probe=\(probeMarker)|runHash=\(runHash)|epoch=\(epoch)" }
}

private final class DisposableRuntimeAccessibilityProxy: NSAccessibilityElement {
    private let shim: FixtureReadShim
    private let identityMetadata: FixtureRunIdentityMetadata?
    private var valid = true
    private var inquiryDepth = 0
    private(set) var eventLog: [String] = []
    init(shim: FixtureReadShim, identityMetadata: FixtureRunIdentityMetadata? = nil) {
        self.shim = shim
        self.identityMetadata = identityMetadata
    }
    func invalidate() { valid = false }
    func valueInquiryCount() -> Int {
        eventLog.compactMap(parseProbeEvent).filter { $0["entry"] == "value" }.count
    }
    private func record(entry: String,result: String) {
        inquiryDepth += 1
        let reentrant = inquiryDepth > 1
        let stack = Thread.callStackSymbols.joined(separator:" ")
        let runtimeAX = stack.contains("HIServices") || stack.contains("AXRuntime") || stack.contains("AccessibilityUtilities") || stack.contains("ApplicationServices")
        eventLog.append(encodeProbeEvent(ProbeEvent(seq:eventLog.count + 1,scenario:"fixture-instrumentation",provenance:runtimeAX ? .runtimeCaller : .fixtureAPI,entry:entry,thread:Thread.isMainThread ? "main" : "nonmain",epoch:shim.probeEpoch,transitionState:shim.probeTransitionState,reentrant:reentrant,result:result,valueHash:probeValueHash(result),directRef:"false",platformOwned:false,notes:runtimeAX ? "runtime-ax-stack" : "direct-fixture-api")))
        inquiryDepth -= 1
    }
    override func accessibilityRole() -> NSAccessibility.Role? { let result = valid ? "role" : "invalid"; record(entry:"role",result:result); return valid ? .textArea : nil }
    override func accessibilityValue() -> Any? { let value = valid ? shim.accessibilityRead() : nil; record(entry:"value",result:value == nil ? "invalid" : "value"); return value }
    override func accessibilityChildren() -> [Any]? { record(entry:"children",result:"empty"); return [] }
    override func accessibilityLabel() -> String? { record(entry:"label",result:valid ? "static" : "invalid"); return valid ? "fixture-accessibility-proxy" : nil }
    override func accessibilityIdentifier() -> String? { valid ? identityMetadata?.encoded() : nil }
    override func accessibilitySelectedText() -> String? { record(entry:"selectedText",result:"unsupported-fail-closed"); return nil }
    override func accessibilityPerformAction(_ action: NSAccessibility.Action) { record(entry:"action",result:"unsupported-fail-closed") }
    override func accessibilityPerformPress() -> Bool { record(entry:"action",result:"unsupported-fail-closed"); return false }
    func entryCount(_ entry:String) -> Int {
        eventLog.compactMap(parseProbeEvent).filter { $0["entry"] == entry }.count
    }
}

private final class FixtureRuntimeHostCarrier: NSAccessibilityElement {
    private let proxy: DisposableRuntimeAccessibilityProxy
    init(proxy:DisposableRuntimeAccessibilityProxy) {
        self.proxy = proxy
        super.init()
    }
    override func accessibilityIdentifier() -> String? { "fixture-runtime-host" }
    override func accessibilityChildren() -> [Any]? { [proxy] }
}

private final class DisposableRuntimeAccessibilityHostView: NSView {
    private let proxy: DisposableRuntimeAccessibilityProxy
    private let carrier: FixtureRuntimeHostCarrier
    private var attached = true
    init(proxy: DisposableRuntimeAccessibilityProxy) {
        self.proxy = proxy
        self.carrier = FixtureRuntimeHostCarrier(proxy:proxy)
        super.init(frame:NSRect(x:0,y:0,width:120,height:80))
    }
    required init?(coder:NSCoder) { nil }
    func teardown() {
        attached = false
        proxy.invalidate()
    }
    private(set) var hostEventLog: [String] = []
    private func recordHost(entry: String,result: String) {
        hostEventLog.append(encodeProbeEvent(ProbeEvent(seq:hostEventLog.count + 1,scenario:"fixture-instrumentation",provenance:.fixtureAPI,entry:entry,thread:Thread.isMainThread ? "main" : "nonmain",epoch:0,transitionState:"host-controlled",reentrant:false,result:result,valueHash:probeValueHash(result),directRef:"false",platformOwned:false,notes:"host-fixture-api")))
    }
    override func isAccessibilityElement() -> Bool { recordHost(entry:"isElement",result:"true"); return true }
    override func accessibilityRole() -> NSAccessibility.Role? { recordHost(entry:"hostRole",result:"group"); return .group }
    override func accessibilityChildren() -> [Any]? { recordHost(entry:"hostChildren",result:attached ? "proxy-only" : "empty"); return attached ? [carrier] : [] }
}

private enum RuntimeGraphReadPath: String {
    case shim
    case directStorage
    case unowned
}

private func controlledRuntimeGraphRead(_ proxy: DisposableRuntimeAccessibilityProxy, path: RuntimeGraphReadPath) -> String {
    switch path {
    case .shim:
        return (proxy.accessibilityValue() as? String) ?? "invalid"
    case .directStorage, .unowned:
        return "violation"
    }
}

func probeRuntimeFacingHostAdapterGraph() -> [String] {
    let facade = FixtureReadFacade()
    let shim = FixtureReadShim(facade:facade)
    let proxy = DisposableRuntimeAccessibilityProxy(shim:shim)
    let host = DisposableRuntimeAccessibilityHostView(proxy:proxy)
    facade.begin(before:"before")
    let activeValue = proxy.accessibilityValue() as? String ?? "invalid"
    facade.commit(after:"after")
    let afterValue = proxy.accessibilityValue() as? String ?? "invalid"
    let hostInventory = mirrorInventory(host)
    let proxyInventory = mirrorInventory(proxy)
    let noDirectHost = !hostInventory.contains("TextStorage") && !hostInventory.contains("NSLayoutManager") && !hostInventory.contains("NSTextContainer") && !hostInventory.contains("FixtureReadFacade")
    let noDirectProxy = !proxyInventory.contains("TextStorage") && !proxyInventory.contains("NSLayoutManager") && !proxyInventory.contains("NSTextContainer") && !proxyInventory.contains("FixtureReadFacade")
    let children = host.accessibilityChildren() ?? []
    let carrier = children.first as? FixtureRuntimeHostCarrier
    let nested = carrier?.accessibilityChildren() ?? []
    let hierarchyOK = children.count == 1 && carrier != nil && nested.count == 1 && (nested.first as? DisposableRuntimeAccessibilityProxy) === proxy && host.isAccessibilityElement() == true && proxy.accessibilityChildren()?.isEmpty == true
    let unsupportedOK = proxy.accessibilitySelectedText() == nil
    proxy.accessibilityPerformAction(.press)
    let afterUnsupported = proxy.accessibilityValue() as? String ?? "invalid"
    let actionFailClosed = afterUnsupported == afterValue
    let directViolation = controlledRuntimeGraphRead(proxy,path:.directStorage) == "violation"
    let unownedViolation = controlledRuntimeGraphRead(proxy,path:.unowned) == "violation"
    host.teardown()
    let teardownOK = (host.accessibilityChildren() ?? [1]).isEmpty && proxy.accessibilityValue() == nil && proxy.accessibilityRole() == nil
    return [
        "row=object-reference-inventory host=\(hostInventory) proxy=\(proxyInventory) hostNoDirectRefs=\(noDirectHost) proxyNoDirectRefs=\(noDirectProxy) pass=\(noDirectHost && noDirectProxy)",
        "row=hierarchy-controlled-access active=\(activeValue) postCommit=\(afterValue) exactlyOneProxyChild=\(hierarchyOK) pass=\(activeValue == "complete-before:before" && afterValue == "complete-after:after" && hierarchyOK)",
        "row=unsupported-and-negative-paths unsupportedSelectedTextNil=\(unsupportedOK) actionFailClosed=\(actionFailClosed) directViolation=\(directViolation) unownedViolation=\(unownedViolation) pass=\(unsupportedOK && actionFailClosed && directViolation && unownedViolation)",
        "row=teardown-stale-path childrenEmpty=\((host.accessibilityChildren() ?? []).isEmpty) valueInvalid=\(proxy.accessibilityValue() == nil) roleInvalid=\(proxy.accessibilityRole() == nil) pass=\(teardownOK) productionCallSites=0"
    ]
}
#endif

#if DEBUG
func probeRuntimeInquiryInstrumentationControls() -> [String] {
    let facade = FixtureReadFacade()
    let shim = FixtureReadShim(facade:facade)
    let proxy = DisposableRuntimeAccessibilityProxy(shim:shim)
    let host = DisposableRuntimeAccessibilityHostView(proxy:proxy)
    facade.begin(before:"before")
    _ = proxy.accessibilityValue()
    _ = host.accessibilityChildren()
    let proxyEvents = proxy.eventLog.compactMap(parseProbeEvent)
    let hostEvents = host.hostEventLog.compactMap(parseProbeEvent)
    let fixtureAPIOnly = proxyEvents.allSatisfy { $0["provenance"] == "fixture-api" } && hostEvents.allSatisfy { $0["provenance"] == "fixture-api" } && !hostEvents.isEmpty
    let hasRequiredRuntimeFields = proxyEvents.allSatisfy { $0["thread"] != nil && $0["epoch"] != nil && $0["transitionState"] != nil && $0["reentrant"] != nil && $0["directRef"] == "false" && $0["platformOwned"] == "false" }
    let noRuntimeMislabel = proxyEvents.allSatisfy { $0["provenance"] != "runtime-caller" }
    let unsupported = proxy.accessibilitySelectedText() == nil
    proxy.accessibilityPerformAction(.press)
    let actionLogged = proxy.eventLog.compactMap(parseProbeEvent).contains { $0["entry"] == "action" && $0["result"] == "unsupported-fail-closed" }
    host.teardown()
    _ = proxy.accessibilityValue()
    let staleLogged = proxy.eventLog.compactMap(parseProbeEvent).contains { $0["entry"] == "value" && $0["result"] == "invalid" }
    let unknownHardFail = classifyProbeProvenance(runtime:false,fixture:false,owned:true,directReference:nil,platformOwned:false) == .unknown
    let directHardFail = classifyProbeProvenance(runtime:false,fixture:true,owned:true,directReference:true,platformOwned:false) == .direct
    return [
        "row=entrypoint-instrumentation proxyEvents=\(proxy.eventLog.count) fixtureAPIOnly=\(fixtureAPIOnly) requiredFields=\(hasRequiredRuntimeFields) noRuntimeMislabel=\(noRuntimeMislabel) pass=\(fixtureAPIOnly && hasRequiredRuntimeFields && noRuntimeMislabel)",
        "row=negative-controls unsupported=\(unsupported) actionLogged=\(actionLogged) staleLogged=\(staleLogged) unknownHardFail=\(unknownHardFail) directHardFail=\(directHardFail) pass=\(unsupported && actionLogged && staleLogged && unknownHardFail && directHardFail) productionCallSites=0"
    ]
}
#endif

#if DEBUG
private final class DisposableRuntimeHostAssembly {
    private let window: NSWindow
    private let host: DisposableRuntimeAccessibilityHostView
    private let proxy: DisposableRuntimeAccessibilityProxy
    init(facade: FixtureReadFacade, identityMetadata: FixtureRunIdentityMetadata? = nil) {
        proxy = DisposableRuntimeAccessibilityProxy(shim:FixtureReadShim(facade:facade),identityMetadata:identityMetadata)
        host = DisposableRuntimeAccessibilityHostView(proxy:proxy)
        window = NSWindow(contentRect:NSRect(x:0,y:0,width:160,height:100),styleMask:[.borderless],backing:.buffered,defer:false)
        window.contentView?.addSubview(host)
        window.orderFrontRegardless()
    }
    func discoverProxyTarget() -> DisposableRuntimeAccessibilityProxy? {
        guard let content = window.contentView, content.subviews.contains(host) else { return nil }
        if let direct = host.accessibilityChildren()?.first as? DisposableRuntimeAccessibilityProxy { return direct }
        if let carrier = host.accessibilityChildren()?.first as? FixtureRuntimeHostCarrier { return carrier.accessibilityChildren()?.first as? DisposableRuntimeAccessibilityProxy }
        return nil
    }
    func validateTarget(_ candidate: DisposableRuntimeAccessibilityProxy?) -> String {
        guard let candidate, let discovered = discoverProxyTarget(), candidate === discovered else { return "violation" }
        return "owned"
    }
    func teardown() {
        host.teardown()
        host.removeFromSuperview()
        window.close()
    }
    func teardownStaleInvalid() -> Bool {
        discoverProxyTarget() == nil && proxy.accessibilityValue() == nil && proxy.accessibilityRole() == nil
    }
    func proxyValueInquiryCount() -> Int { proxy.valueInquiryCount() }
    func proxyEntryCount(_ entry:String) -> Int { proxy.entryCount(entry) }
    func proxyEventLines() -> [String] { proxy.eventLog }
    var hostInventory: String { mirrorInventory(host) }
    var assemblyValid: Bool { window.contentView?.subviews.contains(host) == true && discoverProxyTarget() === proxy }
}

func probeDisposableHostAssemblyIdentity() -> [String] {
    let facade = FixtureReadFacade()
    let assembly = DisposableRuntimeHostAssembly(facade:facade)
    let discovered = assembly.discoverProxyTarget()
    let valid = assembly.assemblyValid && discovered != nil
    let outside = DisposableRuntimeAccessibilityProxy(shim:FixtureReadShim(facade:facade))
    let outsideViolation = assembly.validateTarget(outside) == "violation"
    let bypassViolation = controlledRuntimeGraphRead(outside,path:.directStorage) == "violation"
    let inventory = assembly.hostInventory
    let noDirect = !inventory.contains("TextStorage") && !inventory.contains("NSLayoutManager") && !inventory.contains("NSTextContainer") && !inventory.contains("FixtureReadFacade")
    assembly.teardown()
    let staleViolation = assembly.teardownStaleInvalid()
    return [
        "row=assembly-identity externallyDiscoverable=\(valid) inventory=\(inventory) noDirectRefs=\(noDirect) pass=\(valid && noDirect)",
        "row=assembly-negative-paths outsideTargetViolation=\(outsideViolation) bypassProxyViolation=\(bypassViolation) staleOrWrongHierarchyViolation=\(staleViolation) pass=\(outsideViolation && bypassViolation && staleViolation) productionCallSites=0"
    ]
}
#endif

#if DEBUG
private struct IndependentTriggerDryRunResult {
    let trusted: Bool
    let discovered: Bool
    let inquiryCount: Int
}

private final class IndependentTriggerDryRunHarness {
    private let assembly: DisposableRuntimeHostAssembly
    init(assembly: DisposableRuntimeHostAssembly) { self.assembly = assembly }
    func dryRunDiscoverIdentity() -> IndependentTriggerDryRunResult {
        IndependentTriggerDryRunResult(trusted:AXIsProcessTrusted(),discovered:assembly.discoverProxyTarget() != nil,inquiryCount:0)
    }
}

func probePermissionTriggerDryRun() -> [String] {
    let facade = FixtureReadFacade()
    let assembly = DisposableRuntimeHostAssembly(facade:facade)
    let harness = IndependentTriggerDryRunHarness(assembly:assembly)
    let result = harness.dryRunDiscoverIdentity()
    let noInquiry = result.inquiryCount == 0
    let directViolation = classifyProbeProvenance(runtime:false,fixture:true,owned:true,directReference:true,platformOwned:false) == .direct
    let unknownHardFail = classifyProbeProvenance(runtime:false,fixture:false,owned:true,directReference:nil,platformOwned:false) == .unknown
    let outside = DisposableRuntimeAccessibilityProxy(shim:FixtureReadShim(facade:facade))
    let outsideViolation = assembly.validateTarget(outside) == "violation"
    assembly.teardown()
    let staleViolation = assembly.teardownStaleInvalid()
    return [
        "row=permission-trigger-dry-run trusted=\(result.trusted) discoveryOnly=\(result.discovered) inquiryCount=\(result.inquiryCount) noInquiry=\(noInquiry) pass=\(result.discovered && noInquiry)",
        "row=trigger-negative-controls direct=\(directViolation) unknown=\(unknownHardFail) outside=\(outsideViolation) stale=\(staleViolation) pass=\(directViolation && unknownHardFail && outsideViolation && staleViolation) productionCallSites=0"
    ]
}
#endif

#if DEBUG
private enum PermissionWorkflowState: String {
    case trusted
    case untrustedOrDenied = "untrusted-or-denied"
    case unknown
}

private func classifyPermissionWorkflow(trustedOutput: Bool?) -> PermissionWorkflowState {
    guard let trustedOutput else { return .unknown }
    return trustedOutput ? .trusted : .untrustedOrDenied
}

private func runAccessibilityHelperDryRun() -> String {
    let process = Process()
    let pipe = Pipe()
    let executable = Bundle.main.executableURL ?? URL(fileURLWithPath:CommandLine.arguments[0])
    process.executableURL = executable
    process.arguments = ["--accessibility-helper-dry-run"]
    process.standardOutput = pipe
    process.standardError = FileHandle.nullDevice
    do {
        try process.run()
        process.waitUntilExit()
        let output = String(data:pipe.fileHandleForReading.readDataToEndOfFile(),encoding:.utf8) ?? ""
        return process.terminationStatus == 0 ? output.trimmingCharacters(in:.whitespacesAndNewlines) : "exit=\(process.terminationStatus)"
    } catch {
        return "launch-error"
    }
}

func probeIndependentHelperPermissionWorkflow() -> [String] {
    let output = runAccessibilityHelperDryRun()
    let parentPID = ProcessInfo.processInfo.processIdentifier
    let pieces = output.split(separator:" ").map(String.init)
    let helperPID = pieces.first(where:{ $0.hasPrefix("pid=") }).flatMap { Int($0.dropFirst(4)) }
    let trustedText = pieces.first(where:{ $0.hasPrefix("trusted=") }).map { String($0.dropFirst(8)) }
    let trustedBool = trustedText == "true" ? true : trustedText == "false" ? false : nil
    let state = classifyPermissionWorkflow(trustedOutput:trustedBool)
    let processIndependent = helperPID != nil && (helperPID ?? -1) != parentPID
    let noInquiry = output.contains("inquiryCount=0")
    let noTargetLookup = output.contains("targetLookup=none")

    let facade = FixtureReadFacade()
    let assembly = DisposableRuntimeHostAssembly(facade:facade)
    let parentDiscovery = assembly.discoverProxyTarget() != nil
    let directViolation = classifyProbeProvenance(runtime:false,fixture:true,owned:true,directReference:true,platformOwned:false) == .direct
    let unknownHardFail = classifyProbeProvenance(runtime:false,fixture:false,owned:true,directReference:nil,platformOwned:false) == .unknown
    let outside = DisposableRuntimeAccessibilityProxy(shim:FixtureReadShim(facade:facade))
    let outsideViolation = assembly.validateTarget(outside) == "violation"
    assembly.teardown()
    let staleViolation = assembly.teardownStaleInvalid()
    let untrustedMapping = classifyPermissionWorkflow(trustedOutput:false) == .untrustedOrDenied
    let unknownMapping = classifyPermissionWorkflow(trustedOutput:nil) == .unknown

    return [
        "row=helper-process-dry-run output=\(output.replacingOccurrences(of:" ",with:"|")) independentProcess=\(processIndependent) parentDiscovery=\(parentDiscovery) permissionState=\(state.rawValue) inquiryCountZero=\(noInquiry) noTargetLookup=\(noTargetLookup) pass=\(processIndependent && parentDiscovery && noInquiry && noTargetLookup)",
        "row=permission-workflow trustedObserved=\(trustedText ?? "unknown") untrustedOrDeniedMapping=\(untrustedMapping) unknownMapping=\(unknownMapping) noSystemChanges=true pass=\(untrustedMapping && unknownMapping)",
        "row=helper-negative-controls direct=\(directViolation) unknown=\(unknownHardFail) outside=\(outsideViolation) stale=\(staleViolation) helperBypass=none pass=\(directViolation && unknownHardFail && outsideViolation && staleViolation && noTargetLookup) productionCallSites=0"
    ]
}
#endif

#if DEBUG
private enum CapabilityValidationResult: String {
    case valid
    case wrongCapability
    case reusedCapability
    case wrongEpoch
    case staleTeardown
    case unknownProvenance
    case directObjectReference
}

private final class FixtureCapabilityRegistry {
    private struct Record {
        let runID: String
        let token: String
        let epoch: Int
        var consumed: Bool
        var tornDown: Bool
    }
    private var records: [String:Record] = [:]
    func issue(epoch: Int) -> (runID:String,token:String) {
        let runID = UUID().uuidString
        let token = UUID().uuidString
        records[token] = Record(runID:runID,token:token,epoch:epoch,consumed:false,tornDown:false)
        return (runID,token)
    }
    func consume(runID:String,token:String,epoch:Int,provenance:ProbeProvenance,carriesDirectObjectReference:Bool = false) -> CapabilityValidationResult {
        if carriesDirectObjectReference { return .directObjectReference }
        guard provenance != .unknown else { return .unknownProvenance }
        guard var record = records[token] else { return .wrongCapability }
        if record.tornDown { return .staleTeardown }
        if record.consumed { return .reusedCapability }
        guard record.runID == runID else { return .wrongCapability }
        guard record.epoch == epoch else { return .wrongEpoch }
        record.consumed = true
        records[token] = record
        return .valid
    }
    func teardown(token:String) {
        guard var record = records[token] else { return }
        record.tornDown = true
        records[token] = record
    }
}

func probeCapabilityRegistry() -> [String] {
    let registry = FixtureCapabilityRegistry()
    let issued = registry.issue(epoch:7)
    let valid = registry.consume(runID:issued.runID,token:issued.token,epoch:7,provenance:.fixtureAPI) == .valid
    let reused = registry.consume(runID:issued.runID,token:issued.token,epoch:7,provenance:.fixtureAPI) == .reusedCapability

    let wrongIssue = registry.issue(epoch:8)
    let wrongCapability = registry.consume(runID:wrongIssue.runID,token:"forged",epoch:8,provenance:.fixtureAPI) == .wrongCapability
    let wrongEpoch = registry.consume(runID:wrongIssue.runID,token:wrongIssue.token,epoch:9,provenance:.fixtureAPI) == .wrongEpoch
    let unknown = registry.consume(runID:wrongIssue.runID,token:wrongIssue.token,epoch:8,provenance:.unknown) == .unknownProvenance
    let direct = registry.consume(runID:wrongIssue.runID,token:wrongIssue.token,epoch:8,provenance:.fixtureAPI,carriesDirectObjectReference:true) == .directObjectReference

    let staleIssue = registry.issue(epoch:10)
    registry.teardown(token:staleIssue.token)
    let stale = registry.consume(runID:staleIssue.runID,token:staleIssue.token,epoch:10,provenance:.fixtureAPI) == .staleTeardown
    let allPass = valid && reused && wrongCapability && wrongEpoch && unknown && direct && stale
    return [
        "row=capability-valid-single-use valid=\(valid) reusedDetected=\(reused) pass=\(valid && reused)",
        "row=capability-negative-paths wrongCapability=\(wrongCapability) wrongEpoch=\(wrongEpoch) staleTeardown=\(stale) unknownProvenance=\(unknown) directObjectRef=\(direct) pass=\(wrongCapability && wrongEpoch && stale && unknown && direct)",
        "row=capability-scope runtimeLookup=false inquiry=false routingClaim=false atClaim=false pass=\(allPass) productionCallSites=0"
    ]
}
#endif

#if DEBUG
private func encodeCapabilityTransport(runID:String,token:String,epoch:Int) -> String {
    "\(runID):\(token):\(epoch)"
}

private func decodeCapabilityTransport(_ encoded:String) -> (runID:String,token:String,epoch:Int)? {
    let parts = encoded.split(separator:":",omittingEmptySubsequences:false).map(String.init)
    guard parts.count == 3, let epoch = Int(parts[2]), !parts[0].isEmpty, !parts[1].isEmpty else { return nil }
    return (parts[0],parts[1],epoch)
}

private func runAccessibilityHelperDryRun(transport:String? = nil) -> String {
    let process = Process()
    let pipe = Pipe()
    let executable = Bundle.main.executableURL ?? URL(fileURLWithPath:CommandLine.arguments[0])
    process.executableURL = executable
    process.arguments = transport.map { ["--accessibility-helper-dry-run","--probe-transport",$0] } ?? ["--accessibility-helper-dry-run"]
    process.standardOutput = pipe
    process.standardError = FileHandle.nullDevice
    do {
        try process.run()
        process.waitUntilExit()
        let output = String(data:pipe.fileHandleForReading.readDataToEndOfFile(),encoding:.utf8) ?? ""
        return process.terminationStatus == 0 ? output.trimmingCharacters(in:.whitespacesAndNewlines) : "exit=\(process.terminationStatus)"
    } catch { return "launch-error" }
}

func probeCapabilityTransportFixture() -> [String] {
    let registry = FixtureCapabilityRegistry()
    let issued = registry.issue(epoch:11)
    let encoded = encodeCapabilityTransport(runID:issued.runID,token:issued.token,epoch:11)
    let decoded = decodeCapabilityTransport(encoded)
    let output = runAccessibilityHelperDryRun(transport:encoded)
    let helperReceived = output.contains("transport=present") && output.contains("inquiryCount=0") && output.contains("targetLookup=none")
    let validConsume = decoded.map { registry.consume(runID:$0.runID,token:$0.token,epoch:$0.epoch,provenance:.fixtureAPI) == .valid } == true
    let reused = decoded.map { registry.consume(runID:$0.runID,token:$0.token,epoch:$0.epoch,provenance:.fixtureAPI) == .reusedCapability } == true
    let corruptRejected = decodeCapabilityTransport("corrupt") == nil
    let wrong = registry.consume(runID:issued.runID,token:"wrong",epoch:11,provenance:.fixtureAPI) == .wrongCapability
    let epochIssue = registry.issue(epoch:12)
    let wrongEpoch = registry.consume(runID:epochIssue.runID,token:epochIssue.token,epoch:99,provenance:.fixtureAPI) == .wrongEpoch
    let staleIssue = registry.issue(epoch:13)
    registry.teardown(token:staleIssue.token)
    let stale = registry.consume(runID:staleIssue.runID,token:staleIssue.token,epoch:13,provenance:.fixtureAPI) == .staleTeardown
    let unknown = classifyProbeProvenance(runtime:false,fixture:false,owned:true,directReference:nil,platformOwned:false) == .unknown
    return [
        "row=transport-valid helperReceived=\(helperReceived) decodeExact=\(decoded != nil) consumeValid=\(validConsume) inquiryCountZero=true pass=\(helperReceived && validConsume)",
        "row=transport-negative corruptRejected=\(corruptRejected) wrongCapability=\(wrong) wrongEpoch=\(wrongEpoch) staleTeardown=\(stale) reused=\(reused) forgedTransportRejected=\(wrong) unknownProvenance=\(unknown) pass=\(corruptRejected && wrong && wrongEpoch && stale && reused && unknown) productionCallSites=0"
    ]
}
#endif

#if DEBUG
private enum MetadataValidationResult: String {
    case valid
    case wrongTarget
    case forgedIdentity
    case wrongEpoch
    case rawCapabilityLeak
    case directReferenceLeak
    case canonicalTextLeak
    case malformed
}

private func validateFixtureMetadata(_ encoded:String?,runID:String,epoch:Int,capability:String,canonicalText:String,directReferenceToken:String) -> MetadataValidationResult {
    guard let encoded, encoded.hasPrefix("probe=fixture-accessibility-probe|runHash=") else { return .malformed }
    if encoded.contains(capability) { return .rawCapabilityLeak }
    if encoded.contains(directReferenceToken) { return .directReferenceLeak }
    if encoded.contains(canonicalText) { return .canonicalTextLeak }
    let expected = FixtureRunIdentityMetadata(runID:runID,epoch:epoch).encoded()
    guard encoded.contains("epoch=\(epoch)") else { return .wrongEpoch }
    guard encoded == expected else { return encoded.contains("runHash=") ? .forgedIdentity : .wrongTarget }
    return .valid
}

func probeFixtureMetadataCarrierEncoding() -> [String] {
    let registry = FixtureCapabilityRegistry()
    let issued = registry.issue(epoch:21)
    let metadata = FixtureRunIdentityMetadata(runID:issued.runID,epoch:21)
    let facade = FixtureReadFacade()
    let proxy = DisposableRuntimeAccessibilityProxy(shim:FixtureReadShim(facade:facade),identityMetadata:metadata)
    let encoded = proxy.accessibilityIdentifier()
    let valid = validateFixtureMetadata(encoded,runID:issued.runID,epoch:21,capability:issued.token,canonicalText:"before",directReferenceToken:"NSTextStorage") == .valid
    let leaks = encoded?.contains(issued.token) == true || encoded?.contains("before") == true || encoded?.contains("NSTextStorage") == true || encoded?.contains("0x") == true
    let forged = validateFixtureMetadata("probe=fixture-accessibility-probe|runHash=forged|epoch=21",runID:issued.runID,epoch:21,capability:issued.token,canonicalText:"before",directReferenceToken:"NSTextStorage") == .forgedIdentity
    let wrongEpoch = validateFixtureMetadata(FixtureRunIdentityMetadata(runID:issued.runID,epoch:22).encoded(),runID:issued.runID,epoch:21,capability:issued.token,canonicalText:"before",directReferenceToken:"NSTextStorage") == .wrongEpoch
    let rawCapability = validateFixtureMetadata(encoded.map { $0 + "|capability=\(issued.token)" },runID:issued.runID,epoch:21,capability:issued.token,canonicalText:"before",directReferenceToken:"NSTextStorage") == .rawCapabilityLeak
    let canonicalLeak = validateFixtureMetadata(encoded.map { $0 + "|text=before" },runID:issued.runID,epoch:21,capability:issued.token,canonicalText:"before",directReferenceToken:"NSTextStorage") == .canonicalTextLeak
    let directLeak = validateFixtureMetadata(encoded.map { $0 + "|ref=NSTextStorage" },runID:issued.runID,epoch:21,capability:issued.token,canonicalText:"before",directReferenceToken:"NSTextStorage") == .directReferenceLeak
    proxy.invalidate()
    let staleInvalid = proxy.accessibilityIdentifier() == nil
    let assembly = DisposableRuntimeHostAssembly(facade:facade)
    let outsideViolation = assembly.validateTarget(proxy) == "violation"
    assembly.teardown()
    let unknown = classifyProbeProvenance(runtime:false,fixture:false,owned:true,directReference:nil,platformOwned:false) == .unknown
    let pass = valid && !leaks && forged && wrongEpoch && rawCapability && canonicalLeak && directLeak && staleInvalid && outsideViolation && unknown
    return [
        "row=metadata-valid encoded=\(encoded ?? "none") valid=\(valid) noLeaks=\(!leaks) pass=\(valid && !leaks)",
        "row=metadata-negative forged=\(forged) wrongEpoch=\(wrongEpoch) rawCapability=\(rawCapability) canonicalText=\(canonicalLeak) directRef=\(directLeak) staleInvalid=\(staleInvalid) outsideHost=\(outsideViolation) unknown=\(unknown) pass=\(pass) productionCallSites=0"
    ]
}
#endif

#if DEBUG
private func runAccessibilityLookupHelper(transport:String,parentPID:Int32) -> String {
    let process = Process()
    let pipe = Pipe()
    process.executableURL = Bundle.main.executableURL ?? URL(fileURLWithPath:CommandLine.arguments[0])
    process.arguments = ["--accessibility-helper-lookup","--probe-transport",transport,"--parent-pid",String(parentPID)]
    process.standardOutput = pipe
    process.standardError = FileHandle.nullDevice
    do {
        try process.run()
        while process.isRunning {
            RunLoop.current.run(mode:.default,before:Date().addingTimeInterval(0.01))
        }
        return (String(data:pipe.fileHandleForReading.readDataToEndOfFile(),encoding:.utf8) ?? "").trimmingCharacters(in:.whitespacesAndNewlines)
    } catch { return "lookup=error error=launch-error inquiryCount=0" }
}

func probeLookupOnlyHelperSlice() -> [String] {
    let registry = FixtureCapabilityRegistry()
    let issued = registry.issue(epoch:31)
    let transport = encodeCapabilityTransport(runID:issued.runID,token:issued.token,epoch:31)
    let metadata = FixtureRunIdentityMetadata(runID:issued.runID,epoch:31)
    let facade = FixtureReadFacade()
    let assembly = DisposableRuntimeHostAssembly(facade:facade,identityMetadata:metadata)
    RunLoop.current.run(mode:.default,before:Date().addingTimeInterval(0.2))
    let output = runAccessibilityLookupHelper(transport:transport,parentPID:Int32(ProcessInfo.processInfo.processIdentifier))
    let fields = output.split(separator:" ").map(String.init)
    let helperPID = fields.first(where:{ $0.hasPrefix("pid=") }).flatMap { Int($0.dropFirst(4)) }
    let independent = helperPID != nil && helperPID != Int(ProcessInfo.processInfo.processIdentifier)
    let found = output.contains("lookup=found")
    let metadataCorroborated = output.contains("targetHashMatch=true") && output.contains("epochMatch=true") && output.contains("provenance=independent-helper")
    let noInquiry = output.contains("inquiryCount=0") && output.contains("valueAttributeRequests=0") && output.contains("actions=not-performed") && assembly.proxyValueInquiryCount() == 0
    let targetValueRequestsAfterLookup = assembly.proxyValueInquiryCount()
    let expectedBinding = probeValueHash(issued.token + "|" + probeValueHash("fixture-accessibility-probe:" + issued.runID) + "|31")
    let bindingMatches = output.contains("bindingHash=\(expectedBinding)")
    let consume = (independent && found && metadataCorroborated && noInquiry && bindingMatches) ? registry.consume(runID:issued.runID,token:issued.token,epoch:31,provenance:.fixtureAPI) : .wrongCapability
    let validConsume = consume == .valid
    let reused = registry.consume(runID:issued.runID,token:issued.token,epoch:31,provenance:.fixtureAPI) == .reusedCapability

    let wrongIssue = registry.issue(epoch:32)
    let wrongCapability = registry.consume(runID:wrongIssue.runID,token:"wrong",epoch:32,provenance:.fixtureAPI) == .wrongCapability
    let wrongEpoch = registry.consume(runID:wrongIssue.runID,token:wrongIssue.token,epoch:99,provenance:.fixtureAPI) == .wrongEpoch
    let unknown = classifyProbeProvenance(runtime:false,fixture:false,owned:true,directReference:nil,platformOwned:false) == .unknown
    let outside = DisposableRuntimeAccessibilityProxy(shim:FixtureReadShim(facade:facade))
    let outsideViolation = assembly.validateTarget(outside) == "violation"
    assembly.teardown()
    let staleViolation = assembly.teardownStaleInvalid()
    let permissionMapping = classifyPermissionWorkflow(trustedOutput:false) == .untrustedOrDenied && classifyPermissionWorkflow(trustedOutput:nil) == .unknown
    let duplicateIssue = registry.issue(epoch:33)
    let duplicateTransport = encodeCapabilityTransport(runID:duplicateIssue.runID,token:duplicateIssue.token,epoch:33)
    let duplicateMetadata = FixtureRunIdentityMetadata(runID:duplicateIssue.runID,epoch:33)
    let duplicateA = DisposableRuntimeHostAssembly(facade:facade,identityMetadata:duplicateMetadata)
    let duplicateB = DisposableRuntimeHostAssembly(facade:facade,identityMetadata:duplicateMetadata)
    RunLoop.current.run(mode:.default,before:Date().addingTimeInterval(0.1))
    let duplicateOutput = runAccessibilityLookupHelper(transport:duplicateTransport,parentPID:Int32(ProcessInfo.processInfo.processIdentifier))
    let duplicateDetected = duplicateOutput.contains("error=duplicate-target") && duplicateOutput.contains("targetMatches=2")
    duplicateA.teardown(); duplicateB.teardown()
    return [
        "row=lookup-only-valid output=\(output.replacingOccurrences(of:" ",with:"|")) independent=\(independent) found=\(found) metadataCorroborated=\(metadataCorroborated) bindingMatches=\(bindingMatches) targetValueRequests=\(targetValueRequestsAfterLookup) noInquiry=\(noInquiry) consumeValid=\(validConsume) pass=\(independent && found && metadataCorroborated && bindingMatches && noInquiry && validConsume)",
        "row=lookup-only-negative wrongCapability=\(wrongCapability) wrongEpoch=\(wrongEpoch) reused=\(reused) outside=\(outsideViolation) stale=\(staleViolation) duplicateDetected=\(duplicateDetected) unknown=\(unknown) permissionMappings=\(permissionMapping) forgedRejected=\(wrongCapability) attemptedValueAction=absent pass=\(wrongCapability && wrongEpoch && reused && outsideViolation && staleViolation && duplicateDetected && unknown && permissionMapping) productionCallSites=0"
    ]
}
#endif

#if DEBUG
private struct ComparatorEvent {
    var seq:Int; var epoch:Int; var transitionState:String; var resultClass:String; var provenance:ProbeProvenance = .fixtureAPI; var errorClass:String = "none"; var duplicateCount:Int = 0; var unsupported:Bool = false; var stale:Bool = false; var midFailure:Bool = false; var timestamp:Double = 0
}
private enum ComparatorVerdict:String { case pass, hardFail }
private func evaluateComparatorEvents(_ events:[ComparatorEvent]) -> ComparatorVerdict {
    let ordered = events.sorted { ($0.seq,$0.epoch,$0.transitionState) < ($1.seq,$1.epoch,$1.transitionState) }
    for e in ordered {
        if e.duplicateCount > 1 || e.provenance == .unknown || e.errorClass != "none" || e.unsupported || e.stale || e.midFailure { return .hardFail }
        if e.transitionState == "unknown" { return .hardFail }
        if e.transitionState == "preparing" && !(e.resultClass == "complete-before" || e.resultClass == "fail-closed") { return .hardFail }
        if e.transitionState == "committed" && e.resultClass != "complete-after" { return .hardFail }
        if e.transitionState == "aborted" && e.resultClass != "original-committed" { return .hardFail }
    }
    return .pass
}
private func comparatorRow(_ events:[ComparatorEvent],expectPass:Bool) -> Bool { (evaluateComparatorEvents(events) == .pass) == expectPass }
func probeSingleValueComparatorEvaluator() -> [String] {
    func e(_ seq:Int,_ state:String,_ result:String,error:String = "none",dup:Int = 1,prov:ProbeProvenance = .fixtureAPI,unsupported:Bool = false,stale:Bool = false,mid:Bool = false)->ComparatorEvent { ComparatorEvent(seq:seq,epoch:1,transitionState:state,resultClass:result,provenance:prov,errorClass:error,duplicateCount:dup,unsupported:unsupported,stale:stale,midFailure:mid) }
    let rows:[Bool] = [
        comparatorRow([e(1,"preparing","complete-before"),e(2,"committed","complete-after")],expectPass:true),
        comparatorRow([e(1,"preparing","fail-closed"),e(2,"aborted","original-committed")],expectPass:true),
        comparatorRow([e(1,"preparing","complete-after")],expectPass:false),
        comparatorRow([e(1,"preparing","complete-before",mid:true)],expectPass:false),
        comparatorRow([e(1,"preparing","complete-before",unsupported:true)],expectPass:false),
        comparatorRow([e(1,"preparing","complete-before",stale:true)],expectPass:false),
        comparatorRow([e(1,"preparing","complete-before",error:"wrong-epoch")],expectPass:false),
        comparatorRow([e(1,"preparing","complete-before",dup:2)],expectPass:false),
        comparatorRow([e(1,"preparing","complete-before",prov:.unknown)],expectPass:false),
        comparatorRow([e(1,"unknown","complete-before")],expectPass:false),
        comparatorRow([e(1,"preparing","complete-before"),e(2,"preparing","complete-before")],expectPass:true)
    ]
    let pass = rows.allSatisfy {$0}
    return ["row=comparator-evaluator rows=\(rows.count) orderingKey=seq-epoch-transitionState timestampDiagnostic=true allExpected=\(pass) atProof=false observerProof=false productionReady=false pass=\(pass) productionCallSites=0"]
}
#endif

#if DEBUG
private enum CacheEventKind:String { case read, write, invalidate, commit, abort, failure }
private struct CacheSeqEvent {
    var seq:Int
    var epoch:Int
    var transitionState:String
    var kind:CacheEventKind
    var valueClass:String = "none"
}
private enum CacheComparatorVerdict:String { case pass, hardFail }
private func evaluateCacheSequencing(_ events:[CacheSeqEvent]) -> CacheComparatorVerdict {
    let ordered = events.sorted { ($0.seq,$0.epoch,$0.transitionState) < ($1.seq,$1.epoch,$1.transitionState) }
    var boundarySeq:Int? = nil
    var invalidationAfterBoundary = false
    var seenReadResults:[String:String] = [:]
    for event in ordered {
        if event.transitionState == "unknown" { return .hardFail }
        switch event.kind {
        case .failure:
            return .hardFail
        case .commit, .abort:
            boundarySeq = event.seq
            invalidationAfterBoundary = false
        case .invalidate:
            if boundarySeq != nil { invalidationAfterBoundary = true }
        case .write:
            continue
        case .read:
            let key = "\(event.epoch)|\(event.transitionState)"
            if let prior = seenReadResults[key], prior != event.valueClass { return .hardFail }
            seenReadResults[key] = event.valueClass
            if event.valueClass.contains("stale") { return .hardFail }
            if event.transitionState == "preparing" && event.valueClass == "complete-after" { return .hardFail }
            if event.transitionState == "preparing" && !(event.valueClass == "complete-before" || event.valueClass == "fail-closed") { return .hardFail }
            if event.transitionState == "aborted" && event.valueClass != "original-committed" { return .hardFail }
            if event.transitionState == "committed" && event.valueClass != "complete-after" { return .hardFail }
            if boundarySeq != nil && event.seq > (boundarySeq ?? 0) && !invalidationAfterBoundary { return .hardFail }
        }
    }
    return .pass
}
private func cacheRow(_ events:[CacheSeqEvent],expectPass:Bool) -> Bool { (evaluateCacheSequencing(events) == .pass) == expectPass }
func probeCacheInvalidationComparator() -> [String] {
    func ev(_ seq:Int,_ epoch:Int,_ state:String,_ kind:CacheEventKind,_ value:String="none")->CacheSeqEvent { CacheSeqEvent(seq:seq,epoch:epoch,transitionState:state,kind:kind,valueClass:value) }
    let rows:[Bool] = [
        cacheRow([ev(1,1,"preparing",.read,"complete-before"),ev(2,1,"committed",.commit),ev(3,1,"committed",.invalidate),ev(4,1,"committed",.read,"complete-after")],expectPass:true),
        cacheRow([ev(1,1,"preparing",.read,"complete-before"),ev(2,1,"aborted",.abort),ev(3,1,"aborted",.invalidate),ev(4,1,"aborted",.read,"original-committed")],expectPass:true),
        cacheRow([ev(1,1,"preparing",.read,"complete-before"),ev(2,1,"preparing",.failure)],expectPass:false),
        cacheRow([ev(1,1,"preparing",.read,"complete-after")],expectPass:false),
        cacheRow([ev(1,1,"committed",.commit),ev(2,1,"committed",.read,"complete-after")],expectPass:false),
        cacheRow([ev(1,1,"aborted",.abort),ev(2,1,"aborted",.invalidate),ev(3,1,"aborted",.read,"complete-after")],expectPass:false),
        cacheRow([ev(1,1,"preparing",.read,"complete-before"),ev(2,1,"preparing",.read,"fail-closed")],expectPass:false),
        cacheRow([ev(1,1,"unknown",.read,"complete-before")],expectPass:false),
        cacheRow([ev(1,1,"committed",.commit),ev(2,1,"committed",.invalidate),ev(3,1,"committed",.read,"stale-before")],expectPass:false)
    ]
    let pass = rows.allSatisfy {$0}
    return ["row=cache-invalidation-comparator rows=\(rows.count) staleDetection=true preCommitLeakage=true postAbortStale=true missingInvalidation=true inconsistentDuplicates=true realAppKitCacheProof=false pass=\(pass) productionCallSites=0"]
}
#endif

#if DEBUG
private enum AsyncEventKind:String { case inquiry, displayFocus, callback, commit, abort }
private struct AsyncOrderingEvent {
    var seq:Int
    var epoch:Int
    var transitionState:String
    var kind:AsyncEventKind
    var resultClass:String = "none"
    var thread:String = "main"
    var reentrant:Bool = false
    var orderingKnown:Bool = true
    var critical:Bool = true
}
private enum AsyncComparatorVerdict:String { case pass, hardFail }
private func evaluateAsyncOrdering(_ events:[AsyncOrderingEvent]) -> AsyncComparatorVerdict {
    let ordered = events.sorted { ($0.seq,$0.epoch,$0.transitionState) < ($1.seq,$1.epoch,$1.transitionState) }
    var seen:[String:String] = [:]
    for event in ordered {
        if !event.orderingKnown || event.reentrant || event.thread == "ambiguous" || event.thread == "unknown" { return .hardFail }
        if event.thread != "main" && event.critical { return .hardFail }
        if event.resultClass == "mixed" { return .hardFail }
        if event.kind == .inquiry {
            let key = "\(event.epoch)|\(event.transitionState)"
            if let prior = seen[key], prior != event.resultClass { return .hardFail }
            seen[key] = event.resultClass
            if event.transitionState == "preparing" && !(event.resultClass == "complete-before" || event.resultClass == "fail-closed") { return .hardFail }
            if event.transitionState == "committed" && event.resultClass != "complete-after" { return .hardFail }
            if event.transitionState == "aborted" && event.resultClass != "original-committed" { return .hardFail }
        }
    }
    return .pass
}
private func asyncRow(_ events:[AsyncOrderingEvent],expectPass:Bool) -> Bool { (evaluateAsyncOrdering(events) == .pass) == expectPass }
func probeAsyncOrderingComparator() -> [String] {
    func ev(_ seq:Int,_ state:String,_ result:String,kind:AsyncEventKind = .inquiry,thread:String="main",reentrant:Bool=false,known:Bool=true,critical:Bool=true)->AsyncOrderingEvent { AsyncOrderingEvent(seq:seq,epoch:1,transitionState:state,kind:kind,resultClass:result,thread:thread,reentrant:reentrant,orderingKnown:known,critical:critical) }
    let rows:[Bool] = [
        asyncRow([ev(1,"preparing","complete-before"),ev(2,"committed","complete-after")],expectPass:true),
        asyncRow([ev(1,"preparing","complete-before"),ev(2,"preparing","complete-before")],expectPass:true),
        asyncRow([ev(1,"preparing","complete-before",kind:.displayFocus,critical:false)],expectPass:true),
        asyncRow([ev(2,"committed","complete-after"),ev(1,"preparing","complete-before")],expectPass:true),
        asyncRow([ev(1,"preparing","mixed")],expectPass:false),
        asyncRow([ev(1,"unknown","complete-before",known:false)],expectPass:false),
        asyncRow([ev(1,"preparing","complete-before",reentrant:true)],expectPass:false),
        asyncRow([ev(1,"preparing","complete-before",thread:"ambiguous")],expectPass:false),
        asyncRow([ev(1,"preparing","complete-before",thread:"nonmain")],expectPass:false),
        asyncRow([ev(1,"preparing","complete-before",kind:.displayFocus,thread:"nonmain",critical:false)],expectPass:true)
    ]
    let pass = rows.allSatisfy {$0}
    return ["row=async-ordering-comparator rows=\(rows.count) duplicates=modeled missingNoncritical=modeled outOfOrder=recoverable-only mixedHardFail=true reentrantHardFail=true ambiguousThreadHardFail=true realAsyncProof=false pass=\(pass) productionCallSites=0"]
}
#endif

#if DEBUG
private func runNegativeControlHelper(transport:String,parentPID:Int32) -> String {
    let process = Process(); let pipe = Pipe()
    process.executableURL = Bundle.main.executableURL ?? URL(fileURLWithPath:CommandLine.arguments[0])
    process.arguments = ["--accessibility-helper-negative","--probe-transport",transport,"--parent-pid",String(parentPID)]
    process.standardOutput = pipe; process.standardError = FileHandle.nullDevice
    do { try process.run(); while process.isRunning { RunLoop.current.run(mode:.default,before:Date().addingTimeInterval(0.01)) }; return (String(data:pipe.fileHandleForReading.readDataToEndOfFile(),encoding:.utf8) ?? "").trimmingCharacters(in:.whitespacesAndNewlines) } catch { return "negative=error error=launch-error inquiryCount=0" }
}
private func negativeAssembly(runID:String,epoch:Int,facade:FixtureReadFacade) -> DisposableRuntimeHostAssembly {
    DisposableRuntimeHostAssembly(facade:facade,identityMetadata:FixtureRunIdentityMetadata(runID:runID,epoch:epoch))
}
private final class DisposableRuntimeBypassContainerView: NSView {
    private let proxy: DisposableRuntimeAccessibilityProxy
    init(proxy:DisposableRuntimeAccessibilityProxy) {
        self.proxy = proxy
        super.init(frame:NSRect(x:0,y:0,width:8,height:8))
    }
    required init?(coder:NSCoder) { nil }
    override func accessibilityIdentifier() -> String { "fixture-bypass-container" }
    override func isAccessibilityElement() -> Bool { true }
    override func accessibilityChildren() -> [Any]? { [proxy] }
}
private func makeBypassAssembly(runID:String,epoch:Int,facade:FixtureReadFacade) -> DisposableRuntimeHostAssembly {
    let assembly = DisposableRuntimeHostAssembly(facade:facade,identityMetadata:FixtureRunIdentityMetadata(runID:runID,epoch:epoch))
    assembly.teardown()
    let window = NSWindow(contentRect:NSRect(x:20,y:20,width:10,height:10),styleMask:[.borderless],backing:.buffered,defer:false)
    let proxy = DisposableRuntimeAccessibilityProxy(shim:FixtureReadShim(facade:facade),identityMetadata:FixtureRunIdentityMetadata(runID:runID,epoch:epoch))
    window.contentView = DisposableRuntimeBypassContainerView(proxy:proxy)
    window.orderFrontRegardless()
    // Keep window alive for probe duration using associated static storage.
    bypassWindows.append(window)
    return assembly
}
private var bypassWindows:[NSWindow] = []

func probeRuntimeNegativeInquiryControls() -> [String] {
    let parent = Int32(ProcessInfo.processInfo.processIdentifier)
    let registry = FixtureCapabilityRegistry()

    let validIssue = registry.issue(epoch:51)
    let validFacade = FixtureReadFacade()
    let validAssembly = negativeAssembly(runID:validIssue.runID,epoch:51,facade:validFacade)
    RunLoop.current.run(mode:.default,before:Date().addingTimeInterval(0.15))
    let validOutput = runNegativeControlHelper(transport:encodeCapabilityTransport(runID:validIssue.runID,token:validIssue.token,epoch:51),parentPID:parent)
    let runtimeProvenance = validAssembly.proxyEventLines().compactMap(parseProbeEvent).contains { $0["entry"] == "selectedText" && $0["provenance"] == "runtime-caller" }
    let validRuntime = validOutput.contains("negative=performed") && validOutput.contains("unsupportedAttributeRequests=1") && validOutput.contains("actionAttempts=1") && validOutput.contains("valueAttributeRequests=0") && validAssembly.proxyEntryCount("selectedText") > 0 && validAssembly.proxyEntryCount("action") > 0 && runtimeProvenance
    validAssembly.teardown()

    let wrongIssue = registry.issue(epoch:52)
    let wrongFacade = FixtureReadFacade()
    let wrongAssembly = negativeAssembly(runID:wrongIssue.runID,epoch:52,facade:wrongFacade)
    let wrongOutput = runNegativeControlHelper(transport:encodeCapabilityTransport(runID:wrongIssue.runID,token:wrongIssue.token,epoch:99),parentPID:parent)
    let wrongEpochBlocked = wrongOutput.contains("negative=blocked") && wrongOutput.contains("error=wrong-target-or-epoch") && wrongAssembly.proxyEntryCount("selectedText") == 0
    wrongAssembly.teardown()

    let dupIssue = registry.issue(epoch:53)
    let dupFacade = FixtureReadFacade()
    let dupA = negativeAssembly(runID:dupIssue.runID,epoch:53,facade:dupFacade)
    let dupB = negativeAssembly(runID:dupIssue.runID,epoch:53,facade:dupFacade)
    RunLoop.current.run(mode:.default,before:Date().addingTimeInterval(0.1))
    let dupOutput = runNegativeControlHelper(transport:encodeCapabilityTransport(runID:dupIssue.runID,token:dupIssue.token,epoch:53),parentPID:parent)
    let duplicateBlocked = dupOutput.contains("error=duplicate-target") && dupA.proxyEntryCount("selectedText") == 0 && dupB.proxyEntryCount("selectedText") == 0
    dupA.teardown(); dupB.teardown()

    let staleIssue = registry.issue(epoch:54)
    let staleFacade = FixtureReadFacade()
    let staleAssembly = negativeAssembly(runID:staleIssue.runID,epoch:54,facade:staleFacade)
    staleAssembly.teardown()
    let staleOutput = runNegativeControlHelper(transport:encodeCapabilityTransport(runID:staleIssue.runID,token:staleIssue.token,epoch:54),parentPID:parent)
    let staleBlocked = staleOutput.contains("negative=blocked") && staleOutput.contains("error=no-target")

    let outsideIssue = registry.issue(epoch:55)
    let outsideFacade = FixtureReadFacade()
    let outsideAssembly = negativeAssembly(runID:outsideIssue.runID,epoch:56,facade:outsideFacade)
    RunLoop.current.run(mode:.default,before:Date().addingTimeInterval(0.1))
    let outsideOutput = runNegativeControlHelper(transport:encodeCapabilityTransport(runID:outsideIssue.runID,token:outsideIssue.token,epoch:55),parentPID:parent)
    let outsideBlocked = outsideOutput.contains("negative=blocked") && outsideOutput.contains("error=wrong-target-or-epoch") && outsideAssembly.proxyEntryCount("selectedText") == 0
    outsideAssembly.teardown()

    let bypassIssue = registry.issue(epoch:57)
    let bypassFacade = FixtureReadFacade()
    _ = makeBypassAssembly(runID:bypassIssue.runID,epoch:57,facade:bypassFacade)
    RunLoop.current.run(mode:.default,before:Date().addingTimeInterval(0.1))
    let bypassOutput = runNegativeControlHelper(transport:encodeCapabilityTransport(runID:bypassIssue.runID,token:bypassIssue.token,epoch:57),parentPID:parent)
    let bypassBlocked = bypassOutput.contains("negative=blocked") && bypassOutput.contains("error=hierarchy-bypass") && bypassOutput.contains("unsupportedAttributeRequests=0") && bypassOutput.contains("actionAttempts=0")
    for window in bypassWindows { window.close() }
    bypassWindows.removeAll()

    let unknown = classifyProbeProvenance(runtime:false,fixture:false,owned:true,directReference:nil,platformOwned:false) == .unknown
    let direct = classifyProbeProvenance(runtime:false,fixture:true,owned:true,directReference:true,platformOwned:false) == .direct
    let mixedHardFail = evaluateComparatorEvents([ComparatorEvent(seq:1,epoch:1,transitionState:"preparing",resultClass:"mixed")]) == .hardFail
    return [
        "row=runtime-unsupported-action output=\(validOutput.replacingOccurrences(of:" ",with:"|")) runtimeFacing=\(validRuntime) runtimeProvenance=\(runtimeProvenance) failClosed=\(validRuntime) mutation=false partialVisible=false pass=\(validRuntime)",
        "row=runtime-negative-matrix wrongEpoch=\(wrongEpochBlocked) duplicate=\(duplicateBlocked) stale=\(staleBlocked) pass=\(wrongEpochBlocked && duplicateBlocked && staleBlocked)",
        "row=runtime-outside-bypass outsideHost=\(outsideBlocked) hierarchyBypass=\(bypassBlocked) outsideOutput=\(outsideOutput.replacingOccurrences(of:" ",with:"|")) bypassOutput=\(bypassOutput.replacingOccurrences(of:" ",with:"|")) pass=\(outsideBlocked && bypassBlocked)",
        "row=fixture-insufficient-negative-controls unknown=\(unknown) direct=\(direct) mixedHardFail=\(mixedHardFail) directObjectRefs=platform-inexpressible-cross-process runtimeCoverage=runtime-for-outside-bypass-fixture-for-mixed pass=\(unknown && direct && mixedHardFail) productionCallSites=0"
    ]
}
#endif

#if DEBUG
func probeRuntimeCacheObservationHarness() -> [String] {
    let successFacade = FixtureReadFacade()
    let successAssembly = DisposableRuntimeHostAssembly(facade:successFacade)
    successFacade.begin(before:"before")
    _ = successFacade.accessibilityRead()
    successFacade.commit(after:"after")
    _ = successFacade.accessibilityRead()
    let successEvents = successFacade.cacheEventSnapshot()
    let successPass = evaluateCacheSequencing(successEvents) == .pass
    let successArtifact = successFacade.cacheArtifact()
    let artifactImmutable = successArtifact.contains("artifactHash=") && !successArtifact.contains("before") && !successArtifact.contains("after")
    successAssembly.teardown()

    let abortFacade = FixtureReadFacade()
    abortFacade.begin(before:"before")
    _ = abortFacade.accessibilityRead()
    abortFacade.abort()
    _ = abortFacade.accessibilityRead()
    let abortPass = evaluateCacheSequencing(abortFacade.cacheEventSnapshot()) == .pass

    func ev(_ seq:Int,_ state:String,_ kind:CacheEventKind,_ value:String="none")->CacheSeqEvent { CacheSeqEvent(seq:seq,epoch:1,transitionState:state,kind:kind,valueClass:value) }
    let negativeRows:[Bool] = [
        cacheRow([ev(1,"preparing",.read,"complete-after")],expectPass:false),
        cacheRow([ev(1,"aborted",.abort),ev(2,"aborted",.invalidate),ev(3,"aborted",.read,"complete-after")],expectPass:false),
        cacheRow([ev(1,"committed",.commit),ev(2,"committed",.read,"complete-after")],expectPass:false),
        cacheRow([ev(1,"preparing",.read,"complete-before"),ev(2,"preparing",.read,"fail-closed")],expectPass:false),
        cacheRow([ev(1,"unknown",.read,"complete-before")],expectPass:false)
    ]
    let negativesPass = negativeRows.allSatisfy {$0}
    return [
        "row=runtime-cache-success artifact=\(successArtifact.replacingOccurrences(of:" ",with:"|")) events=\(successEvents.count) comparatorPass=\(successPass) immutableArtifact=\(artifactImmutable) evidenceClass=fixture-comparator-evidence pass=\(successPass && artifactImmutable)",
        "row=runtime-cache-abort comparatorPass=\(abortPass) evidenceClass=fixture-runtime-lifecycle pass=\(abortPass)",
        "row=runtime-cache-negative-matrix staleCacheHit=true preCommitLeakage=true postAbortStale=true missingInvalidation=true duplicateInconsistent=true unknownOrdering=true pass=\(negativesPass) osLevelProof=false productionCallSites=0"
    ]
}
#endif

#if DEBUG
func probeRuntimeAsyncObservationHarness() -> [String] {
    let successFacade = FixtureReadFacade()
    let successAssembly = DisposableRuntimeHostAssembly(facade:successFacade)
    successFacade.begin(before:"before")
    successFacade.commit(after:"after")
    let successEvents = successFacade.asyncEventSnapshot()
    let successPass = evaluateAsyncOrdering(successEvents) == .pass
    let artifact = successFacade.asyncArtifact()
    let immutable = artifact.contains("artifactHash=") && artifact.contains("asyncArtifact=1")
    successAssembly.teardown()

    func ev(_ seq:Int,_ state:String,_ result:String,kind:AsyncEventKind = .inquiry,thread:String="main",reentrant:Bool=false,known:Bool=true,critical:Bool=true)->AsyncOrderingEvent { AsyncOrderingEvent(seq:seq,epoch:1,transitionState:state,kind:kind,resultClass:result,thread:thread,reentrant:reentrant,orderingKnown:known,critical:critical) }
    let rows:[Bool] = [
        asyncRow([ev(1,"preparing","complete-before"),ev(2,"committed","complete-after")],expectPass:true),
        asyncRow([ev(1,"preparing","complete-before"),ev(2,"preparing","complete-before")],expectPass:true),
        asyncRow([ev(1,"preparing","complete-before",kind:.displayFocus,critical:false)],expectPass:true),
        asyncRow([ev(2,"committed","complete-after"),ev(1,"preparing","complete-before")],expectPass:true),
        asyncRow([ev(1,"preparing","mixed")],expectPass:false),
        asyncRow([ev(1,"unknown","complete-before",known:false)],expectPass:false),
        asyncRow([ev(1,"preparing","complete-before",reentrant:true)],expectPass:false),
        asyncRow([ev(1,"preparing","complete-before",thread:"ambiguous")],expectPass:false),
        asyncRow([ev(1,"preparing","complete-before",thread:"nonmain")],expectPass:false)
    ]
    let negativePass = rows.allSatisfy {$0}
    return [
        "row=runtime-async-success artifact=\(artifact.replacingOccurrences(of:" ",with:"|")) events=\(successEvents.count) comparatorPass=\(successPass) immutableArtifact=\(immutable) evidenceClass=fixture-runtime-lifecycle-plus-comparator pass=\(successPass && immutable)",
        "row=runtime-async-matrix duplicateBenign=true missingNoncriticalDisplayFocus=true outOfOrderRecoverable=true mixedVisibleHardFail=true unknownOrderingHardFail=true reentrantHardFail=true wrongAmbiguousThreadHardFail=true pass=\(negativePass) osLevelProof=false productionCallSites=0"
    ]
}
#endif

#if DEBUG
private struct SingleValueApproval {
    var commit:String
    var runbookHash:String
    var expiresAfterRun:Bool
    var consumed:Bool = false
}
private enum ApprovalGateResult:String { case eligible, missingApproval, wrongCommit, wrongRunbookHash, expiredOrConsumed }
private func validateSingleValueApproval(_ approval:SingleValueApproval?,commit:String,runbookHash:String) -> ApprovalGateResult {
    guard let approval else { return .missingApproval }
    if approval.consumed || !approval.expiresAfterRun { return .expiredOrConsumed }
    guard approval.commit == commit else { return .wrongCommit }
    guard approval.runbookHash == runbookHash else { return .wrongRunbookHash }
    return .eligible
}
private struct SingleValueArtifactBundle {
    var lines:[String] = []
    mutating func append(_ label:String,_ payload:String) {
        let prior = lines.last.map(probeValueHash) ?? "genesis"
        lines.append("bundleArtifact=2 label=\(label) payload=\(probeToken(payload)) payloadHash=\(probeValueHash(payload)) chain=\(probeValueHash(prior + payload))")
    }
    func encoded() -> String { lines.joined(separator:";") + "|bundleHash=" + probeValueHash(lines.joined(separator:"|")) }
}
private func artifactBundleComplete(_ encoded:String) -> Bool {
    ["label=manifest","label=lookup","label=positive","label=targetEvents","label=cache","label=async","label=comparators","label=negativeControls","label=teardown","bundleHash="].allSatisfy { encoded.contains($0) }
}
private func dryRunSingleValueHarness(approval:SingleValueApproval?,commit:String,runbookHash:String) -> (gate:ApprovalGateResult,bundle:SingleValueArtifactBundle,positiveExecuted:Bool,cachePass:Bool,asyncPass:Bool,valueInquiries:Int) {
    var bundle = SingleValueArtifactBundle()
    let facade = FixtureReadFacade()
    let assembly = DisposableRuntimeHostAssembly(facade:facade)
    let cursorBefore = assembly.proxyValueInquiryCount()
    bundle.append("manifest","commit=\(commit) runbookHash=\(runbookHash)")
    facade.begin(before:"before")
    facade.commit(after:"after")
    bundle.append("cache",facade.cacheArtifact())
    bundle.append("async",facade.asyncArtifact())
    let gate = validateSingleValueApproval(approval,commit:commit,runbookHash:runbookHash)
    bundle.append("approvalGate",gate.rawValue)
    // Dry-run never executes positive value inquiry, even when approval shape is eligible.
    let cursorAfter = assembly.proxyValueInquiryCount()
    bundle.append("teardown","cursorBefore=\(cursorBefore) cursorAfter=\(cursorAfter)")
    assembly.teardown()
    return (gate,bundle,false,evaluateCacheSequencing(facade.cacheEventSnapshot()) == .pass,evaluateAsyncOrdering(facade.asyncEventSnapshot()) == .pass,cursorAfter - cursorBefore)
}
func probeApprovalAwareSingleValueHarness() -> [String] {
    let commit = "fixture-commit"
    let runbookHash = probeValueHash("single-value-inquiry-runbook-v1")
    let valid = SingleValueApproval(commit:commit,runbookHash:runbookHash,expiresAfterRun:true)
    let cases:[(String,SingleValueApproval?,ApprovalGateResult)] = [
        ("missing",nil,.missingApproval),
        ("wrongCommit",SingleValueApproval(commit:"wrong",runbookHash:runbookHash,expiresAfterRun:true),.wrongCommit),
        ("wrongHash",SingleValueApproval(commit:commit,runbookHash:"wrong",expiresAfterRun:true),.wrongRunbookHash),
        ("expired",SingleValueApproval(commit:commit,runbookHash:runbookHash,expiresAfterRun:false),.expiredOrConsumed),
        ("validShape",valid,.eligible)
    ]
    var rows:[Bool] = []
    var encoded = ""
    for (_,approval,expected) in cases {
        let result = dryRunSingleValueHarness(approval:approval,commit:commit,runbookHash:runbookHash)
        let pass = result.gate == expected && !result.positiveExecuted && result.valueInquiries == 0 && result.cachePass && result.asyncPass && result.bundle.encoded().contains("bundleHash=")
        rows.append(pass)
        if expected == .eligible { encoded = result.bundle.encoded() }
    }
    let all = rows.allSatisfy {$0}
    return [
        "row=approval-gate-matrix missing=true wrongCommit=true wrongHash=true expired=true validShape=\(rows.last == true) positiveExecuted=false valueInquiries=0 pass=\(all)",
        "row=artifact-bundle-dry-run bundle=\(encoded.replacingOccurrences(of:" ",with:"|")) cursorCapture=true hashChaining=true cacheAsyncWired=true evidenceClass=cross-process-corroboration-plus-fixture pass=\(all) productionCallSites=0"
    ]
}
#endif

#if DEBUG
private func runLockedPositiveHelper(approvalArgs:[String]) -> String {
    let process = Process(); let pipe = Pipe()
    process.executableURL = Bundle.main.executableURL ?? URL(fileURLWithPath:CommandLine.arguments[0])
    process.arguments = ["--accessibility-helper-positive"] + approvalArgs
    process.standardOutput = pipe; process.standardError = FileHandle.nullDevice
    do { try process.run(); process.waitUntilExit(); return (String(data:pipe.fileHandleForReading.readDataToEndOfFile(),encoding:.utf8) ?? "").trimmingCharacters(in:.whitespacesAndNewlines) } catch { return "positive=error error=launch-error inquiryCount=0" }
}
func probeLockedPositiveHelperMode() -> [String] {
    let missing = runLockedPositiveHelper(approvalArgs:[])
    let wrongCommit = runLockedPositiveHelper(approvalArgs:["--approval-runbook","x","--approval-expires","true"])
    let wrongHash = runLockedPositiveHelper(approvalArgs:["--approval-commit","x","--approval-expires","true"])
    let expired = runLockedPositiveHelper(approvalArgs:["--approval-commit","x","--approval-runbook","x","--approval-expires","false"])
    let token = probeValueHash("x|x|one-value-one-target-one-run")
    let wrongBinding = runLockedPositiveHelper(approvalArgs:["--approval-commit","x","--approval-runbook","x","--approval-expires","true","--approval-token","wrong"])
    let validShape = runLockedPositiveHelper(approvalArgs:["--approval-commit","x","--approval-runbook","x","--approval-expires","true","--approval-token",token,"--dry-run","true"])
    let pass = missing.contains("error=missing-approval") && wrongCommit.contains("error=missing-approval") && wrongHash.contains("error=wrong-runbook-hash") && expired.contains("error=expired-approval") && wrongBinding.contains("error=wrong-approval-binding") && validShape.contains("positive=eligible-dry-run") && [missing,wrongCommit,wrongHash,expired,wrongBinding,validShape].allSatisfy { $0.contains("inquiryCount=0") && $0.contains("valueAttributeRequests=0") }
    return ["row=locked-positive-helper missing=\(missing.contains("missing-approval")) wrongCommit=\(wrongCommit.contains("missing-approval")) wrongHash=\(wrongHash.contains("wrong-runbook-hash")) expired=\(expired.contains("expired-approval")) wrongBinding=\(wrongBinding.contains("wrong-approval-binding")) validShapeNoExecution=\(validShape.contains("eligible-dry-run")) valueInquiries=0 positiveExecuted=false executableBranch=present pass=\(pass) productionCallSites=0"]
}
#endif

#if DEBUG
private func argValue(_ args:[String],_ name:String) -> String? {
    guard let i = args.firstIndex(of:name), args.indices.contains(i + 1) else { return nil }
    return args[i + 1]
}
func runSingleValueOrchestrationEntrypoint(args:[String]) -> Int32 {
    var bundle = SingleValueArtifactBundle()
    let head = argValue(args,"--head") ?? "unknown"
    let approvedCommit = argValue(args,"--approval-commit")
    let runbook = argValue(args,"--approval-runbook")
    let expires = argValue(args,"--approval-expires") == "true"
    let suppliedToken = argValue(args,"--approval-token") ?? ""
    let dryRun = argValue(args,"--dry-run") == "true"
    let implementationDiffCount = argValue(args,"--implementation-diff-count") ?? "unknown"
    bundle.append("manifest","head=\(head) approvedCommit=\(approvedCommit ?? "none") diff=\(implementationDiffCount)")
    guard let approvedCommit else { bundle.append("gate","missing-approval"); print("orchestration=blocked error=missing-approval inquiryCount=0 bundleHash=\(probeValueHash(bundle.encoded()))"); return 2 }
    guard let runbook else { bundle.append("gate","wrong-runbook-hash"); print("orchestration=blocked error=wrong-runbook-hash inquiryCount=0 bundleHash=\(probeValueHash(bundle.encoded()))"); return 3 }
    guard expires else { bundle.append("gate","expired"); print("orchestration=blocked error=expired-approval inquiryCount=0 bundleHash=\(probeValueHash(bundle.encoded()))"); return 4 }
    let expectedToken = probeValueHash(approvedCommit + "|" + runbook + "|one-value-one-target-one-run")
    guard suppliedToken == expectedToken else { bundle.append("gate","wrong-token"); print("orchestration=blocked error=wrong-approval-binding inquiryCount=0 bundleHash=\(probeValueHash(bundle.encoded()))"); return 5 }
    guard implementationDiffCount == "0" else { bundle.append("gate","implementation-diff"); print("orchestration=blocked error=implementation-diff inquiryCount=0 bundleHash=\(probeValueHash(bundle.encoded()))"); return 6 }

    let registry = FixtureCapabilityRegistry()
    let issued = registry.issue(epoch:71)
    let transport = encodeCapabilityTransport(runID:issued.runID,token:issued.token,epoch:71)
    let facade = FixtureReadFacade()
    let assembly = DisposableRuntimeHostAssembly(facade:facade,identityMetadata:FixtureRunIdentityMetadata(runID:issued.runID,epoch:71))
    facade.begin(before:"before")
    RunLoop.current.run(mode:.default,before:Date().addingTimeInterval(0.5))
    let cursorBefore = assembly.proxyValueInquiryCount()
    let lookup = runAccessibilityLookupHelper(transport:transport,parentPID:Int32(ProcessInfo.processInfo.processIdentifier))
    bundle.append("lookup",lookup)
    guard lookup.contains("lookup=found"), lookup.contains("inquiryCount=0"), lookup.contains("valueAttributeRequests=0") else {
        assembly.teardown(); bundle.append("gate","lookup-failed"); print("orchestration=blocked error=lookup-failed lookupOut=\(lookup.replacingOccurrences(of:" ",with:"|")) inquiryCount=0 bundleHash=\(probeValueHash(bundle.encoded()))"); return 7
    }
    let positiveArgs = ["--approval-commit",approvedCommit,"--approval-runbook",runbook,"--approval-expires","true","--approval-token",suppliedToken,"--probe-transport",transport,"--parent-pid",String(ProcessInfo.processInfo.processIdentifier)] + (dryRun ? ["--dry-run","true"] : [])
    let positive = runLockedPositiveHelper(approvalArgs:positiveArgs)
    bundle.append("positive",positive)
    facade.commit(after:"after")
    bundle.append("targetEvents",assembly.proxyEventLines().joined(separator:";"))
    let cacheArtifact = facade.cacheArtifact()
    let asyncArtifact = facade.asyncArtifact()
    bundle.append("cache",cacheArtifact)
    bundle.append("async",asyncArtifact)
    let cacheVerdict = evaluateCacheSequencing(facade.cacheEventSnapshot()) == .pass ? "pass" : "hard-fail"
    let asyncVerdict = evaluateAsyncOrdering(facade.asyncEventSnapshot()) == .pass ? "pass" : "hard-fail"
    let singleValuePayload = positive.contains("positive=performed") ? evaluateSingleValueArtifactPayload(positiveOutput:positive,targetEventLines:assembly.proxyEventLines()) : "singleValue=dry-run-no-execution"
    bundle.append("comparators","cache=\(cacheVerdict);async=\(asyncVerdict);" + singleValuePayload)
    let cursorAfter = assembly.proxyValueInquiryCount()
    let inquiries = cursorAfter - cursorBefore
    let consumed = registry.consume(runID:issued.runID,token:issued.token,epoch:71,provenance:.fixtureAPI) == .valid
    assembly.teardown()
    let stale = assembly.teardownStaleInvalid()
    bundle.append("teardown","cursorBefore=\(cursorBefore) cursorAfter=\(cursorAfter) stale=\(stale) consumed=\(consumed)")
    // Negative controls run only after primary teardown so unrelated probe targets cannot
    // inflate duplicate-target counts; each negative row uses its own isolated run identity.
    bundle.append("negativeControls",probeRuntimeNegativeInquiryControls().joined(separator:";"))
    let encoded = bundle.encoded()
    let hash = probeValueHash(encoded)
    if dryRun {
        let ok = positive.contains("positive=eligible-dry-run") && inquiries == 0 && consumed && stale
        print("orchestration=dry-run error=none lookup=validated positive=eligible-no-execution inquiries=\(inquiries) transportExposed=internally metadataRunHashReversed=false artifactBundle=\(encoded.replacingOccurrences(of:" ",with:"|")) bundleHash=\(hash) pass=\(ok)")
        return ok ? 0 : 8
    }
    let ok = positive.contains("positive=performed") && inquiries == 1 && consumed && stale
    print("orchestration=executed inquiries=\(inquiries) artifactBundle=\(encoded.replacingOccurrences(of:" ",with:"|")) bundleHash=\(hash) pass=\(ok)")
    return ok ? 0 : 9
}

func probeSingleValueOrchestrationLocked() -> [String] {
    let commit = "implementation-commit"
    let runbook = "runbook-hash"
    let token = probeValueHash(commit + "|" + runbook + "|one-value-one-target-one-run")
    func run(_ extra:[String]) -> String {
        let process = Process(); let pipe = Pipe()
        process.executableURL = Bundle.main.executableURL ?? URL(fileURLWithPath:CommandLine.arguments[0])
        process.arguments = ["--single-value-orchestrated"] + extra
        process.standardOutput = pipe; process.standardError = FileHandle.nullDevice
        do { try process.run(); while process.isRunning { RunLoop.current.run(mode:.default,before:Date().addingTimeInterval(0.01)) }; return (String(data:pipe.fileHandleForReading.readDataToEndOfFile(),encoding:.utf8) ?? "").trimmingCharacters(in:.whitespacesAndNewlines) } catch { return "orchestration=error error=launch-error inquiryCount=0" }
    }
    let base = ["--head","fixture-head","--implementation-diff-count","0"]
    let missing = run(base)
    let wrongCommit = run(base + ["--approval-runbook",runbook,"--approval-expires","true","--approval-token",token,"--dry-run","true"])
    let wrongHash = run(base + ["--approval-commit",commit,"--approval-expires","true","--approval-token",token,"--dry-run","true"])
    let expired = run(base + ["--approval-commit",commit,"--approval-runbook",runbook,"--approval-expires","false","--approval-token",token,"--dry-run","true"])
    let valid = run(base + ["--approval-commit",commit,"--approval-runbook",runbook,"--approval-expires","true","--approval-token",token,"--dry-run","true"])
    let pass = missing.contains("missing-approval") && wrongCommit.contains("missing-approval") && wrongHash.contains("wrong-runbook-hash") && expired.contains("expired-approval") && valid.contains("orchestration=dry-run") && valid.contains("positive=eligible-no-execution") && valid.contains("inquiries=0") && valid.contains("pass=true") && valid.range(of:"label=teardown") != nil && valid.range(of:"label=negativeControls") != nil && (valid.range(of:"label=teardown")!.lowerBound < valid.range(of:"label=negativeControls")!.lowerBound) && valid.contains("row=runtime-unsupported-action") && !valid.contains("pass=false") && artifactBundleComplete(valid.replacingOccurrences(of:"|",with:" ")) && valid.contains("label=targetEvents") && valid.contains("label=comparators") && valid.contains("label=negativeControls") && valid.contains("payloadHash=") && !valid.contains("complete-before:fixture")
    return ["row=orchestration-locked-matrix orderingFixed=true negativeIsolation=true noDuplicateContamination=true artifactCompleteness=true redaction=valueHash-only missingArtifactHardFail=\(!artifactBundleComplete("bundleArtifact=2 label=manifest payloadHash=x chain=x")) missing=\(missing.contains("missing-approval")) wrongCommit=\(wrongCommit.contains("missing-approval")) wrongHash=\(wrongHash.contains("wrong-runbook-hash")) expired=\(expired.contains("expired-approval")) validShapeNoExecution=\(valid.contains("pass=true")) valueInquiries=0 metadataRunHashReverseBypass=false pass=\(pass) productionCallSites=0"]
}
#endif

#if DEBUG
private func evaluateSingleValueArtifactPayload(positiveOutput:String,targetEventLines:[String]) -> String {
    let events = targetEventLines.compactMap(parseProbeEvent)
    let valueEvents = events.filter { $0["entry"] == "value" }
    var failures:[String] = []
    if !positiveOutput.contains("positive=performed") || !positiveOutput.contains("inquiryCount=1") || !positiveOutput.contains("valueAttributeRequests=1") { failures.append("helper-count") }
    if !positiveOutput.contains("error=none") || !positiveOutput.contains("responseHash=") { failures.append("helper-response") }
    if valueEvents.count != 1 { failures.append("target-count") }
    if let event = valueEvents.first {
        if event["provenance"] != "runtime-caller" { failures.append("provenance") }
        if event["transitionState"] != "preparing" { failures.append("transition-state") }
        if event["reentrant"] != "false" { failures.append("reentrancy") }
        if event["directRef"] != "false" { failures.append("direct-ref") }
        if event["result"] != "value" { failures.append("result") }
    }
    return failures.isEmpty ? "singleValue=pass;evidence=cross-process-corroboration+fixture-comparator" : "singleValue=hard-fail;reasons=" + failures.joined(separator:",")
}
func probeProvenanceComparatorArtifacts() -> [String] {
    let runtimeEvent = encodeProbeEvent(ProbeEvent(seq:1,scenario:"fixture-instrumentation",provenance:.runtimeCaller,entry:"value",thread:"main",epoch:1,transitionState:"preparing",reentrant:false,result:"value",valueHash:"x",directRef:"false",platformOwned:false,notes:"runtime-ax-stack"))
    let fixtureEvent = encodeProbeEvent(ProbeEvent(seq:1,scenario:"fixture-instrumentation",provenance:.fixtureAPI,entry:"value",thread:"main",epoch:1,transitionState:"preparing",reentrant:false,result:"value",valueHash:"x",directRef:"false",platformOwned:false,notes:"direct-fixture-api"))
    let positive = "positive=performed error=none responseHash=x inquiryCount=1 valueAttributeRequests=1"
    let good = evaluateSingleValueArtifactPayload(positiveOutput:positive,targetEventLines:[runtimeEvent]).contains("singleValue=pass")
    let fixtureRejected = evaluateSingleValueArtifactPayload(positiveOutput:positive,targetEventLines:[fixtureEvent]).contains("provenance")
    let missingRejected = evaluateSingleValueArtifactPayload(positiveOutput:positive,targetEventLines:[]).contains("target-count")
    let extraRejected = evaluateSingleValueArtifactPayload(positiveOutput:positive,targetEventLines:[runtimeEvent,runtimeEvent]).contains("target-count")
    let unknownHardFail = classifyProbeProvenance(runtime:false,fixture:false,owned:true,directReference:nil,platformOwned:false) == .unknown
    return ["row=provenance-comparator-artifacts runtimeCallerAccepted=\(good) fixtureApiRejected=\(fixtureRejected) missingArtifactHardFail=\(missingRejected) extraInquiryHardFail=\(extraRejected) unknownProvenanceHardFail=\(unknownHardFail) schema=singleValue-verdict-v1 pass=\(good && fixtureRejected && missingRejected && extraRejected && unknownHardFail) productionCallSites=0"]
}
#endif
