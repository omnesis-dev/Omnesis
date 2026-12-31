// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import SwiftUI

/// Whether this Mac can find the library on the same network. It checks again by itself while shown
/// and whenever Omnesis comes back to the front, for example after the person changes System Settings.
struct DesktopNearbyConnectionView: View {
    let status: DesktopNearbyGatewayHints.State
    let busy: Bool
    let recheck: () -> Void
    var navigate: () -> DesktopPermissionSettings.NavigationResult = { DesktopPermissionSettings.open(.privacySecurity) }
    @State private var navigationUnavailable = false

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            DesktopListRow(
                title: "Nearby connection",
                detail: detail,
                art: DesktopIdentityArt(symbol: status == .denied ? "network.slash" : "network"),
                status: badge
            )
            if status == .denied {
                Button("Open Privacy & Security") { navigationUnavailable = navigate() == .unavailable }
                    .buttonStyle(DesktopButtonStyle(primary: true))
                    .accessibilityIdentifier("nearby-privacy-settings")
                    .padding(.leading, 48).padding(.bottom, DesktopDesignTokens.Space.small)
            }
            if navigationUnavailable {
                Text("Open System Settings › Privacy & Security › Local Network, then turn on Omnesis.")
                    .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                    .padding(.leading, 48).padding(.bottom, DesktopDesignTokens.Space.small)
            }
        }
        .task(id: status) {
            guard status != .ready else { return }
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(15))
                if !Task.isCancelled, !busy { recheck() }
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            if status != .ready, !busy { recheck() }
        }
    }

    /// Finding nothing is no fault: the library may be on another network, or kept on a computer that
    /// does not announce it.
    private var badge: (DesktopStatusKind, String) {
        switch status {
        case .ready: (.ready, "On")
        case .finding: (.off, "Not in use")
        case .denied: (.attention, "Needs permission")
        case .unavailable: (.off, "Not available")
        }
    }

    private var detail: String {
        switch status {
        case .finding: "Omnesis connects directly when it finds your library on this network."
        case .ready: "Used when your library is on the same network."
        case .denied: "Allow Omnesis to find your library on this network."
        case .unavailable: "Omnesis can’t look for your library on this network."
        }
    }
}
