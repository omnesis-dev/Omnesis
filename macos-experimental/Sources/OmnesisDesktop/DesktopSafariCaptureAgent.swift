// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import os
import ServiceManagement

/// The Safari capture agent's registration with launchd. The app registers the job in
/// Contents/Library/LaunchAgents/dev.omnesis.desktop.capture.plist; from then on launchd owns the
/// capture Mach service and starts the agent whenever the extension or the app connects.
struct DesktopSafariCaptureAgent: Sendable {
    enum Status: Equatable, Sendable {
        case enabled
        /// The person turned Omnesis off in System Settings → General → Login Items.
        case approvalRequired
        /// launchd has no job for the agent yet. `SMAppService` reports a job that was never
        /// registered as `.notFound` and one that was unregistered as `.notRegistered`; both mean
        /// "register it now".
        case notRegistered
        /// launchd refused to register the agent (an unsigned build has none to register).
        case unavailable
    }

    static let plistName = "dev.omnesis.desktop.capture.plist"

    var read: @Sendable () -> Status
    var register: @Sendable () throws -> Void
    var unregister: @Sendable () throws -> Void

    static let live = DesktopSafariCaptureAgent(
        read: { status(of: SMAppService.agent(plistName: DesktopSafariCaptureAgent.plistName).status) },
        register: { try SMAppService.agent(plistName: DesktopSafariCaptureAgent.plistName).register() },
        unregister: {
            let service = SMAppService.agent(plistName: DesktopSafariCaptureAgent.plistName)
            if service.status == .enabled || service.status == .requiresApproval { try service.unregister() }
        }
    )

    /// What the app does about each status launchd reports for the agent.
    static func status(of service: SMAppService.Status) -> Status {
        switch service {
        case .enabled: .enabled
        case .requiresApproval: .approvalRequired
        // A job launchd has never been told about reads as not found: it still has to be registered.
        case .notRegistered, .notFound: .notRegistered
        @unknown default: .notRegistered
        }
    }

    /// Registers the agent if launchd does not know it yet, and says where it stands afterwards.
    /// A registration launchd refuses is logged and leaves capture unavailable.
    func ensure() -> Status {
        let before = read()
        guard before == .notRegistered else { return before }
        do {
            try register()
        } catch {
            Self.log.error("The Safari capture agent was not registered: \(String(describing: error), privacy: .public)")
            return .unavailable
        }
        let after = read()
        if after == .notRegistered {
            Self.log.error("The Safari capture agent is still not registered after registering it")
            return .unavailable
        }
        return after
    }

    /// What the app shows while the agent cannot answer, or nil once it can.
    var blocked: DesktopSafariCredentialState? {
        switch ensure() {
        case .enabled: nil
        case .approvalRequired: .needsApproval
        case .notRegistered, .unavailable: .unavailable
        }
    }

    private static let log = Logger(subsystem: "dev.omnesis.desktop", category: "safari-capture")
}
