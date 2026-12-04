import AppKit
import Carbon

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
