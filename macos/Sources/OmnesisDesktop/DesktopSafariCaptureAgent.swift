// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import ServiceManagement

/// The Safari capture agent's registration with launchd. The app registers the job in
/// Contents/Library/LaunchAgents/dev.omnesis.desktop.capture.plist; from then on launchd owns the
/// capture Mach service and starts the agent whenever the extension or the app connects.
struct DesktopSafariCaptureAgent: Sendable {
    enum Status: Equatable, Sendable {
        case enabled
        /// The person turned Omnesis off in System Settings → General → Login Items.
        case approvalRequired
        case notRegistered
        /// This build has no agent: it is not signed by a team.
        case unavailable
    }

    static let plistName = "dev.omnesis.desktop.capture.plist"

    var read: @Sendable () -> Status
    var register: @Sendable () throws -> Void
    var unregister: @Sendable () throws -> Void

    static let live = DesktopSafariCaptureAgent(
        read: {
            switch SMAppService.agent(plistName: DesktopSafariCaptureAgent.plistName).status {
            case .enabled: .enabled
            case .requiresApproval: .approvalRequired
            case .notRegistered: .notRegistered
            case .notFound: .unavailable
            @unknown default: .unavailable
            }
        },
        register: { try SMAppService.agent(plistName: DesktopSafariCaptureAgent.plistName).register() },
        unregister: {
            let service = SMAppService.agent(plistName: DesktopSafariCaptureAgent.plistName)
            if service.status == .enabled || service.status == .requiresApproval { try service.unregister() }
        }
    )

    /// Registers the agent if launchd does not know it yet, and says where it stands afterwards.
    /// Registration that fails leaves the status as launchd reports it.
    func ensure() -> Status {
        guard read() == .notRegistered else { return read() }
        try? register()
        return read()
    }

    /// What the app shows while the agent cannot answer, or nil once it can.
    var blocked: DesktopSafariCredentialState? {
        switch ensure() {
        case .enabled: nil
        case .approvalRequired: .needsApproval
        case .notRegistered, .unavailable: .unavailable
        }
    }
}
