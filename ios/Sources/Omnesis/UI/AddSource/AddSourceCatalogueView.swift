// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Every source the connected computers can collect, to add or join one.
struct AddSourceCatalogueView: View {
    /// Leaves for the list of sources.
    let onDone: () -> Void
    @Environment(AppStore.self) private var store
    @State private var catalogue: SourceCatalogue?
    @State private var error: Error?
    @State private var filter = ""
    @State private var picked: String?
    @State private var showsPairing = false

    var body: some View {
        content
            .background(Theme.bgPrimary.ignoresSafeArea())
            .navigationTitle(AddSourceCopy.title)
            .navigationBarTitleDisplayMode(.inline)
            .task { await load() }
            .sheet(isPresented: $showsPairing, onDismiss: { Task { await load() } }, content: { PairDeviceView() })
            .navigationDestination(item: $picked) { id in
                if let catalogue, let gateway = store.admin, let offer = catalogue.offers.first(where: { $0.id == id }) {
                    AddSourceFlowView(
                        flow: AddSourceFlow(offer: offer, catalogue: catalogue, gateway: gateway) {
                            Task { await store.refreshSources() }
                        },
                        onDone: onDone
                    )
                }
            }
    }

    @ViewBuilder
    private var content: some View {
        if let catalogue {
            AddSourceCatalogueList(
                catalogue: catalogue,
                filter: $filter,
                phoneSources: store.pairing.map { pairing in
                    { store.phoneSetup.presentFromSettings(deviceId: pairing.deviceId) }
                },
                onConnect: { showsPairing = true },
                onPick: { picked = $0 }
            )
            .refreshable { await load() }
        } else if let error {
            GatewayErrorView(context: "load sources", error: error) { Task { await load() } }
        } else {
            LoadingSkeleton(style: .list).page
        }
    }

    private func load() async {
        guard let gateway = store.admin else { return }
        async let sources = try? gateway.listedSources()
        async let devices = try? gateway.hostDevices()
        do {
            let offers = try await gateway.sourceOffers()
            catalogue = await SourceCatalogue(offers: offers, sources: sources ?? [], devices: devices ?? [])
            error = nil
        } catch {
            if !Task.isCancelled, catalogue == nil { self.error = error }
        }
    }
}

/// The catalogue once it is loaded.
struct AddSourceCatalogueList: View {
    let catalogue: SourceCatalogue
    @Binding var filter: String
    /// Opens the setup of what this phone collects by itself.
    let phoneSources: (() -> Void)?
    /// Opens the pairing of a computer.
    let onConnect: () -> Void
    let onPick: (String) -> Void

    var body: some View {
        let tiles = catalogue.tiles(matching: filter)
        Form {
            if let phoneSources {
                Section {
                    Button(action: phoneSources) {
                        opening {
                            GroupedRow(
                                title: AddSourceCopy.phoneSourcesTitle, caption: AddSourceCopy.phoneSourcesBody, symbol: "iphone"
                            )
                        }
                    }
                }
                .groupedRows()
            }
            if catalogue.offers.isEmpty {
                Section {
                    GroupedRow(
                        title: AddSourceCopy.noCollectorTitle, caption: AddSourceCopy.noCollectorBody, symbol: "desktopcomputer"
                    )
                    .hairlineFromEdge()
                    GroupedActionRow(title: AddSourceCopy.connectComputer, action: onConnect)
                }
                .groupedRows()
            } else if tiles.isEmpty {
                Section { Text(AddSourceCopy.noMatch(filter)).foregroundStyle(Theme.textSecondary) }.groupedRows()
            } else {
                Section { ForEach(tiles) { tile in row(tile) } } header: {
                    if phoneSources != nil { Text(AddSourceCopy.moreSources) }
                }
                .textCase(nil)
                .groupedRows()
            }
        }
        .groupedPage()
        .searchable(
            text: $filter, placement: .navigationBarDrawer(displayMode: .always), prompt: Text(verbatim: AddSourceCopy.filter)
        )
        .autocorrectionDisabled()
        .textInputAutocapitalization(.never)
    }

    private func row(_ tile: SourceCatalogue.Tile) -> some View {
        Button { onPick(tile.id) } label: {
            opening(!tile.state.isConfigured) {
                Label {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(tile.offer.name)
                            .foregroundStyle(tile.state.isConfigured ? Theme.textSecondary : Theme.textPrimary)
                        if !tile.offer.summary.isEmpty {
                            Text(tile.offer.summary).font(.footnote).foregroundStyle(Theme.textSecondary)
                        }
                        if let state = [tile.offer.experimental ? AddSourceCopy.experimental : nil, tile.state.label]
                            .compactMap({ $0 }).joined(separator: " · ").nonEmpty {
                            Text(state).font(.footnote).foregroundStyle(Theme.textMuted)
                        }
                    }
                    .fixedSize(horizontal: false, vertical: true)
                } icon: {
                    SourceOfferIcon(offer: tile.offer)
                }
            }
        }
        .disabled(tile.state.isConfigured)
    }

    /// A row's content, with a chevron when a page opens and a checkmark when there is nothing left to add.
    private func opening(_ opens: Bool = true, @ViewBuilder _ content: () -> some View) -> some View {
        HStack(spacing: Theme.Spacing.md) {
            content().frame(maxWidth: .infinity, alignment: .leading)
            Image(systemName: opens ? "chevron.right" : "checkmark")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(opens ? Color(.tertiaryLabel) : Theme.textMuted)
                .accessibilityHidden(true)
        }
        .multilineTextAlignment(.leading)
        .contentShape(.rect)
    }
}

/// A source's icon as its descriptor carries it, or the one the gateway keeps.
struct SourceOfferIcon: View {
    let offer: SourceOffer
    var size: CGFloat = 28
    @Environment(AppStore.self) private var store

    var body: some View {
        SourceIconView(sourceId: offer.id, store: store, size: size, art: offer.icon?.url ?? offer.icon?.imageDataUri)
            .accessibilityHidden(true)
    }
}

extension String {
    fileprivate var nonEmpty: String? {
        isEmpty ? nil : self
    }
}
#endif
