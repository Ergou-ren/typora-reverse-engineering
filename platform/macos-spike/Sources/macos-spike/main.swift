import AppKit
import Carbon

func helperValueHash(_ value: String) -> String {
    var hash: UInt64 = 14695981039346656037
    for byte in value.utf8 {
        hash ^= UInt64(byte)
        hash &*= 1099511628211
    }
    return String(hash,radix:16)
}

var axAttributeRequests: [String:Int] = [:]

func noteAXAttributeRequest(_ attribute: String) {
    axAttributeRequests[attribute,default:0] += 1
}

func axChildren(of element: AXUIElement) -> [AXUIElement] {
    noteAXAttributeRequest(kAXChildrenAttribute)
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, kAXChildrenAttribute as CFString, &value) == .success else { return [] }
    return value as? [AXUIElement] ?? []
}

func axString(_ element: AXUIElement, _ attribute: String) -> String? {
    noteAXAttributeRequest(attribute)
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success else { return nil }
    return value as? String
}

func collectAccessibilityIdentifiers(_ element: AXUIElement, depth: Int = 0) -> [String] {
    if depth > 8 { return [] }
    var matches: [String] = []
    if let identifier = axString(element,kAXIdentifierAttribute), identifier.hasPrefix("probe=fixture-accessibility-probe") {
        matches.append(identifier)
    }
    for child in axChildren(of:element) {
        matches.append(contentsOf:collectAccessibilityIdentifiers(child,depth:depth + 1))
    }
    return matches
}

func axElementParent(_ element: AXUIElement) -> AXUIElement? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element,kAXParentAttribute as CFString,&value) == .success else { return nil }
    return value == nil ? nil : (value as! AXUIElement)
}

func collectProbeElements(_ element: AXUIElement, depth: Int = 0, insideRuntimeHost: Bool = false, branchIdentifiers: [String] = []) -> [(AXUIElement,String,Bool)] {
    if depth > 8 { return [] }
    let identifier = axString(element,kAXIdentifierAttribute)
    if let identifier, branchIdentifiers.contains(identifier) { return [] }
    let branch = branchIdentifiers + (identifier.map { [$0] } ?? [])
    let nowInsideHost = insideRuntimeHost || identifier == "fixture-runtime-host"
    var matches: [(AXUIElement,String,Bool)] = []
    if let identifier, identifier.hasPrefix("probe=fixture-accessibility-probe") {
        matches.append((element,identifier,nowInsideHost))
    }
    for child in axChildren(of:element) {
        matches.append(contentsOf:collectProbeElements(child,depth:depth + 1,insideRuntimeHost:nowInsideHost,branchIdentifiers:branch))
    }
    return matches
}

func uniqueProbeElements(_ matches:[(AXUIElement,String,Bool)]) -> [(AXUIElement,String,Bool)] {
    var unique:[(AXUIElement,String,Bool)] = []
    for match in matches where !unique.contains(where:{ CFEqual($0.0,match.0) }) { unique.append(match) }
    return unique
}


func runPositiveHelperLocked() -> Int32 {
    func arg(_ name:String) -> String? {
        guard let i = CommandLine.arguments.firstIndex(of:name), CommandLine.arguments.indices.contains(i + 1) else { return nil }
        return CommandLine.arguments[i + 1]
    }
    guard let approvalCommit = arg("--approval-commit") else { print("positive=blocked error=missing-approval inquiryCount=0 valueAttributeRequests=0"); return 2 }
    guard let approvalRunbook = arg("--approval-runbook") else { print("positive=blocked error=wrong-runbook-hash inquiryCount=0 valueAttributeRequests=0"); return 3 }
    guard arg("--approval-expires") == "true" else { print("positive=blocked error=expired-approval inquiryCount=0 valueAttributeRequests=0"); return 4 }
    guard let suppliedToken = arg("--approval-token") else { print("positive=blocked error=missing-approval inquiryCount=0 valueAttributeRequests=0"); return 2 }
    let expectedToken = helperValueHash(approvalCommit + "|" + approvalRunbook + "|one-value-one-target-one-run")
    guard suppliedToken == expectedToken else { print("positive=blocked error=wrong-approval-binding inquiryCount=0 valueAttributeRequests=0"); return 6 }
    if arg("--dry-run") == "true" {
        print("positive=eligible-dry-run error=none inquiryCount=0 valueAttributeRequests=0 approvalBinding=valid")
        return 0
    }
    guard let transport = arg("--probe-transport"), let pidText = arg("--parent-pid"), let parentPID = Int32(pidText) else {
        print("positive=blocked error=missing-runtime-binding inquiryCount=0 valueAttributeRequests=0")
        return 7
    }
    let parts = transport.split(separator:":",omittingEmptySubsequences:false).map(String.init)
    guard parts.count == 3, let epoch = Int(parts[2]), AXIsProcessTrusted() else {
        print("positive=blocked error=invalid-runtime-binding inquiryCount=0 valueAttributeRequests=0")
        return 7
    }
    let expectedHash = helperValueHash("fixture-accessibility-probe:" + parts[0])
    let expected = "probe=fixture-accessibility-probe|runHash=\(expectedHash)|epoch=\(epoch)"
    let matches = uniqueProbeElements(collectProbeElements(AXUIElementCreateApplication(pid_t(parentPID))))
    let exact = matches.filter { $0.1 == expected }
    guard matches.count <= 1, let target = exact.first, target.2 else {
        print("positive=blocked error=target-validation-failed inquiryCount=0 valueAttributeRequests=0")
        return 8
    }
    var value: CFTypeRef?
    let error = AXUIElementCopyAttributeValue(target.0,kAXValueAttribute as CFString,&value)
    let response = value as? String
    print("positive=performed error=\(error == .success ? "none" : "ax-error") responseHash=\(helperValueHash(response ?? "nil")) inquiryCount=1 valueAttributeRequests=1 evidence=cross-process-corroboration")
    return error == .success ? 0 : 9
}

