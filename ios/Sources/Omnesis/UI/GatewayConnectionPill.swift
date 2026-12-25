// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import SwiftUI

#if canImport(UIKit)
extension GatewayConnectionPath {
    /// How the owner knows this way of reaching the gateway.
    var label: String {
        switch self {
        case .local: String(localized: "Local")
        case .relay: String(localized: "Remote")
        case .reconnecting: String(localized: "Reconnecting")
        }
    }
}

@available(iOS 17.0, *)
struct GatewayConnectionPill: View {
    let path: GatewayConnectionPath

    var body: some View {
        Text(path.label)
            .font(.caption.weight(.semibold))
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(Theme.bgSecondary, in: Capsule())
            .accessibilityLabel("Gateway connection: \(path.label)")
            .accessibilityIdentifier("gateway.connectionPath")
    }
}
#endif
