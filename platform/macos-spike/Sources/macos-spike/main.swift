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

func axChildren(of element: AXUIElement) -> [AXUIElement] {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, kAXChildrenAttribute as CFString, &value) == .success else { return [] }
    return value as? [AXUIElement] ?? []
}

func axString(_ element: AXUIElement, _ attribute: String) -> String? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success else { return nil }
    return value as? String
}

func findAccessibilityIdentifier(_ element: AXUIElement, depth: Int = 0) -> String? {
    if depth > 8 { return nil }
    if let identifier = axString(element,kAXIdentifierAttribute), identifier.hasPrefix("probe=fixture-accessibility-probe") {
        return identifier
    }
    for child in axChildren(of:element) {
        if let found = findAccessibilityIdentifier(child,depth:depth + 1) { return found }
    }
    return nil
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
    let identifier = findAccessibilityIdentifier(app)
    let expected = "probe=fixture-accessibility-probe|runHash=\(expectedHash)|epoch=\(epoch)"
    let found = identifier == expected
    let hashMatch = identifier?.contains("runHash=\(expectedHash)") == true
    let epochMatch = identifier?.contains("epoch=\(epoch)") == true
    print("lookup=\(found ? "found" : "not-found") pid=\(ProcessInfo.processInfo.processIdentifier) trusted=true targetHashMatch=\(hashMatch) epochMatch=\(epochMatch) provenance=independent-helper error=\(identifier == nil ? "no-target" : found ? "none" : "metadata-mismatch") inquiryCount=0 valueInquiry=not-performed actions=not-performed")
    return found ? 0 : 4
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