func runNegativeControlHelper() -> Int32 {
    guard let transportIndex = CommandLine.arguments.firstIndex(of:"--probe-transport"), CommandLine.arguments.indices.contains(transportIndex + 1),
          let pidIndex = CommandLine.arguments.firstIndex(of:"--parent-pid"), CommandLine.arguments.indices.contains(pidIndex + 1),
          let parentPID = Int32(CommandLine.arguments[pidIndex + 1]) else {
        print("negative=error error=missing-arguments inquiryCount=0")
        return 2
    }
    let parts = CommandLine.arguments[transportIndex + 1].split(separator:":",omittingEmptySubsequences:false).map(String.init)
    guard parts.count == 3, let epoch = Int(parts[2]) else {
        print("negative=error error=corrupt-transport inquiryCount=0")
        return 2
    }
    guard AXIsProcessTrusted() else {
        print("negative=error error=untrusted-or-denied inquiryCount=0")
        return 3
    }
    let expectedHash = helperValueHash("fixture-accessibility-probe:" + parts[0])
    let expected = "probe=fixture-accessibility-probe|runHash=\(expectedHash)|epoch=\(epoch)"
    let matches = uniqueProbeElements(collectProbeElements(AXUIElementCreateApplication(pid_t(parentPID))))
    let exact = matches.filter { $0.1 == expected }
    guard matches.count <= 1 else {
        print("negative=blocked error=duplicate-target targetMatches=\(matches.count) unsupportedAttributeRequests=0 actionAttempts=0 inquiryCount=0")
        return 4
    }
    guard let target = exact.first else {
        let error = matches.isEmpty ? "no-target" : "wrong-target-or-epoch"
        print("negative=blocked error=\(error) targetMatches=\(matches.count) unsupportedAttributeRequests=0 actionAttempts=0 inquiryCount=0")
        return 4
    }
    if !target.2 {
        print("negative=blocked error=hierarchy-bypass targetMatches=\(matches.count) unsupportedAttributeRequests=0 actionAttempts=0 inquiryCount=0")
        return 5
    }
    let unsupported = axString(target.0,"AXSelectedText")
    let actionError = AXUIElementPerformAction(target.0,kAXPressAction as CFString)
    let valueRequests = axAttributeRequests[kAXValueAttribute] ?? 0
    print("negative=performed error=none unsupportedResult=\(unsupported == nil ? "nil" : "unexpected") actionError=\(actionError.rawValue) unsupportedAttributeRequests=1 actionAttempts=1 valueAttributeRequests=\(valueRequests) inquiryCount=0 evidence=runtime-facing-negative")
    return 0
}


