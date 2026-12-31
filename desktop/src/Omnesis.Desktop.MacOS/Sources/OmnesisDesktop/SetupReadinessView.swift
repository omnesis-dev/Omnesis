// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import SwiftUI

/// Everything this Mac needs, one row each, on one surface. Rows that are fine say so in a few words;
/// a row that needs the person adds one sentence and one action. Nothing here asks to check again:
/// each requirement is watched and the rows follow it.
struct DesktopSetupReadinessView: View {
    @Environment(DesktopStore.self) private var store

    var body: some View {
        DesktopRowGroup {
            library
            if let block = store.backgroundStartupBlock {
                DesktopRowSeparator()
                background(block)
            }
            DesktopRowSeparator()
            DesktopStartupPrerequisiteView()
            if store.state.mode == "home" {
                DesktopRowSeparator()
                DesktopMacServerPrerequisite(flow: store.serverPower, primaryAction: DesktopSetupRepair.first(in: store) == .power)
                DesktopRowSeparator()
                DesktopHomeServicePrerequisites(separated: true)
            }
            // What it collects is not known until the library answers, which the first row says.
            if !store.awaitsOtherComputer {
                DesktopRowSeparator()
                collection
            }
        }
        .accessibilityIdentifier("setup-readiness")
    }

    @ViewBuilder private var library: some View {
        if store.awaitsOtherComputer {
            DesktopChecklistRow(
                kind: .attention, title: DesktopSetupRepair.outOfReach(store),
                detail: "Make sure it’s on, awake and online. Omnesis keeps trying."
            )
            .accessibilityIdentifier("setup-out-of-reach")
        } else if store.state.canOpenLibrary, store.state.encrypted == true, store.installationIdentityReady, store.nativeOwnerReady {
            DesktopChecklistRow(kind: .ready, title: "Library connected and protected")
        } else {
            DesktopChecklistRow(kind: .working, title: "Checking your library…")
        }
    }

    private func background(_ block: DesktopBackgroundObserver.StartupBlock) -> some View {
        let recovery = block == .ownerMismatch || block == .originRequired
        return DesktopChecklistRow(
            kind: .attention,
            title: recovery ? store.update?.heldTitle ?? "Omnesis is finishing an update" : "Omnesis can’t run in the background",
            detail: recovery ? store.update?.heldDetail ?? "Review it to resume collecting. Your library is safe."
                : "Collecting is paused. Your library is safe."
        ) {
            let primary = DesktopSetupRepair.first(in: store) == .background
            if recovery, let action = DesktopUpdateAction(store.update) {
                DesktopUpdateButton(action: action)
            } else if recovery, store.update?.phase == .applicationOlder {
                DesktopGetOmnesisButton()
            } else if recovery {
                Button("Review") { store.openSettings("updates") }
                    .buttonStyle(DesktopButtonStyle(primary: primary))
                    .accessibilityIdentifier("background-review-recovery")
            } else {
                Button("Try Again") { store.start() }.buttonStyle(DesktopButtonStyle(primary: primary)).disabled(store.busy)
                    .accessibilityIdentifier("background-retry-connection")
            }
        }
    }

    /// The sources this Mac collects: their permissions, then their connections.
    @ViewBuilder private var collection: some View {
        if store.sourceMetadataFailure != nil {
            connectionFailure
        } else if store.state.usesLibraryOnly {
            DesktopChecklistRow(kind: .off, title: "This Mac doesn’t collect", detail: "Your other computers collect for your library.")
        } else if store.collectorRefused {
            DesktopChecklistRow(
                kind: .attention, title: "This Mac needs to reconnect",
                detail: store.localCollectionSources.isEmpty
                    ? "Your library no longer accepts what it collects."
                    : "Its sources stay as they are until it does."
            ) {
                Button("Reconnect…") { store.openCollecting() }
                    .buttonStyle(DesktopButtonStyle(primary: DesktopSetupRepair.first(in: store) == .devices))
                    .accessibilityIdentifier("setup-reconnect-collector")
            }
        } else if store.awaitingCollectorIdentity, store.collectorPairingDelayed, store.sourcesLoaded {
            DesktopChecklistRow(
                kind: .attention, title: "This Mac needs to reconnect",
                detail: "Your library is open. Omnesis keeps trying to connect this Mac for collection."
            ) {
                Button("Check Again") { store.command("status") }
                    .buttonStyle(DesktopButtonStyle(primary: DesktopSetupRepair.first(in: store) == .devices))
                    .disabled(store.busy)
                    .accessibilityIdentifier("setup-check-collector")
            }
        } else if store.awaitingCollectorIdentity {
            DesktopChecklistRow(kind: .working, title: "Connecting this Mac to collect…")
        } else if !store.sourcesLoaded {
            DesktopChecklistRow(kind: .working, title: "Checking your sources…")
        } else if store.localCollectionSources.isEmpty {
            DesktopChecklistRow(kind: .ready, title: "No permissions needed yet")
        } else {
            if store.sourceAccessReady {
                DesktopChecklistRow(kind: .ready, title: "Permissions granted")
            } else if accessDenied {
                DesktopChecklistRow(kind: .attention, title: "Omnesis needs your permission", detail: "Some sources can’t be read on this Mac.") {
                    Button("Give Access") { store.accessFocus = nil
                        store.presentAccess = true
                    }.buttonStyle(DesktopButtonStyle(primary: DesktopSetupRepair.first(in: store) == .access))
                        .accessibilityIdentifier("setup-collection-access")
                }
            } else {
                DesktopChecklistRow(kind: .working, title: "Checking permissions…")
            }
            DesktopRowSeparator()
            if store.sourceCheckFailed {
                connectionFailure
            } else if store.sourceConnectionsReady, store.localCollectionIdentityReady {
                DesktopChecklistRow(kind: .ready, title: "Sources connected")
            } else if store.collectionHealth.loaded, store.collectionHealth.failure == nil,
                      store.sourceConnections == .needsAction || !store.localCollectionIdentityReady {
                DesktopChecklistRow(kind: .attention, title: store.localCollectionIdentityReady ? "A source needs you" :
                    "This Mac needs to reconnect") {
                    if store.localCollectionIdentityReady {
                        Button("Open Sources") { store.destination = .sources }
                            .buttonStyle(DesktopButtonStyle(primary: DesktopSetupRepair.first(in: store) == .sources))
                    } else {
                        Button("Open Devices") { store.destination = .devices }
                            .buttonStyle(DesktopButtonStyle(primary: DesktopSetupRepair.first(in: store) == .devices))
                    }
                }
            } else {
                DesktopChecklistRow(kind: .working, title: "Checking your sources…")
            }
        }
    }

    private var connectionFailure: some View {
        DesktopChecklistRow(
            kind: .attention, title: "Couldn’t check your sources",
            detail: "Check your connection to the library. Omnesis will retry automatically."
        ) {
            Button("Open Sources") { store.destination = .sources }
                .buttonStyle(DesktopButtonStyle(primary: DesktopSetupRepair.first(in: store) == .sources))
                .accessibilityIdentifier("setup-source-connection")
        }
    }

    private var accessDenied: Bool {
        store.collectionAccess.flows.values.contains {
            $0.memberAccessProblem || $0.unresolvedDenial || [.denied, .unavailable, .unsupported].contains($0.shownState)
        }
    }
}
