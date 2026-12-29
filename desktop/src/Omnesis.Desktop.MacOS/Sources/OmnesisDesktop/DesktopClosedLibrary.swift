// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import SwiftUI

/// Shown in a Settings section that needs the library while it is closed: why it is closed, and that
/// the section comes back with it.
struct DesktopClosedLibraryCard: View {
    var message = "This section opens with your library."
    @Environment(DesktopStore.self) private var store

    var body: some View {
        let status = Self.status(of: store)
        DesktopStatusCard(kind: status.kind, title: status.title, message: message)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("settings-library-status")
    }

    static func status(of store: DesktopStore) -> (kind: DesktopStatusKind, title: String) {
        let state = store.state
        if state.retired == true || state.stopped == true { return (.off, "Omnesis is stopped on this Mac") }
        if store.startupCancelled, !store.launchingRuntime { return (.off, "Omnesis isn’t running") }
        if let pending = state.pending {
            return (.attention, pending == "restore" ? "Finish restoring your backup" : "Finish updating Omnesis")
        }
        switch state.phase {
        case .welcome, .chooseHome: return (.off, "Omnesis isn’t set up yet")
        case .accountRequired: return (.attention, "Connect your Omnesis account")
        case .preparing: return (.working, "Preparing your library")
        case .ready: return (.working, "Checking your library’s protection")
        case .waiting:
            if state.pendingSignIn != nil { return (.attention, "Finish connecting this Mac") }
            if state.startProblem != nil { return (.attention, "Your library can’t start") }
            return (.working, state.waitingForLocalLibrary ? "Starting your library" : "Looking for your library")
        case .error:
            if let title = state.missingKeyTitle { return (.attention, title) }
            if state.needsPairingRepair { return (.attention, "Reconnect this Mac") }
            return (.attention, state.searchModel?.state == "needs-download" ? "Finish setting up search" : "Omnesis needs your attention")
        }
    }
}
