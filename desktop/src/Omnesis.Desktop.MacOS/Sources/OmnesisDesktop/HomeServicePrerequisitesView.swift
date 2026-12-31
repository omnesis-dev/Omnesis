// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import SwiftUI

/// Free space and the route other devices use, as checklist rows for the Mac that keeps the library.
/// Both follow the runtime's own evidence, which the status updates refresh; nothing here re-checks.
struct DesktopHomeServicePrerequisites: View {
    @Environment(DesktopStore.self) private var store
    @State private var showConnection = false
    /// Rows are separated when the caller groups them on one surface.
    var separated = false

    var body: some View {
        if store.state.mode == "home" {
            VStack(spacing: 0) {
                storage
                if separated { DesktopRowSeparator() }
                route
            }
            .desktopPage(isPresented: $showConnection) { DesktopLibraryConnectionView().environment(store) }
        }
    }

    @ViewBuilder private var storage: some View {
        switch store.homeServices.storage {
        case .ready: DesktopChecklistRow(kind: .ready, title: "Enough free space")
        case .checking: DesktopChecklistRow(kind: .working, title: "Checking free space…")
        case .blocked, .unavailable:
            DesktopChecklistRow(
                kind: .attention,
                title: store.homeServices.storage == .blocked ? "Collection is paused to protect storage" : "Free space couldn’t be checked",
                detail: store.homeServices.storage == .blocked
                    ? "Free up space or change your limits. Everything already in your library stays available."
                    : "Collection is paused. Everything already in your library stays available."
            ) {
                Button("Review Storage") { store.openSettings("storage") }
                    .buttonStyle(DesktopButtonStyle(primary: DesktopSetupRepair.first(in: store) == .storage))
                    .accessibilityIdentifier("setup-review-storage")
            }
        }
    }

    @ViewBuilder private var route: some View {
        switch store.homeServices.route {
        case .ready: DesktopChecklistRow(kind: .ready, title: "Access away from home")
        case .checking: DesktopChecklistRow(kind: .working, title: "Checking remote access…")
        case .blocked, .unavailable:
            DesktopChecklistRow(
                kind: .attention,
                title: "Check remote access",
                detail: "Keep this Mac online for access away from home. You can still use your library here."
            ) {
                Button("Review") { showConnection = true }
                    .buttonStyle(DesktopButtonStyle(primary: DesktopSetupRepair.first(in: store) == .route))
                    .accessibilityIdentifier("setup-review-connection")
            }
        }
    }
}
