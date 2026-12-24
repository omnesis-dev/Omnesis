// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The list of what can be set on the gateway itself.
@available(iOS 17.0, *)
struct GatewaySettingsHomeView: View {
    @Environment(AppStore.self) private var store

    var body: some View {
        Form {
            Section {
                row(.instructions, "Standing instructions", "text.document")
                row(.connectivity, "Connectivity", "network")
                row(.storage, "Storage", "internaldrive")
                row(.searchIndex, "Search index", "magnifyingglass")
                if store.brainEnabled { row(.sweeps, "Sweeps", "calendar.badge.clock") }
            }
            Section {
                row(.update, "Gateway update", "arrow.down.circle")
                row(.configuration, "Configuration", "slider.horizontal.3")
                row(.statistics, "Installation statistics", "chart.bar")
            }
        }
        .listRowBackground(Theme.bgSecondary)
        .scrollContentBackground(.hidden)
        .background(Theme.bgPrimary)
        .navigationTitle("Gateway settings")
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(true)
        .toolbar { ToolbarItem(placement: .topBarLeading) { SettingsBackButton() } }
    }

    private func row(_ page: GatewaySettingsPage, _ title: LocalizedStringKey, _ symbol: String) -> some View {
        NavigationLink(value: SettingsDestination.gateway(page)) { Label(title, systemImage: symbol) }
            .listRowBackground(Theme.bgSecondary)
            .accessibilityIdentifier("gateway-settings-\(page.rawValue)")
    }
}

/// The row in Settings that opens the list.
@available(iOS 17.0, *)
struct GatewaySettingsLink: View {
    var body: some View {
        NavigationLink(value: SettingsDestination.gateway(.hub)) {
            Label("Gateway settings", systemImage: "server.rack")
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
