// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// How the library's other devices reach this Mac. The page re-reads the connection every few seconds
/// while it is open; Reconnect is the one action, offered only when the connection is not online.
struct DesktopLibraryConnectionView: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var flow = DesktopLibraryConnectionFlow()

    private var online: Bool {
        flow.status?.tunnel?.state == "online"
    }

    static func openSetup(store: DesktopStore, dismissPage: () -> Void) {
        // Setup can itself be presenting this page, so selecting the same tab won't pop it.
        dismissPage()
        store.destination = .setup
    }

    var body: some View {
        let context = store.apiContext
        DesktopPage(
            title: "Connection to your devices",
            subtitle: "Your phone and other computers reach your library on this Mac through this connection.",
            width: DesktopDesignTokens.Layout.formWidth
        ) {
            if store.state.mode == "home" {
                summary
                if let status = flow.status {
                    DesktopRowGroup {
                        let linked = CloudRelayPresentation.accountLinked(status)
                        DesktopChecklistRow(kind: linked ? .ready : .attention, title: linked ? "Signed in to your Omnesis account" :
                            "Sign in to your Omnesis account again")
                        DesktopRowSeparator()
                        DesktopChecklistRow(kind: online ? .ready : .attention, title: online ? "Online" : "Not online")
                        DesktopRowSeparator()
                        let secured = ["valid", "expiring"].contains(status.certificate?.state ?? "")
                        DesktopChecklistRow(kind: secured ? .ready : .working, title: secured ? "Secure address ready" :
                            "Preparing your secure address…")
                    }
                } else if flow.failure == nil {
                    DesktopLoadingRows(count: 3)
                }
            } else {
                DesktopStatusCard(kind: .off, title: "Managed on the computer that keeps your library")
            }
        }
        .task(id: context?.id) {
            flow.bind(store.state.mode == "home" ? context : nil)
            while !Task.isCancelled {
                await flow.load()
                do { try await Task.sleep(for: .seconds(online ? 30 : 5)) } catch { return }
            }
        }
        .onDisappear { flow.cancel()
            if store.state.mode == "home", store.api != nil { store.command("status") }
        }
    }

    @ViewBuilder private var summary: some View {
        let context = store.apiContext
        if let status = flow.status, !CloudRelayPresentation.accountLinked(status) {
            DesktopStatusCard(kind: .attention, title: "Your Omnesis account needs you", message: "Open Setup to sign in again.") {
                Button("Open Setup") { Self.openSetup(store: store) { dismiss() } }
                    .buttonStyle(DesktopButtonStyle(primary: true))
            }
        } else if flow.failure != nil || (flow.status != nil && !online) {
            DesktopStatusCard(
                kind: .attention,
                title: flow.recheckRequested ? "Reconnecting…" : "Check remote access",
                message: flow.recheckRequested ? "This can take a minute." : "Check that this Mac is online, then reconnect."
            ) {
                Button("Reconnect") {
                    context?.run { scope in await flow.reconnect {
                        guard store.state.mode == "home", scope.isCurrent else { return }
                        store.command("status")
                    } }
                }.buttonStyle(DesktopButtonStyle(primary: true))
                    .disabled(flow.working || store.api == nil)
                    .accessibilityIdentifier("library-connection-reconnect")
            }
        } else if flow.status != nil {
            DesktopStatusCard(kind: .ready, title: "Remote access is ready")
        }
    }
}
