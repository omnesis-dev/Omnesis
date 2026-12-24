// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The list of what can be set on the gateway itself.
@available(iOS 17.0, *)
struct GatewaySettingsHomeView: View {
    @Environment(AppStore.self) private var store

    var body: some View {
        let notices = store.gatewayNotices
        Form {
            Section {
                row(.instructions, String(localized: "Standing instructions"), "text.document")
                row(.connectivity, String(localized: "Connectivity"), "network")
                row(
                    .storage,
                    String(localized: "Storage"),
                    "internaldrive",
                    notice: notices.storageText,
                    color: notices.storage == .blocked ? Theme.danger : Theme.warning
                )
                row(.searchIndex, String(localized: "Search index"), "magnifyingglass")
                if store.brainEnabled { row(.sweeps, String(localized: "Sweeps"), "calendar.badge.clock") }
            }
            .groupedRows()
            Section {
                row(
                    .update,
                    String(localized: "Gateway update"),
                    "arrow.down.circle",
                    notice: notices.updateText,
                    color: Theme.accent
                )
                row(.statistics, String(localized: "Installation statistics"), "chart.bar")
                row(
                    .configuration,
                    String(localized: "Advanced configuration"),
                    "slider.horizontal.3",
                    notice: String(localized: "Every setting that has no page of its own")
                )
            }
            .groupedRows()
        }
        .groupedPage()
        .navigationTitle("Gateway settings")
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(true)
        .toolbar { ToolbarItem(placement: .topBarLeading) { SettingsBackButton() } }
        .task { await store.refreshGatewayStats() }
    }

    private func row(
        _ page: GatewaySettingsPage,
        _ title: String,
        _ symbol: String,
        notice: String? = nil,
        color: Color = Theme.textSecondary
    )
        -> some View {
        NavigationLink(value: SettingsDestination.gateway(page)) {
            GroupedRow(title: title, caption: notice, symbol: symbol, captionColor: color)
        }
        .accessibilityIdentifier("gateway-settings-\(page.rawValue)")
    }
}

/// What waits on the gateway's own settings pages, so the rows that lead there can say so.
struct GatewayNotices: Equatable {
    enum Storage { case normal, warning, blocked }

    var storage = Storage.normal
    /// The version the gateway can be updated to.
    var update: String?

    /// In one line; storage first, because it stops the sync.
    var text: String? {
        storageText.map { String(localized: "Storage") + ": " + $0 } ?? updateText
    }

    var updateText: String? {
        update.map { String(localized: "\($0) available") }
    }

    var storageText: String? {
        switch storage {
        case .normal: nil
        case .warning: String(localized: "Almost full")
        case .blocked: String(localized: "Full, sync is paused")
        }
    }
}

extension GatewayNotices {
    init(_ status: StatusSnapshot?) {
        storage = switch status?.storagePressure?.state {
        case "blocked": .blocked
        case "warning": .warning
        default: .normal
        }
        update = status?.release.flatMap { $0.updateAvailable == true ? $0.latestVersion : nil }
    }
}

@available(iOS 17.0, *)
extension AppStore {
    var gatewayNotices: GatewayNotices {
        GatewayNotices(statusSnapshot)
    }
}

/// The row in Settings that opens the list.
@available(iOS 17.0, *)
struct GatewaySettingsLink: View {
    var notices = GatewayNotices()

    var body: some View {
        NavigationLink(value: SettingsDestination.gateway(.hub)) {
            GroupedRow(
                title: String(localized: "Gateway settings"),
                caption: notices.text,
                symbol: "server.rack",
                captionColor: notices.storage == .normal ? Theme.accent : Theme.warning
            )
        }
    }
}

/// The Settings destinations about the gateway itself: its Omnesis account, or one of its settings.
@available(iOS 17.0, *)
struct GatewayDestinationView: View {
    let destination: SettingsDestination
    let account: OmnesisAccountModel
    @Environment(AppStore.self) private var store

    var body: some View {
        if case .gateway(let page) = destination {
            GatewaySettingsPageView(page: page)
        } else {
            OmnesisAccountView(model: account, client: store.admin, phoneAddress: store.pairing?.url)
        }
    }
}

/// Opens one of the gateway settings screens.
@available(iOS 17.0, *)
struct GatewaySettingsPageView: View {
    let page: GatewaySettingsPage

    var body: some View {
        switch page {
        case .hub: GatewaySettingsHomeView()
        case .instructions: StandingInstructionsView()
        case .storage: StorageSettingsView()
        case .connectivity: ConnectivityView()
        case .sweeps: SweepsView()
        case .searchIndex: SearchIndexView()
        case .update: HostUpdateView()
        case .configuration: ConfigurationView()
        case .statistics: InstallationStatisticsView()
        }
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("Gateway settings") {
    NavigationStack { GatewaySettingsHomeView() }
        .environment(AppStore.preview(statusSnapshot: PreviewMocks.statusSnapshot))
}
#endif
#endif
