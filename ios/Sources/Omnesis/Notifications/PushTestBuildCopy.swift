// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// What Settings says when no push path serves this build. The gateway gives that answer only for
/// an app identity the official relay does not serve, which means a build other than the App
/// Store app. The fix depends on who runs the gateway: an operator can add Apple push credentials
/// for the build with the CLI, while someone whose gateway the desktop app runs has no CLI, so the
/// only way to background notifications is the App Store app.
public struct PushTestBuildCopy: Equatable, Sendable {
    public let title: String
    public let detail: String
    /// Whether to show the app identifier beneath, which only `omnesis push setup` asks for.
    public let showsAppId: Bool
    /// Whether retrying registration or the setup guide can help: only where
    /// someone can add credentials for this build.
    public var offersSetupActions: Bool {
        showsAppId
    }

    public init(installation: PushGatewayInstallation) {
        title = "This build can't receive background notifications"
        switch installation {
        case .managed:
            detail = "This is a test build of Omnesis, and this library can only send background "
                + "notifications to the App Store app. Install Omnesis from the App Store to receive them."
            showsAppId = false
        case .operatorRun:
            detail = "This build isn't the App Store app, so the official relay can't reach it. "
                + "Install Omnesis from the App Store, or run omnesis push setup on your gateway host, "
                + "selecting iOS and the app identifier below."
            showsAppId = true
        }
    }
}
