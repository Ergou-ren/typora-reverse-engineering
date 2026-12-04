import AppKit

if CommandLine.arguments.contains("--self-test") {
    do {
        try runIntegrationSelfTest()
        exit(0)
    } catch {
        FileHandle.standardError.write(Data("macos-spike self-test failed: \(error)\n".utf8))
        exit(1)
    }
}

let application = NSApplication.shared
let delegate = SpikeAppDelegate()
application.delegate = delegate
application.setActivationPolicy(.regular)
application.run()
