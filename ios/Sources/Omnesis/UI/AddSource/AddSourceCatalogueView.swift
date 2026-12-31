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
    @State private var picked: Pick?
    @State private var isLeaving = false
    @State private var showsPairing = false

    /// What a row opens, by how many sources of its type there are.
    private enum Pick: Hashable {
        case setup(String), source(String), accounts(String), devices

        init(_ tile: SourceCatalogue.Tile) {
            self = switch tile.sources.count {
            case 0: .setup(tile.id)
            case 1: .source(tile.sources[0].id)
            default: .accounts(tile.id)
            }
        }
    }

    var body: some View {
        content
            .background(Theme.bgPrimary.ignoresSafeArea())
            .navigationTitle(AddSourceCopy.title)
            .navigationBarTitleDisplayMode(.inline)
            // SwiftUI can cancel this while the page stays or comes back, without starting it again. The load
            // runs on its own, so that it still ends in the catalogue or an error.
            .task(id: store.admin == nil) { await Task { await load() }.value }
            .task(id: hasNoComputer) {
                await ComputerWatch.run(while: { hasNoComputer }, look: { await load() })
            }
            .onAppear { if isLeaving { onDone() } }
            // What a device connected there can collect belongs in the list.
            .onChange(of: picked) { before, now in
                if before == .devices, now == nil { Task { await load() } }
            }
            .sheet(isPresented: $showsPairing, onDismiss: { Task { await load() } }, content: { PairDeviceView() })
            .phoneSetupCover(store.phoneSetup, presentations: [.addSource])
            .navigationDestination(item: $picked) { pick in
                switch pick {
                case .devices: DevicesView()
                case .source(let id): SourceDetailView(sourceId: id)
                case .setup(let type):
                    if let catalogue {
                        SourceSetupView(type: type, catalogue: catalogue, onAddAnother: { picked = nil }, onDone: leave)
                    }
                case .accounts(let type):
                    if let catalogue, let offer = catalogue.offers.first(where: { $0.id == type }) {
                        AddedSourcesView(offer: offer, catalogue: catalogue, onAddAnother: { picked = nil }, onDone: leave)
                    }
                }
            }
    }

    /// Nothing can be read yet, for want of a computer that would.
    private var hasNoComputer: Bool {
        catalogue?.offers.isEmpty == true
    }

    /// The stack keeps a page that is told to go while another lies on top of
    /// it, so what was picked goes first.
    private func leave() {
        isLeaving = true
        picked = nil
    }

    @ViewBuilder
    private var content: some View {
        if let catalogue {
            AddSourceCatalogueList(
                catalogue: catalogue,
                filter: $filter,
                phoneSources: store.pairing.map { pairing in
                    { store.phoneSetup.presentFromAddSource(deviceId: pairing.deviceId) }
                },
                onConnect: { showsPairing = true },
                onDevices: { picked = .devices },
                onPick: { picked = Pick($0) }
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
        do {
            catalogue = try await gateway.catalogue()
            error = nil
        } catch {
            if catalogue == nil { self.error = error }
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
    /// Opens the devices, for a source none of the connected ones has.
    let onDevices: () -> Void
    let onPick: (SourceCatalogue.Tile) -> Void
    @State private var isSearching = false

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
                    .accessibilityIdentifier("addSource.phoneSources")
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
            if !catalogue.offers.isEmpty {
                Section {
                    Button {
                        isSearching = false
                        onDevices()
                    } label: {
                        opening {
                            GroupedRow(
                                title: AddSourceCopy.elsewhereTitle,
                                caption: AddSourceCopy.elsewhereBody,
                                symbol: "laptopcomputer.and.iphone"
                            )
                        }
                    }
                    .accessibilityIdentifier("addSource.devices")
                }
                .groupedRows()
            }
        }
        .groupedPage()
        .searchable(
            text: $filter,
            isPresented: $isSearching,
            placement: .navigationBarDrawer(displayMode: .always),
            prompt: Text(verbatim: AddSourceCopy.filter)
        )
        .autocorrectionDisabled()
        .textInputAutocapitalization(.never)
    }

    private func row(_ tile: SourceCatalogue.Tile) -> some View {
        Button {
            // A search left open is opened again when this page comes back into
            // view, and UIKit aborts the app if the page is then on its way out.
            isSearching = false
            onPick(tile)
        } label: {
            opening {
                Label {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(tile.offer.name).foregroundStyle(Theme.textPrimary)
                        if !tile.offer.summary.isEmpty {
                            Text(tile.offer.summary).font(.footnote).foregroundStyle(Theme.textSecondary)
                        }
                        if let state = [tile.offer.experimental ? AddSourceCopy.experimental : nil, tile.label]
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
    }

    /// A row's content, with the chevron of a row that opens a page.
    private func opening(@ViewBuilder _ content: () -> some View) -> some View {
        HStack(spacing: Theme.Spacing.md) {
            content().frame(maxWidth: .infinity, alignment: .leading)
            Image(systemName: "chevron.right")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Color(.tertiaryLabel))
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
