// swift-tools-version: 5.9
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import PackageDescription

let package = Package(
    name: "OmnesisDesktopCore",
    platforms: [.macOS(.v14)],
    products: [
        .library(name: "DesktopCore", targets: ["DesktopCore"]),
        // The capture channel's wire and client: all the Safari extension links.
        .library(name: "SafariCaptureLink", targets: ["SafariCaptureLink"]),
        // The capture agent's side of Safari capture, over the shared iOS bridge.
        .library(name: "SafariCaptureService", targets: ["SafariCaptureService"]),
        // The launchd agent that answers on the capture Mach service.
        .executable(name: "OmnesisSafariCapture", targets: ["OmnesisSafariCapture"]),
        .executable(name: "OmnesisRuntimeExec", targets: ["OmnesisRuntimeExec"]),
    ],
    dependencies: [
        .package(path: "../../../ios"),
    ],
    targets: [
        .target(name: "DesktopCore"),
        .target(name: "SafariCaptureLink"),
        .target(
            name: "SafariCaptureService",
            dependencies: ["SafariCaptureLink", .product(name: "Omnesis", package: "ios")]
        ),
        .executableTarget(name: "OmnesisSafariCapture", dependencies: ["SafariCaptureLink", "SafariCaptureService"]),
        .executableTarget(name: "OmnesisRuntimeExec", dependencies: ["DesktopCore"]),
        .testTarget(
            name: "DesktopCoreTests",
            dependencies: ["DesktopCore", "OmnesisRuntimeExec", "OmnesisSafariCapture", "SafariCaptureLink", "SafariCaptureService"],
            path: "Tests",
            exclude: ["Composition", "OmnesisDesktopTests", "Support"],
            sources: ["DesktopCoreTests", "TestSupport"]
        ),
    ]
)