func runLookupOnlyHelper() -> Int32 {
    guard let transportIndex = CommandLine.arguments.firstIndex(of:"--probe-transport"), CommandLine.arguments.indices.contains(transportIndex + 1),
          let pidIndex = CommandLine.arguments.firstIndex(of:"--parent-pid"), CommandLine.arguments.indices.contains(pidIndex + 1),
          let parentPID = Int32(CommandLine.arguments[pidIndex + 1]) else {
        print("lookup=error error=missing-arguments inquiryCount=0")
        return 2
    }
    let parts = CommandLine.arguments[transportIndex + 1].split(separator:":",omittingEmptySubsequences:false).map(String.init)
    guard parts.count == 3, let epoch = Int(parts[2]) else {
        print("lookup=error error=corrupt-transport inquiryCount=0")
        return 2
    }
    let expectedHash = helperValueHash("fixture-accessibility-probe:" + parts[0])
    let trusted = AXIsProcessTrusted()
    guard trusted else {
        print("lookup=error trusted=false error=untrusted-or-denied inquiryCount=0")
        return 3
    }
    let app = AXUIElementCreateApplication(pid_t(parentPID))
    let matches = collectAccessibilityIdentifiers(app)
    let expected = "probe=fixture-accessibility-probe|runHash=\(expectedHash)|epoch=\(epoch)"
    let exactMatches = matches.filter { $0 == expected }
    let identifier = exactMatches.first ?? matches.first
    let found = exactMatches.count == 1 && matches.count == 1
    let hashMatch = identifier?.contains("runHash=\(expectedHash)") == true
    let epochMatch = identifier?.contains("epoch=\(epoch)") == true
    let error: String
    if matches.count > 1 { error = "duplicate-target" }
    else if matches.isEmpty { error = "no-target" }
    else if !hashMatch { error = "invalid-target" }
    else if !epochMatch { error = "wrong-epoch" }
    else { error = "none" }
    let bindingHash = helperValueHash(parts[1] + "|" + expectedHash + "|" + String(epoch))
    let requested = axAttributeRequests.keys.sorted().joined(separator:"|")
    let valueRequests = axAttributeRequests[kAXValueAttribute] ?? 0
    print("lookup=\(found ? "found" : "not-found") pid=\(ProcessInfo.processInfo.processIdentifier) trusted=true targetHashMatch=\(hashMatch) epochMatch=\(epochMatch) targetMatches=\(matches.count) bindingHash=\(bindingHash) provenance=independent-helper error=\(error) inquiryCount=0 requestedAttributes=\(requested) valueAttributeRequests=\(valueRequests) valueInquiry=not-performed actions=not-performed evidence=helper-instrumented-self-report")
    return found ? 0 : 4
}

#if DEBUG
if CommandLine.arguments.contains("--single-value-orchestrated") {
    let orchestrationApplication = NSApplication.shared
    orchestrationApplication.setActivationPolicy(.accessory)
    orchestrationApplication.finishLaunching()
    exit(runSingleValueOrchestrationEntrypoint(args:Array(CommandLine.arguments.dropFirst())))
}
#endif

if CommandLine.arguments.contains("--accessibility-helper-positive") {
    exit(runPositiveHelperLocked())
}

if CommandLine.arguments.contains("--accessibility-helper-negative") {
    exit(runNegativeControlHelper())
}

if CommandLine.arguments.contains("--accessibility-helper-lookup") {
    exit(runLookupOnlyHelper())
}

if CommandLine.arguments.contains("--accessibility-helper-dry-run") {
    var transportHash = "none"
    if let index = CommandLine.arguments.firstIndex(of:"--probe-transport"), CommandLine.arguments.indices.contains(index + 1) {
        transportHash = "present"
    }
    print("helper-probe=1 pid=\(ProcessInfo.processInfo.processIdentifier) trusted=\(AXIsProcessTrusted()) inquiryCount=0 targetLookup=none transport=\(transportHash)")
    exit(0)
}

if CommandLine.arguments.contains("--self-test") {
    do {
        try runIntegrationSelfTest()
    } catch {
        FileHandle.standardError.write(Data("macos-spike self-test failed: \(error)\n".utf8))
        exit(1)
    }
    exit(0)
}

if CommandLine.arguments.contains("--use-pinyin") {
    let sources = TISCreateInputSourceList(nil, true)?.takeRetainedValue() as? [TISInputSource] ?? []
    for source in sources where {
        guard let pointer = TISGetInputSourceProperty(source, kTISPropertyInputSourceID) else { return false }
        return (Unmanaged<CFString>.fromOpaque(pointer).takeUnretainedValue() as String) == "com.apple.inputmethod.SCIM.ITABC"
    }() {
        TISEnableInputSource(source)
        TISSelectInputSource(source)
    }
}

let application = NSApplication.shared
let delegate = SpikeAppDelegate()
if let probeIndex = CommandLine.arguments.firstIndex(of: "--ui-probe"), CommandLine.arguments.indices.contains(probeIndex + 1) {
    delegate.uiProbePath = CommandLine.arguments[probeIndex + 1]
}
if let probeIndex = CommandLine.arguments.firstIndex(of: "--real-ime-probe"), CommandLine.arguments.indices.contains(probeIndex + 1) {
    delegate.realIMEProbePath = CommandLine.arguments[probeIndex + 1]
}
if let probeIndex = CommandLine.arguments.firstIndex(of: "--custom-ui-probe"), CommandLine.arguments.indices.contains(probeIndex + 1) {
    delegate.customUIProbePath = CommandLine.arguments[probeIndex + 1]
}
if let probeIndex = CommandLine.arguments.firstIndex(of: "--custom-real-ime-probe"), CommandLine.arguments.indices.contains(probeIndex + 1) {
    delegate.customRealIMEProbePath = CommandLine.arguments[probeIndex + 1]
}
application.delegate = delegate
application.setActivationPolicy(.regular)
application.run()
