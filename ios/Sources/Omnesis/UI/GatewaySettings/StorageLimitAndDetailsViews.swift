// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The owner's own limit on what Omnesis may take.
@available(iOS 17.0, *)
struct StorageLimitView: View {
    let resource: GatewaySettingsResource<StorageSnapshot>
    @Environment(AppStore.self) private var store
    @State private var limit: String
    @FocusState private var editing: Bool

    init(resource: GatewaySettingsResource<StorageSnapshot>, limit: String? = nil) {
        self.resource = resource
        _limit = State(initialValue: limit ?? StorageSnapshot.limitText(resource.value?.policy?.maxBytes))
    }

    private var cleared: Bool {
        limit.trimmingCharacters(in: .whitespaces).isEmpty
    }

    private var bytes: Int64? {
        cleared ? nil : StorageSnapshot.limitBytes(limit)
    }

    private var changed: Bool {
        limit != StorageSnapshot.limitText(resource.value?.policy?.maxBytes)
    }

    var body: some View {
        Form {
            if let failure = resource.failure { GatewaySettingsFailureRow(error: failure) }
            Section {
                LabeledContent("Limit in GB") {
                    TextField("None", text: $limit)
                        .keyboardType(.decimalPad)
                        .multilineTextAlignment(.trailing)
                        .focused($editing)
                }
                .joinedBelow(!cleared && bytes == nil)
                if !cleared, bytes == nil {
                    GatewaySettingsNote(text: String(localized: "Enter a size above zero, or clear the field."), tint: Theme.danger)
                        .joinedAbove()
                }
            } footer: {
                Text(String(localized: "Sync pauses at the limit.") + " "
                    + String(localized: "Clear the field to have no limit of your own."))
            }
            .groupedRows()
        }
        .groupedPage()
        .navigationTitle("Storage limit")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button(resource.busy == "limit" ? "Saving…" : "Save") { save() }
                    .disabled(resource.busy != nil || !changed || (!cleared && bytes == nil))
            }
        }
    }

    private func save() {
        guard let admin = store.admin else { return }
        let bytes = bytes
        editing = false
        Task {
            await resource.perform("limit") { try await admin.setStorageLimit(bytes) }
        }
    }
}

/// What each part of the gateway's data takes, and what the sizes do and do not count.
@available(iOS 17.0, *)
struct StorageMeasurementView: View {
    let resource: GatewaySettingsResource<StorageSnapshot>
    @Environment(AppStore.self) private var store

    var body: some View {
        let measuring = resource.value?.accounting?.refreshing == true
        Form {
            if let failure = resource.failure { GatewaySettingsFailureRow(error: failure) }
            if let stores = resource.value?.physical?.stores, !stores.isEmpty {
                Section("On disk") {
                    ForEach(stores, id: \.id) { GroupedRow(title: $0.label ?? $0.id, value: gatewayBytes($0.bytes)) }
                }
                .groupedRows()
            }
            Section {
                if measuring {
                    GatewaySettingsWaitingRow(text: String(localized: "Measuring storage…"))
                } else {
                    Button("Measure again") { measure() }.disabled(resource.busy != nil)
                }
                if let error = resource.value?.accounting?.error { GatewaySettingsNote(text: error, tint: Theme.danger) }
            } header: {
                Text(String(localized: "How this is measured"))
            } footer: {
                Text(String(localized: """
                A source’s size is an estimate: its documents, their text and its share of the search index. Space \
                the sources share is not counted under any of them, and the newest changes can take a while to show.
                """))
            }
            .groupedRows()
        }
        .groupedPage()
        .navigationTitle("Storage details")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            // The page this one came from stops reading while it is covered.
            while !Task.isCancelled, !resource.frozen {
                try? await Task.sleep(for: resource.value?.pending == true ? .milliseconds(2500) : .seconds(30))
                guard !Task.isCancelled, let admin = store.admin else { return }
                await resource.load { try await admin.storage() }
            }
        }
    }

    private func measure() {
        guard let admin = store.admin else { return }
        Task { await resource.perform("measure") { try await admin.measureStorage() } }
    }
}
#endif
