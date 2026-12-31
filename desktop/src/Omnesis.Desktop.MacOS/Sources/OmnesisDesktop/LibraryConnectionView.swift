// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Omnesis
import SwiftUI

/// How the library's other devices reach this Mac. The page re-reads the connection every few seconds
/// while it is open; Reconnect is the one action, offered when the secure route needs attention.
struct DesktopLibraryConnectionView: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var flow = DesktopLibraryConnectionFlow()

    private var state: DesktopLibraryConnectionFlow.Summary {
        flow.summary(route: store.homeServices.route)
    }

    static func openSetup(store: DesktopStore, dismissPage: () -> Void) {
        // Setup can itself be presenting this page, so selecting the same tab won't pop it.
        dismissPage()
        store.destination = .setup
    }

    var body: some View {
        let context = store.apiContext
        DesktopPage(
            title: "Access away from home",
            subtitle: "Your phone and other computers reach your library on this Mac through this connection.",
            width: DesktopDesignTokens.Layout.formWidth
        ) {
            if store.state.mode == "home" {
                if let problem = flow.problem {
                    DesktopStatusCard(kind: .failed, title: problem).accessibilityIdentifier("library-connection-problem")
                }
                summary
                if let status = flow.status {
                    DesktopRowGroup {
                        let linked = CloudRelayPresentation.accountLinked(status)
                        DesktopChecklistRow(kind: linked ? .ready : .attention, title: linked ? "Signed in to your Omnesis account" :
                            "Sign in to your Omnesis account again")
                        DesktopRowSeparator()
                        if status.tunnel?.state == "connecting" {
                            DesktopChecklistRow(kind: .working, title: "Connecting…")
                        } else {
                            let online = status.tunnel?.state == "online"
                            DesktopChecklistRow(kind: online ? .ready : .attention, title: online ? "Online" : "Not online")
                        }
                        DesktopRowSeparator()
                        if flow.readiness == .certificateFailed {
                            DesktopChecklistRow(kind: .attention, title: "Couldn’t secure this Mac’s address")
                        } else if flow.readiness == .settingUp {
                            DesktopChecklistRow(kind: .working, title: "Preparing your secure address…")
                        } else if state == .ready {
                            DesktopChecklistRow(kind: .ready, title: "Secure address ready")
                        } else if state == .repair || state == .signIn {
                            DesktopChecklistRow(kind: .attention, title: "Secure address unavailable")
                        } else {
                            DesktopChecklistRow(kind: .working, title: "Checking your secure address…")
                        }
                    }
                } else if !flow.unanswered {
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
                do { try await Task.sleep(for: .seconds(state == .ready ? 30 : 5)) } catch { return }
            }
        }
        .onDisappear { flow.cancel()
            if store.state.mode == "home", store.api != nil { store.command("status") }
        }
    }

    @ViewBuilder private var summary: some View {
        let context = store.apiContext
        switch state {
        case .loading: EmptyView()
        case .unreadable:
            DesktopStatusCard(kind: .attention, title: "Omnesis couldn’t check the connection. It keeps trying.")
        case .signIn:
            DesktopStatusCard(kind: .attention, title: "Your Omnesis account needs you", message: "Open Setup to sign in again.") {
                Button("Open Setup") { Self.openSetup(store: store) { dismiss() } }
                    .buttonStyle(DesktopButtonStyle(primary: true))
            }
        case .checking, .reconnecting:
            DesktopStatusCard(
                kind: .working,
                title: state == .reconnecting ? "Reconnecting…" : "Checking your connection…",
                message: "This can take a minute."
            )
        case .repair:
            DesktopStatusCard(
                kind: .attention,
                title: "Other devices can’t reach your library",
                message: flow.readiness == .certificateFailed
                    ? "Its secure address couldn’t be set up. Your library still works here."
                    : "Check that this Mac is online, then reconnect."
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
        case .ready:
            DesktopStatusCard(
                kind: .ready, title: "Your devices can reach your library",
                message: "Your phone and other computers can use it away from home."
            )
        }
    }
}
