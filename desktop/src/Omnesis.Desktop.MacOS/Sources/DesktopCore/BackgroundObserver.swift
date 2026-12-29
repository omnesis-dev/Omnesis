// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import Foundation
import ServiceManagement

/// The embedded observer also runs when launch-at-login is disabled. It does not register a login item.
@MainActor
public enum DesktopBackgroundObserver {
    public enum StartupBlock: LocalizedError, Equatable, Sendable {
        case approvalRequired
        case helperUnavailable
        case unverifiedHelper
        case signedBuildRequired
        case ownerMismatch
        case originRequired

        public var errorDescription: String? {
            switch self {
            case .approvalRequired:
                "Omnesis needs your approval to run in the background. Allow it in System Settings → General → Login Items, then choose Try Again."
            case .helperUnavailable:
                "The background service didn’t start. Try again. If this continues, log out of your Mac and sign back in."
            case .unverifiedHelper:
                "Omnesis couldn’t verify its background service. An earlier version may still be running. Save your work, log out of your Mac, then sign back in and open Omnesis."
            case .signedBuildRequired:
                "This development build needs an Apple signature to run its background service. Install a signed copy of Omnesis."
            case .ownerMismatch:
                "Another copy of Omnesis is using this Mac’s background service. Review recovery before continuing."
            case .originRequired:
                "Omnesis needs to confirm which copy of the app runs in the background. Review recovery before continuing."
            }
        }
    }

    public struct StillClosing: LocalizedError {
        public init() {}

        public var errorDescription: String? {
            "Omnesis is still closing your old library, so nothing was changed. Try again in a moment."
        }
    }

    /// Asks the helper to quit, which stops the library it was started for. A helper that can't confirm
    /// that keeps running, and this throws.
    public static func quitHelper() async throws {
        let running = NSRunningApplication.runningApplications(withBundleIdentifier: "dev.omnesis.desktop.background")
        for helper in running {
            helper.terminate()
        }
        // The helper takes up to 80 seconds to stop the library.
        let deadline = ContinuousClock.now.advanced(by: .seconds(90))
        while running.contains(where: { !$0.isTerminated }) {
            guard ContinuousClock.now < deadline else { throw StillClosing() }
            try await Task.sleep(for: .milliseconds(100))
        }
    }

    public static func openHelper(appBundle: URL, arguments: [String] = []) async throws -> NSRunningApplication {
        let helper = appBundle.appendingPathComponent("Contents/Library/LoginItems/OmnesisBackground.app")
        guard FileManager.default.fileExists(atPath: helper.appendingPathComponent("Contents/Info.plist").path) else {
            throw StartupBlock.helperUnavailable
        }
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.activates = false
        configuration.hides = true
        configuration.createsNewApplicationInstance = false
        configuration.arguments = arguments
        let opened: NSRunningApplication
        do {
            opened = try await NSWorkspace.shared.openApplication(at: helper, configuration: configuration)
        } catch {
            DesktopDiagnostics.background.error("Opening the background helper failed: \(String(describing: error), privacy: .public)")
            throw startupBlock(approvalRequired: SMAppService.loginItem(identifier: "dev.omnesis.desktop.background")
                .status == .requiresApproval)
        }
        return opened
    }

    public static func ensureRunning(
        appBundle: URL,
        runtime: URL? = nil,
        ownership: (@MainActor (DesktopBackgroundApplicationOrigin.Evidence) -> Void)? = nil
    ) async throws {
        do {
            let reply = try await authenticatedReply(
                open: { try await openHelper(appBundle: appBundle) },
                exited: { $0.isTerminated },
                hello: { opened in
                    let selected = try runtime ?? DesktopRuntimeBootstrap.prepare(appBundle: appBundle)
                    return try await hello(pid: opened.processIdentifier, runtime: selected)
                },
                shutdownBudget: { opened in
                    // The helper gets 80 seconds to drain. Only wait when the app was
                    // installed after the helper started. Never use dates as proof of trust.
                    guard let launch = opened.launchDate,
                          let changed = try? appBundle.resourceValues(forKeys: [.attributeModificationDateKey]).attributeModificationDate,
                          launch < changed else { return .zero }
                    return .seconds(85)
                }
            )
            try Task.checkCancellation()
            if let evidence = reply.applicationOwnership {
                ownership?(.init(
                    state: evidence.state,
                    codeEpoch: evidence.codeEpoch,
                    originEpoch: evidence.originEpoch,
                    presentation: evidence.presentation,
                    installation: evidence.installation,
                    installationId: reply.binding.instance
                ))
            }
            try requireOwnedOrigin(reply)
        } catch is CancellationError { throw CancellationError() }
        catch let blocked as StartupBlock {
            DesktopDiagnostics.background.error("Background startup blocked: \(String(describing: blocked), privacy: .public)")
            throw blocked
        } catch {
            DesktopDiagnostics.background.error("Background startup failed: \(String(describing: error), privacy: .public)")
            #if DEBUG
            // Diagnose a failed launch only. A valid app signature never replaces the helper handshake.
            let verified = await Task.detached {
                do {
                    try DesktopRuntimeBootstrap.validateRunningApplication(appBundle)
                    return true
                } catch { return false }
            }.value
            if !verified { throw StartupBlock.signedBuildRequired }
            #endif
            if error is DesktopBackgroundPeerTrust.Failure { throw StartupBlock.unverifiedHelper }
            throw StartupBlock.helperUnavailable
        }
    }

