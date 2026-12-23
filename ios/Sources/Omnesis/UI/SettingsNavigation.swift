// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// A destination within the Settings sheet. `.root` presents Settings itself;
/// the other cases seed the same navigation stack one level deep for setup
/// shortcuts such as the agent's "Set up agent model" action.
@available(iOS 17.0, *)
enum SettingsDestination: Hashable, Identifiable {
    case root
    case permissions(sourceId: String?)
    case remotePermissions(
        sourceId: String,
        deviceId: String,
        sourceName: String,
        deviceName: String
    )
    case models(initialRole: String?)
    case devices
    case lab
    case notifications
    case source(PhoneSourceSettings)
    case safari
    /// Every policy a grant can be judged against, listed. Sits beside
    /// Devices because both answer "what has this gateway agreed to".
    case policies
    case access
    /// One policy's read-only text, opened from the list. Carries the name so
    /// the screen is titled before the document arrives.
    case policy(familyId: String, name: String?)
    case omnesisAccount
    /// What automatic work on recordings from a restored backup would do.
    case recordingRestore
    /// The gateway's own settings: standing instructions, storage, connectivity and the rest.
    case gateway(GatewaySettingsPage)
    /// The gateway's diagnostics, its calendar of dates and what the Brain did.
    case debug

    var id: String {
        switch self {
        case .root: "root"
        case .permissions(let sourceId): "permissions:\(sourceId ?? "all")"
        case .remotePermissions(let sourceId, let deviceId, _, _):
            "remote-permissions:\(sourceId):\(deviceId)"
        case .models(let initialRole): "models:\(initialRole ?? "all")"
        case .lab: "lab"
        case .devices: "devices"
        case .notifications: "notifications"
        case .source(let source): "source:\(source.rawValue)"
        case .safari: "safari"
        case .access: "access"
        case .policies: "policies"
        case .policy(let familyId, _): "policy:\(familyId)"
        case .omnesisAccount: "omnesis-account"
        case .recordingRestore: "recording-restore"
        case .gateway(let page): "gateway:\(page.rawValue)"
        case .debug: "debug"
        }
    }
}

/// The phone's existing local sources, exposed as Settings destinations.
@available(iOS 17.0, *)
enum PhoneSourceSettings: String, CaseIterable, Hashable {
    case appleHealth = "apple-health:local"
    case movement = "activity-segments:local"
    case places = "core-location-visits:local"
    case photos = "photos:local"

    @MainActor
    var copy: PhoneSetupCopy {
        switch self {
        case .appleHealth: AppleHealthSetupStep.copy
        case .movement: MovementSetupStep.copy
        case .places: PlacesSetupStep.copy
        case .photos: PhotosSetupStep.copy
        }
    }
}

/// Explicit first-level back control for gateway configuration pages. Keeping
/// "Settings" visible makes the hierarchy unambiguous while `dismiss()` still
/// performs a normal one-level stack pop.
@available(iOS 17.0, *)
struct SettingsBackButton: View {
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        Button { dismiss() } label: {
            HStack(spacing: 4) {
                Image(systemName: "chevron.left")
                Text("Settings")
            }
        }
        .accessibilityLabel("Back to Settings")
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("Settings — back navigation") {
    NavigationStack {
        Text("Source settings")
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { SettingsBackButton() }
            }
    }
}
#endif
#endif
