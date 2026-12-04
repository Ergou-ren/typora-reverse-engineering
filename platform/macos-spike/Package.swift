// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "MacOSNativeSpike",
    platforms: [.macOS(.v13)],
    targets: [
        .systemLibrary(name: "CTyporaCore", path: "Sources/CTyporaCore"),
        .executableTarget(
            name: "macos-spike",
            dependencies: ["CTyporaCore"],
            path: "Sources/macos-spike"
        ),
    ]
)
