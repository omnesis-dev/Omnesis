// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Whether the gateway shares its once-a-day installation statistics.
@available(iOS 17.0, *)
struct InstallationStatisticsView: View {
    @Environment(AppStore.self) private var store
    @State private var resource: GatewaySettingsResource<InstallationStatistics>

    init(resource: GatewaySettingsResource<InstallationStatistics>? = nil) {
        _resource = State(initialValue: resource ?? .init())
    }

    var body: some View {
        GatewaySettingsScaffold(
            title: "Installation statistics",
            context: "load the statistics setting",
            resource: resource,
            read: { try await $0.installationStatistics() },
            content: sections
        )
    }

    private func sections(_ value: InstallationStatistics) -> some View {
        Section {
            Toggle("Share installation statistics", isOn: Binding(
                get: { value.configuredEnabled ?? value.enabled },
                set: { enabled in
                    Task {
                        guard let admin = store.admin else { return }
                        await resource.perform("statistics") { try await admin.setInstallationStatistics(enabled: enabled) }
                    }
                }
            ))
            .tint(Theme.accent)
            .disabled(resource.busy != nil || value.forcedDisabled == true)
            if value.forcedDisabled == true {
                GatewaySettingsNote(text: String(localized: "The gateway's environment turns this off, whatever is chosen here."))
            }
            if let link = URL(string: "https://github.com/omnesis-dev/Omnesis/blob/main/TELEMETRY.md") {
                Link("Read about telemetry", destination: link)
            }
        } footer: {
            VStack(alignment: .leading, spacing: 8) {
                Text(String(localized: """
                Once a day, your gateway shares its version, Git commit, operating system, CPU architecture, \
                installation method and a randomly derived identifier that changes every month.
                """))
                Text(String(localized: """
                Your personal data, connected accounts, indexed content and conversations are never included. IP \
                addresses are not retained for analytics.
                """))
            }
        }
        .listRowBackground(Theme.bgSecondary)
    }
}

/// How far the search index is, and rebuilding it.
@available(iOS 17.0, *)
struct SearchIndexView: View {
    @Environment(AppStore.self) private var store
    @State private var resource: GatewaySettingsResource<SearchIndexStatus>
    @State private var immediate = false
    @State private var confirming = false
    @State private var started = false

    init(resource: GatewaySettingsResource<SearchIndexStatus>? = nil) {
        _resource = State(initialValue: resource ?? .init())
    }

    var body: some View {
        GatewaySettingsScaffold(
            title: "Search index",
            context: "load the search index",
            resource: resource,
            interval: { _ in .seconds(5) },
            read: { try await $0.searchIndex() },
            content: sections
        )
        .confirmationDialog("Rebuild the search index?", isPresented: $confirming, titleVisibility: .visible) {
            Button("Rebuild", role: immediate ? .destructive : nil) { rebuild() }
        } message: {
            Text(immediate
                ? "Search by meaning stops now, and only keyword search works until the rebuild finishes."
                : "Every document is read again by the embedding model. Search keeps working meanwhile.")
        }
    }

    @ViewBuilder
    private func sections(_ value: SearchIndexStatus) -> some View {
        Section {
            LabeledContent("Status", value: state(value))
            if let done = value.completion {
                VStack(alignment: .leading, spacing: 6) {
                    ProgressView(value: done)
                    Text(done.formatted(.percent.precision(.fractionLength(0))))
                        .font(.footnote).foregroundStyle(Theme.textSecondary)
                }
            }
            if let count = value.totalGatewayDocs { LabeledContent("Documents", value: count.formatted()) }
            if let count = value.totalIndexed { LabeledContent("Indexed", value: count.formatted()) }
            if let count = value.totalIndexErrors, count > 0 { LabeledContent("Errors", value: count.formatted()) }
            if let model = value.model?.name { LabeledContent("Embedding model", value: model) }
        }
        .listRowBackground(Theme.bgSecondary)
        if let building = value.indexVersions?.building {
            Section("New index") {
                if let percent = building.percent {
                    ProgressView(value: min(max(percent / 100, 0), 1))
                }
                if let built = building.docsBuilt, let total = building.docsTotal {
                    LabeledContent("Documents", value: String(localized: "\(built.formatted()) of \(total.formatted())"))
                }
                if let model = building.embedModel { LabeledContent("Embedding model", value: model) }
            }
            .listRowBackground(Theme.bgSecondary)
        }
        Section {
            Picker("How to switch", selection: $immediate) {
                Text(String(localized: "Graceful (recommended)")).tag(false)
                Text(String(localized: "Hard cutover")).tag(true)
            }
            .pickerStyle(.inline)
            .labelsHidden()
            Button("Rebuild the search index") { confirming = true }
                .disabled(resource.busy != nil || value.enabled == false)
            if started {
                GatewaySettingsNote(
                    text: String(localized: "The rebuild started."), symbol: "checkmark.circle.fill", tint: Theme.success
                )
            }
        } header: {
            Text(String(localized: "How to switch"))
        } footer: {
            Text(String(localized: """
            Graceful: search stays live on the current model and switches automatically when the new index is \
            ready. A hard cutover stops the current model immediately and drops to keyword-only search until the \
            rebuild finishes.
            """))
        }
        .listRowBackground(Theme.bgSecondary)
    }

    private func state(_ value: SearchIndexStatus) -> String {
        switch value.state {
        case "running" where (value.completion ?? 1) < 1: String(localized: "Indexing")
        case "running": String(localized: "Up to date")
        case "spawning": String(localized: "Starting…")
        case "model-missing": String(localized: "Embedding model missing")
        case "disabled": String(localized: "Indexer disabled")
        default: value.enabled == false ? String(localized: "Indexer disabled") : (value.state ?? "–")
        }
    }

    private func rebuild() {
        guard let admin = store.admin else { return }
        started = false
        let immediate = immediate
        Task {
            started = await resource.perform("rebuild") {
                try await admin.rebuildSearchIndex(immediate: immediate)
                return nil
            }
        }
    }
}
#endif
