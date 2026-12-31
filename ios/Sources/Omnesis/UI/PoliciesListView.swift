// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Every privacy policy the gateway holds, as Settings lists them. A row is
/// one family — its name and what uses it — and opens that family. Retired families are left out:
/// they govern nothing and are kept only as history.
///
/// Which family is the default is what the access overview reports. It is
/// asked alongside the catalogue and never waited on: a refresh that cannot
/// ask keeps the marker it had, and a list that was never told marks nothing.
@available(iOS 17.0, *)
struct PoliciesListView: View {
    @Environment(AppStore.self) private var store

    @State private var families: [PrivacyPolicyFamilySummary]?
    @State private var defaultFamilyId: String?
    /// Who may read what, once it could be read: it says what uses each policy.
    @State private var overview: AccessOverview?
    @State private var loading = true
    @State private var loadError: Error?
    @State private var loadGeneration = 0
    @State private var creating = false
    @State private var created: CreatedPolicy?

    private let isPreview: Bool
    private let previewEditing: PrivacyPolicyEditability?

    /// A policy just made, which opens as soon as its sheet closes.
    private struct CreatedPolicy: Hashable {
        let familyId: String
        let name: String
    }

    init() {
        self.isPreview = false
        self.previewEditing = nil
    }

    #if DEBUG
    init(
        previewFamilies: [PrivacyPolicyFamilySummary]?,
        previewDefaultFamilyId: String? = nil,
        previewOverview: AccessOverview? = nil,
        previewLoading: Bool = false,
        previewLoadError: Error? = nil,
        previewEditing: PrivacyPolicyEditability = .allowed
    ) {
        self._families = State(initialValue: previewFamilies)
        self._defaultFamilyId = State(initialValue: previewDefaultFamilyId)
        self._overview = State(initialValue: previewOverview)
        self._loading = State(initialValue: previewLoading)
        self._loadError = State(initialValue: previewLoadError)
        self.isPreview = true
        self.previewEditing = previewEditing
    }
    #endif

    var body: some View {
        Form {
            Section {
                PageHeader(
                    title: "",
                    detail: String(localized: "A policy is the text an answer is judged against before it leaves Omnesis.")
                )
            }
            if editing == .needsUpdate { PrivacyPolicyUpdateNote() }
            if let loadError, families != nil {
                PrivacyRefreshFailureSection(error: loadError)
            }
            content
        }
        .groupedPage()
        .navigationTitle("Policies")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task {
            guard !isPreview else { return }
            await load()
        }
        .rereadsWhileShown(enabled: !isPreview && families != nil) { await load(quiet: true) }
        .onDisappear { loadGeneration += 1 }
        .toolbar {
            if editing == .allowed {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { creating = true } label: { Image(systemName: "plus") }
                        .accessibilityLabel(String(localized: "New policy"))
                }
            }
        }
        .sheet(isPresented: $creating) {
            PrivacyPolicyCreateSheet { document, name in
                creating = false
                if let familyId = document.familyId {
                    created = CreatedPolicy(familyId: familyId, name: document.familyName ?? name)
                } else {
                    Task { await load() }
                }
            }
            .omnesisColorScheme()
        }
        .navigationDestination(item: $created) { PrivacyPolicyScreen(familyId: $0.familyId, name: $0.name) }
    }

    private var editing: PrivacyPolicyEditability {
        previewEditing ?? store.privacyPolicyEditability
    }

    @ViewBuilder
    private var content: some View {
        if loading, families == nil {
            LoadingSkeleton(style: .list, label: "Loading policies…").listRowBackground(Color.clear)
        } else if let loadError, families == nil {
            GatewayErrorView(
                context: "load the privacy policies",
                error: loadError,
                onRetry: { Task { await load() } }
            )
            .listRowBackground(Color.clear)
        } else if let families {
            let listed = privacyPolicyFamiliesForListing(families, defaultFamilyId: defaultFamilyId)
            Section {
                if listed.isEmpty {
                    GroupedRow(
                        title: String(localized: "No privacy policy exists yet"),
                        caption: String(localized: "An access level cannot release reviewed answers until one does.")
                    )
                }
                ForEach(listed) { family in
                    NavigationLink(value: SettingsDestination.policy(familyId: family.id, name: family.name)) {
                        PolicyFamilyRow(
                            family: family,
                            isDefault: family.id == defaultFamilyId,
                            access: overview.map { PrivacyPolicyAffectedAccess(overview: $0, familyId: family.id) }
                        )
                    }
                }
            }
            .groupedRows()
        }
    }

    /// A `quiet` read that fails says nothing: the list on screen was read a moment ago.
    private func load(quiet: Bool = false) async {
        loadGeneration += 1
        let generation = loadGeneration
        guard let client = store.privacy else {
            if generation == loadGeneration {
                loading = false
                if !quiet { loadError = URLError(.cannotConnectToHost) }
            }
            return
        }
        loading = true
        defer {
            if generation == loadGeneration { loading = false }
        }
        let access = store.access
        async let asked = access?.overview()
        do {
            let fresh = try await client.listPolicyFamilies()
            let reported = try? await asked
            guard generation == loadGeneration else { return }
            families = fresh
            let advice: PrivacyDefaultPolicyAdvice = reported.map { .reported($0.defaultPolicyFamilyId) } ?? .unavailable
            defaultFamilyId = privacyDefaultPolicyMarker(previous: defaultFamilyId, advice: advice)
            overview = reported ?? overview
            loadError = nil
        } catch {
            if generation == loadGeneration, !quiet {
                loadError = privacyRefreshFailure(previous: loadError, caught: error)
            }
        }
    }
}

