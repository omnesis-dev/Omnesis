// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The setup of one type of source, wherever it was opened from.
struct SourceSetupView: View {
    let type: String
    let catalogue: SourceCatalogue
    /// On to the whole catalogue; nil where the setup was not opened from it.
    var onAddAnother: (() -> Void)?
    /// Nil to go back to where it was opened from.
    var onDone: (() -> Void)?
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        if let gateway = store.admin, let offer = catalogue.offers.first(where: { $0.id == type }) {
            AddSourceFlowView(
                flow: AddSourceFlow(offer: offer, catalogue: catalogue, gateway: gateway) {
                    Task { await store.refreshSources() }
                },
                onAddAnother: onAddAnother,
                onDone: onDone ?? { dismiss() }
            )
        }
    }
}

/// The sources of one type that has several, each opening its page, and what another setup would add.
struct AddedSourcesView: View {
    let offer: SourceOffer
    let catalogue: SourceCatalogue
    let onAddAnother: () -> Void
    let onDone: () -> Void

    var body: some View {
        Form {
            Section {
                ForEach(catalogue.added(offer)) { source in
                    NavigationLink { SourceDetailView(sourceId: source.id) } label: {
                        GroupedRow(
                            title: ["", "local"].contains(source.accountId) ? offer.name : source.accountId,
                            caption: source.enabled ? catalogue.deviceName(source.deviceId) : AddSourceCopy.paused
                        )
                    }
                }
            } header: {
                Text(AddSourceCopy.accounts)
            }
            .textCase(nil)
            .groupedRows()
            if let next = catalogue.nextSetup(of: offer) {
                Section {
                    NavigationLink {
                        SourceSetupView(type: offer.id, catalogue: catalogue, onAddAnother: onAddAnother, onDone: onDone)
                    } label: {
                        GroupedRow(title: next.label, symbol: "plus")
                    }
                }
                .groupedRows()
            }
        }
        .groupedPage()
        .navigationTitle(offer.name)
        .navigationBarTitleDisplayMode(.inline)
    }
}

#if DEBUG
#Preview("Several accounts") { AddedSourcesPreview() }
#endif
#endif
