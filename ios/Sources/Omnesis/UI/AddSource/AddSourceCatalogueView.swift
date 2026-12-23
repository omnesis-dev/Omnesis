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

    var body: some View {
        content
            .background(Theme.bgPrimary.ignoresSafeArea())
            .navigationTitle(AddSourceCopy.title)
            .navigationBarTitleDisplayMode(.inline)
            .task { await load() }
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
                }
            ) { picked = $0 }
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
    let onPick: (String) -> Void

    var body: some View {
        let tiles = catalogue.tiles(matching: filter)
        List {
            if catalogue.offers.isEmpty {
                AddSourceNote(tone: .info, title: AddSourceCopy.noCollectorTitle, text: AddSourceCopy.noCollectorBody)
                    .plainRow()
            } else if tiles.isEmpty {
                AddSourceLead(text: AddSourceCopy.noMatch(filter)).plainRow()
            } else {
                Section {
                    ForEach(tiles) { tile in row(tile) }
                }
                .listRowBackground(Theme.bgPrimary)
            }
            if let phoneSources, filter.trimmed.isEmpty {
                Section { phoneRow(phoneSources) }.listRowBackground(Theme.bgPrimary)
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .searchable(
            text: $filter, placement: .navigationBarDrawer(displayMode: .always), prompt: Text(verbatim: AddSourceCopy.filter)
        )
        .autocorrectionDisabled()
        .textInputAutocapitalization(.never)
    }

    private func row(_ tile: SourceCatalogue.Tile) -> some View {
        Button { onPick(tile.id) } label: {
            HStack(alignment: .top, spacing: Theme.Spacing.md) {
                SourceOfferIcon(offer: tile.offer)
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: Theme.Spacing.sm) {
                        Text(tile.offer.name).font(.body.weight(.medium)).foregroundStyle(Theme.textPrimary)
                        if tile.offer.experimental {
                            OmnesisPill(text: AddSourceCopy.experimental, colors: Theme.PillColor.neutralPill)
                        }
                    }
                    if !tile.offer.summary.isEmpty {
                        Text(tile.offer.summary)
                            .font(.footnote)
                            .foregroundStyle(Theme.textSecondary)
                            .lineLimit(2)
                    }
                    if let label = tile.state.label {
                        Text(label.localizedCapitalizedFirst)
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(tile.state.isConfigured ? Theme.textMuted : Theme.accent)
                    }
                }
                Spacer(minLength: 0)
                Image(systemName: tile.state.isConfigured ? "checkmark" : "chevron.right")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.textMuted)
                    .accessibilityHidden(true)
                    .padding(.top, 4)
            }
            .multilineTextAlignment(.leading)
            .padding(.vertical, 4)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(tile.state.isConfigured)
    }

    private func phoneRow(_ open: @escaping () -> Void) -> some View {
        Button(action: open) {
            HStack(spacing: Theme.Spacing.md) {
                Image(systemName: "iphone").font(.title3).foregroundStyle(Theme.accent).frame(width: 28)
                VStack(alignment: .leading, spacing: 3) {
                    Text(AddSourceCopy.phoneSourcesTitle).font(.body.weight(.medium)).foregroundStyle(Theme.textPrimary)
                    Text(AddSourceCopy.phoneSourcesBody).font(.footnote).foregroundStyle(Theme.textSecondary)
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Theme.textMuted)
            }
            .multilineTextAlignment(.leading)
            .padding(.vertical, 4)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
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

extension View {
    fileprivate func plainRow() -> some View {
        listRowBackground(Theme.bgPrimary).listRowSeparator(.hidden)
    }
}
#endif