/// One family in the list: its name, whether it is the default, and what uses it.
@available(iOS 17.0, *)
struct PolicyFamilyRow: View {
    let family: PrivacyPolicyFamilySummary
    let isDefault: Bool
    /// Nil while the access overview could not be read.
    var access: PrivacyPolicyAffectedAccess?

    var body: some View {
        let use = privacyPolicyUse(family, access: access)
        GroupedRow(
            title: privacyPolicyDisplayName(family.name),
            caption: isDefault ? String(localized: "Default policy") + " · " + use : use
        )
    }
}

#if DEBUG
#Preview("Policies — several, default first") {
    NavigationStack {
        PoliciesListView(
            previewFamilies: PreviewMocks.privacyPolicyFamilies,
            previewDefaultFamilyId: PreviewMocks.privacyDefaultPolicyFamilyId
        )
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}

#Preview("Policies — a gateway without editing") {
    NavigationStack {
        PoliciesListView(previewFamilies: PreviewMocks.privacyPolicyFamilies, previewEditing: .needsUpdate)
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}

#Preview("Policies — default unknown") {
    NavigationStack {
        PoliciesListView(previewFamilies: PreviewMocks.privacyPolicyFamilies)
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}

#Preview("Policies — one family") {
    NavigationStack {
        PoliciesListView(
            previewFamilies: PreviewMocks.privacyPolicyFamilySingle,
            previewDefaultFamilyId: PreviewMocks.privacyDefaultPolicyFamilyId
        )
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}

#Preview("Policies — a very long name") {
    NavigationStack {
        PoliciesListView(
            previewFamilies: PreviewMocks.privacyPolicyFamiliesLongName,
            previewDefaultFamilyId: PreviewMocks.privacyDefaultPolicyFamilyId
        )
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}

#Preview("Policies — none yet") {
    NavigationStack {
        PoliciesListView(previewFamilies: [])
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}

#Preview("Policies — loading") {
    NavigationStack {
        PoliciesListView(previewFamilies: nil, previewLoading: true)
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}

#Preview("Policies — error") {
    NavigationStack {
        PoliciesListView(previewFamilies: nil, previewLoadError: URLError(.cannotConnectToHost))
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}

#Preview("Policies — refresh failed, list kept") {
    NavigationStack {
        PoliciesListView(
            previewFamilies: PreviewMocks.privacyPolicyFamilies,
            previewDefaultFamilyId: PreviewMocks.privacyDefaultPolicyFamilyId,
            previewLoadError: URLError(.cannotConnectToHost)
        )
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}
#endif

#endif