    /// The old helper can be draining while Launch Services still returns it. Only
    /// retry after that exact application exits. Every attempt authenticates afresh.
    static func authenticatedReply<Helper>(
        open: () async throws -> Helper,
        exited: (Helper) -> Bool,
        hello: (Helper) async throws -> DesktopBackgroundLaunchProtocol.Reply,
        shutdownBudget: (Helper) -> Duration
    ) async throws -> DesktopBackgroundLaunchProtocol.Reply {
        let first = try await open()
        do { return try await hello(first) }
        catch {
            try Task.checkCancellation()
            switch error {
            case DesktopBackgroundPeerTrust.Failure.untrustedPeer, DesktopBackgroundSocket.Failure.unavailable,
                 DesktopBackgroundSocket.Failure.invalidFrame: // EOF if the helper refused our peer before HELLO.
                break
            case DesktopDataUsageLease.Failure.missingAuthority, StartupBlock.helperUnavailable:
                guard exited(first) else { throw error }
            default: throw error
            }
            let deadline = ContinuousClock.now.advanced(by: shutdownBudget(first))
            while !exited(first) {
                guard ContinuousClock.now < deadline else { throw error }
                try await Task.sleep(for: .milliseconds(200))
            }
            try Task.checkCancellation()
            let next = try await open()
            try Task.checkCancellation()
            return try await hello(next)
        }
    }

    private static func hello(pid: Int32, runtime: URL) async throws -> DesktopBackgroundLaunchProtocol.Reply {
        let before = try DesktopBackgroundProcessIdentity.read(pid)
        let check = Task.detached(priority: .userInitiated) {
            let profile = try DesktopBackgroundManagedProfile.current()
            let request = DesktopBackgroundLaunchProtocol.Request(
                action: .hello, binding: profile.binding, expectedEpoch: runtime.lastPathComponent
            )
            let reply = try DesktopBackgroundControlClient.exchange(request, expectedPID: pid, expectedIdentity: before)
            guard try DesktopBackgroundProcessIdentity.read(pid) == before else {
                throw StartupBlock.helperUnavailable
            }
            guard try DesktopBackgroundManagedProfile.current() == profile else { throw StartupBlock.ownerMismatch }
            return reply
        }
        let reply = try await withTaskCancellationHandler {
            try await check.value
        } onCancel: { check.cancel() }
        try Task.checkCancellation()
        return reply
    }

    static func requireOwnedOrigin(_ reply: DesktopBackgroundLaunchProtocol.Reply) throws {
        try requireMatchingOwner(reply.state)
        guard reply.applicationOwnership?.state == .verified,
              reply.originStatus?.state == .verified else { throw StartupBlock.originRequired }
    }

    /// Called only after the signed peer, selected PID/birth and nonce-bound HELLO are verified.
    static func requireMatchingOwner(_ state: DesktopBackgroundLaunchProtocol.State) throws {
        switch state {
        case .helperIdle, .daemonOwned: return
        case .scopeMismatch, .epochMismatch: throw StartupBlock.ownerMismatch
        case .originRequired: throw StartupBlock.originRequired
        case .lifecycleBlocked, .ownerUnavailable, .ownerVerified, .ownerReleased, .originAttached,
             .nearbySnapshot:
            DesktopDiagnostics.background.error("Background helper replied in state \(String(describing: state), privacy: .public)")
            throw StartupBlock.helperUnavailable
        }
    }

    static func startupBlock(approvalRequired: Bool) -> StartupBlock {
        approvalRequired ? .approvalRequired : .helperUnavailable
    }
}

/// Pure containment policy: ordinary moves preserve service; only the user's actual Trash is terminal.
public enum DesktopApplicationLocation {
    public static func isInTrash(_ application: URL, trash: URL) -> Bool {
        let parent = trash.standardizedFileURL.pathComponents
        let child = application.standardizedFileURL.pathComponents
        return child.count > parent.count && Array(child.prefix(parent.count)) == parent
    }
}
