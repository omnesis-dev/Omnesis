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
        .groupedRows()
    }
}

/// How far the search index is, and rebuilding it.
@available(iOS 17.0, *)
struct SearchIndexView: View {
    @Environment(AppStore.self) private var store
    @State private var resource: GatewaySettingsResource<SearchIndexStatus>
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
            Button("Keep searching meanwhile") { rebuild(immediate: false) }
            Button("Stop using the current index now", role: .destructive) { rebuild(immediate: true) }
        } message: {
            Text(rebuildExplanation)
        }
    }

    /// What the rebuild costs, then what each of the dialog's two choices does.
    private var rebuildExplanation: String {
        let keep = String(localized: "Keep searching meanwhile")
        let keepEffect = String(localized: "Search uses the current index until the new one is ready. Recommended.")
        let stop = String(localized: "Stop using the current index now")
        let stopEffect = String(localized: "Until the rebuild finishes, only keyword search works.")
        let paragraphs: [String] = [
            String(localized: "Every document is read again, which can take hours."),
            "\(keep): \(keepEffect)",
            "\(stop): \(stopEffect)",
        ]
        return paragraphs.joined(separator: "\n\n")
    }

    @ViewBuilder
    private func sections(_ value: SearchIndexStatus) -> some View {
        Section { SearchIndexHeader(value: value, state: state(value)) }
        Section("Details") {
            if let count = value.totalGatewayDocs { GroupedRow(title: String(localized: "Documents"), value: count.formatted()) }
            if let count = value.totalIndexErrors, count > 0 {
                GroupedRow(
                    title: String(localized: "Not indexed"),
                    caption: String(localized: "Reading these documents failed. Search does not find them by meaning."),
                    value: count.formatted()
                )
            }
            if let model = value.model?.name { GroupedRow(title: String(localized: "Embedding model"), value: model) }
        }
        .groupedRows()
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
            .groupedRows()
        }
        Section {
            Button("Rebuild search index…") { confirming = true }
                .disabled(resource.busy != nil || value.enabled == false)
            if started {
                GatewaySettingsNote(
                    text: String(localized: "The rebuild started."), symbol: "checkmark.circle.fill", tint: Theme.success
                )
            }
        } footer: {
            Text(String(localized: "Only needed when search results look wrong."))
        }
        .groupedRows()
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

    private func rebuild(immediate: Bool) {
        guard let admin = store.admin else { return }
        started = false
        Task {
            started = await resource.perform("rebuild") {
                try await admin.rebuildSearchIndex(immediate: immediate)
                return nil
            }
        }
    }
}

/// How much of the owner's data search can find, large.
@available(iOS 17.0, *)
private struct SearchIndexHeader: View {
    let value: SearchIndexStatus
    let state: String

    var body: some View {
        PageHeader(title: "", detail: documents) {
            VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
                StatusLine(text: state, color: color)
                if let done = value.completion {
                    Text(done.formatted(.percent.precision(.fractionLength(0))))
                        .font(.largeTitle.weight(.semibold))
                        .foregroundStyle(Theme.textPrimary)
                        .accessibilityAddTraits(.isHeader)
                    ProgressView(value: done)
                }
            }
        }
    }

    private var documents: String? {
        guard let indexed = value.totalIndexed, let total = value.totalGatewayDocs else { return nil }
        return String(localized: "\(indexed.formatted()) of \(total.formatted()) documents indexed")
    }

    private var color: Color {
        if value.enabled == false || value.state == "disabled" || value.state == "model-missing" { return Theme.warning }
        return value.state == "running" && (value.completion ?? 1) >= 1 ? Theme.success : Theme.accent
    }
}
#endif
