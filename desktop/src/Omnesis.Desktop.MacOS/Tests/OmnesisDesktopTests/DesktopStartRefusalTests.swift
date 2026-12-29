// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import CryptoKit
import DesktopCore
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// Omnesis can't start for a reason its owner can do something about.
@MainActor
final class DesktopStartRefusalTests: XCTestCase {
    private static let size = CGSize(width: 860, height: 640)
    private static let folder = "/Volumes/Example Disk/Omnesis Library"
    private static let missing = "Omnesis can’t find your library. If it is on an external disk, connect that disk, then try again."

    private func enabled(_ identifier: String, in view: NSView) throws -> Bool {
        try DesktopAccessibilityDriver.elements(in: view)
            .first { $0.accessibilityIdentifier() == identifier }?.isAccessibilityEnabled() == true
    }

    private func wait(_ condition: () -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(10)
        while !condition() {
            guard ContinuousClock.now < deadline else { throw URLError(.timedOut) }
            try await Task.sleep(for: .milliseconds(10))
        }
    }

    /// A service whose first process answers with `refusal` and ends at the next question. The one
    /// after it answers that nothing is set up.
    private func refusingBridge(_ refusal: String) throws -> (bridge: RuntimeBridge, starts: () -> Int) {
        let selected = FileManager.default.temporaryDirectory.appendingPathComponent("omnesis-start-refusal-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: selected, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let root = URL(fileURLWithPath: try DesktopCanonicalPath.resolve(selected.path), isDirectory: true)
        let manifest = Data(#"{"format":1,"codeUsageProtocol":1,"processAuthorityProtocol":3,"runtimeLauncher":"runtime-exec","inventory":[{"path":"node","executable":true},{"path":"runtime-exec","executable":true}]}"#.utf8)
        let epoch = SHA256.hash(data: manifest).map { String(format: "%02x", $0) }.joined()
        let runtime = root.appendingPathComponent(epoch)
        let script = runtime.appendingPathComponent("packages/cli/dist/index.js")
        try FileManager.default.createDirectory(at: script.deletingLastPathComponent(), withIntermediateDirectories: true)
        try manifest.write(to: runtime.appendingPathComponent("desktop-runtime.json"))
        try Data("inert fixture entry".utf8).write(to: script)
        let helper = #"""
        #!/bin/sh
        printf 'start\n' >> "$2.starts"
        first=$(grep -c start "$2.starts")
        while IFS= read -r frame; do
          id=${frame#*\"id\":\"}
          id=${id%%\"*}
          if [ "$first" = 1 ]; then
            [ -n "$answered" ] && exit 0
            answered=1
            printf '{"version":1,"id":"%s","ok":true,"result":%s}\n' "$id" '\#(refusal)'
          else
            printf '{"version":1,"id":"%s","ok":true,"result":{"phase":"welcome"}}\n' "$id"
          fi
        done
        """#
        let executable = runtime.appendingPathComponent("runtime-exec")
        try Data(helper.utf8).write(to: executable)
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: executable.path)
        let bridge = RuntimeBridge(preparation: { _ in try (runtime, DesktopRuntimeUsageLease.acquire(runtime: runtime)) })
        addTeardownBlock { @MainActor in
            try await bridge.disconnectAndJoin()
            try FileManager.default.removeItem(at: root)
        }
        let starts = script.appendingPathExtension("starts")
        return (bridge, { ((try? String(contentsOf: starts, encoding: .utf8)) ?? "").split(separator: "\n").count })
    }

    func testAnotherServiceTakesOverOnceTheReasonIsGone() async throws {
        let (bridge, starts) = try refusingBridge(#"{"phase":"error","message":"Omnesis is not allowed to open its own folder.","folder":"/Users/maya/Example"}"#)
        let store = DesktopStore(startRuntime: false, runtimeBridge: bridge, nativeOwnerVerified: true, monitorPrerequisites: false)
        store.missingLibrary = { nil }
        store.start()
        try await wait { store.state.phase == .error && !store.busy }
        XCTAssertEqual(store.state.folder, "/Users/maya/Example")
        var shown: [DesktopPhase] = []
        store.checkAgain()
        try await wait {
            if shown.last != store.state.phase { shown.append(store.state.phase) }
            return store.state.phase == .welcome && !store.busy
        }
        XCTAssertEqual(starts(), 2)
        XCTAssertEqual(shown, [.error, .welcome], "The reason stays until the next service has answered")
        XCTAssertNil(store.failure)
        try await store.shutdownRuntime()
    }

    func testTheRecoveryPageClosesOnceTheKeyIsBack() async throws {
        let (bridge, _) = try refusingBridge(#"{"phase":"error","mode":"home","keyMissing":true,"message":"The key is gone."}"#)
        let store = DesktopStore(startRuntime: false, runtimeBridge: bridge, nativeOwnerVerified: true, monitorPrerequisites: false)
        store.missingLibrary = { nil }
        store.start()
        try await wait { store.state.libraryKeyMissing && !store.busy }
        store.presentRecovery = true
        store.checkAgain()
        try await wait { store.state.phase == .welcome && !store.busy }
        XCTAssertFalse(store.presentRecovery)
        try await store.shutdownRuntime()
    }

    func testAServiceThatEndsWithoutAReasonIsStillLost() async throws {
        let (bridge, _) = try refusingBridge(#"{"phase":"waiting","mode":"home"}"#)
        let store = DesktopStore(startRuntime: false, runtimeBridge: bridge, nativeOwnerVerified: true, monitorPrerequisites: false)
        store.missingLibrary = { nil }
        store.start()
        try await wait { store.state.mode == "home" && !store.busy }
        store.command("status")
        try await wait { store.failure != nil }
        XCTAssertTrue(store.canReopenRuntime)
        try await store.shutdownRuntime()
    }

    func testAMissingLibraryNamesItsFolderAndOpensWhenItsDiskIsBack() async throws {
        var opened = 0
        let bridge = RuntimeBridge(preparation: { _ in
            opened += 1
            throw CancellationError()
        })
        let store = DesktopStore(startRuntime: false, runtimeBridge: bridge, nativeOwnerVerified: true, monitorPrerequisites: false)
        var folder: URL? = URL(fileURLWithPath: Self.folder)
        store.missingLibrary = { folder }
        store.missingLibraryChecks = .milliseconds(10)
        store.start()
        try await wait { store.state.libraryMissing == true && !store.busy }
        XCTAssertNil(store.failure)
        try await DesktopSnapshotRenderer.render(DesktopRootView().environment(store), name: "library-missing", size: Self.size) { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains(Self.missing, in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains(Self.folder, in: view))
            XCTAssertTrue(try self.enabled("onboarding-error-retry", in: view))
            XCTAssertTrue(try self.enabled("missing-library-leave", in: view))
            XCTAssertTrue(try self.enabled("setup-settings", in: view))
        }
        XCTAssertEqual(opened, 0, "Nothing starts without the library")
        folder = nil
        try await wait { opened == 1 }
        await store.cancelStartup()
    }

    func testALostLibraryCanBeLeftBehind() async throws {
        var folder: URL? = URL(fileURLWithPath: Self.folder)
        var refuses = true
        let store = DesktopStore(
            startRuntime: false, runtimeBridge: RuntimeBridge(preparation: { _ in throw CancellationError() }),
            nativeOwnerVerified: true, monitorPrerequisites: false
        )
        store.missingLibrary = { folder }
        store.leaveLibrary = {
            if refuses { throw DesktopBackgroundObserver.StillClosing() }
            folder = nil
        }
        store.start()
        try await wait { store.state.libraryMissing == true && !store.busy }
        store.leaveMissingLibrary()
        try await wait { store.failure != nil && !store.busy }
        XCTAssertEqual(store.state.libraryMissing, true, "A library that could not be left is still the one this Mac waits for")
        try await DesktopSnapshotRenderer.render(DesktopRootView().environment(store), name: "library-missing-kept", size: Self.size) { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("so nothing was changed", in: view))
            XCTAssertTrue(try self.enabled("missing-library-leave", in: view))
        }
        refuses = false
        store.leaveMissingLibrary()
        try await wait { store.state.phase == .welcome && !store.busy }
        XCTAssertTrue(DesktopOnboardingErrorStep.leavingMessage(Self.folder).hasSuffix("\n\n" + Self.folder))
        await store.cancelStartup()
    }
}
