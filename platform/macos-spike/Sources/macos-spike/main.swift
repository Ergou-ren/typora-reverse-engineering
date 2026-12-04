import AppKit

if CommandLine.arguments.contains("--self-test") {
    do {
        try runIntegrationSelfTest()
    } catch {
        FileHandle.standardError.write(Data("macos-spike self-test failed: \(error)\n".utf8))
        exit(1)
    }
    exit(0)
}

let application = NSApplication.shared
let delegate = SpikeAppDelegate()
if let probeIndex = CommandLine.arguments.firstIndex(of: "--ui-probe"), CommandLine.arguments.indices.contains(probeIndex + 1) {
    delegate.uiProbePath = CommandLine.arguments[probeIndex + 1]
}
application.delegate = delegate
application.setActivationPolicy(.regular)
application.run()
