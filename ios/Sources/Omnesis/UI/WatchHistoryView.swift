// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// What was asked for, what the agent will do when the watch fires, how often
/// that should be, and every decision since the request.
@available(iOS 17.0, *)
struct WatchHistoryView: View {
    let page: WatchPage

    @Environment(AppStore.self) private var store
    @State private var instructions: PrivacyWatchInstructions?
    @State private var activity: [WatchAgentActivity]?
    @State private var activityError: Error?
    @State private var showingCompile = false

    var body: some View {
        WatchHistoryContent(
            page: page,
            instructions: instructions,
            activity: activity,
            activityError: activityError,
            onOpenCompile: page.compileRunId == nil ? nil : { showingCompile = true }
        )
        .navigationTitle("Instructions & approvals")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .refreshable { await load() }
        .navigationDestination(isPresented: $showingCompile) {
            if let runId = page.compileRunId { WatchCompileRecordView(runId: runId) }
        }
    }

    private func load() async {
        guard let client = store.watches else {
            activityError = URLError(.cannotConnectToHost)
            return
        }
        // Absent on a watch no connected app keeps; the approved record still
        // says what the agent was asked to do.
        if let state = try? await client.fetchInstructions(watchId: page.id) { instructions = state.current }
        do {
            // An older gateway ignores `watchId` and answers for every watch,
            // so a full page of the ledger is read and narrowed here.
            activity = try await client.listAgentActivity(limit: 200, watchId: page.id).items
            activityError = nil
        } catch GatewayClient.Error.notFound {
            activity = []
            activityError = nil
        } catch is CancellationError {
            return
        } catch {
            activityError = error
        }
    }
}

/// Rendering split from the fetch so every state is previewable.
@available(iOS 17.0, *)
struct WatchHistoryContent: View {
    let page: WatchPage
    let instructions: PrivacyWatchInstructions?
    /// Nil while it is read.
    let activity: [WatchAgentActivity]?
    let activityError: Error?
    var onOpenCompile: (() -> Void)?

    private var instructionText: String {
        instructions?.instructions ?? page.disclosure?.instruction ?? String(localized: "No instructions were saved.")
    }

    var body: some View {
        List {
            Section {
                if let request = page.request { field("Request", request) }
                if let reading = page.disclosure?.interpretation, reading != page.request {
                    field("Omnesis read it as", reading)
                }
                if let onOpenCompile {
                    Button(action: onOpenCompile) {
                        Label("See compilation transcript", systemImage: "text.alignleft").frame(minHeight: 44)
                    }
                    .accessibilityIdentifier("watch-open-compile")
                }
            } header: {
                WatchSectionTitle("What was asked")
            }
            .listRowBackground(Theme.bgPrimary)
            if page.disclosure != nil {
                Section {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(instructionText)
                            .font(.subheadline)
                            .foregroundStyle(Theme.textPrimary)
                            .textSelection(.enabled)
                        if let prefer = instructions?.prefer {
                            Text(prefer.text)
                                .font(.caption)
                                .foregroundStyle(Theme.textSecondary)
                        }
                    }
                    .padding(.vertical, 4)
                } header: {
                    WatchSectionTitle("Instructions")
                }
                .listRowBackground(Theme.bgPrimary)
            }
            if let estimate = watchFiringEstimateText(page.delivery?.firingEstimate) {
                Section {
                    Text(estimate)
                        .font(.subheadline)
                        .foregroundStyle(Theme.textPrimary)
                } header: {
                    WatchSectionTitle("How often")
                }
                .listRowBackground(Theme.bgPrimary)
            }
            Section {
                ForEach(watchDecisionEntries(page: page, activity: activity ?? [])) { entry in
                    VStack(alignment: .leading, spacing: 2) {
                        Text(entry.sentence)
                            .font(.subheadline)
                            .foregroundStyle(Theme.textPrimary)
                        if let at = entry.at {
                            Text(at.formatted(date: .abbreviated, time: .shortened))
                                .font(.caption)
                                .foregroundStyle(Theme.textSecondary)
                        }
                    }
                    .padding(.vertical, 2)
                }
                if activityError != nil {
                    Text(String(localized: "Its history could not be read."))
                        .font(.caption)
                        .foregroundStyle(Theme.warning)
                } else if activity == nil {
                    LoadingSkeleton(style: .compact, count: 1)
                }
            } header: {
                WatchSectionTitle("Changes and decisions")
            }
            .listRowBackground(Theme.bgPrimary)
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(Theme.bgPrimary.ignoresSafeArea())
    }

    private func field(_ label: LocalizedStringKey, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label)
                .font(.caption)
                .foregroundStyle(Theme.textSecondary)
            Text(value)
                .font(.subheadline)
                .foregroundStyle(Theme.textPrimary)
                .textSelection(.enabled)
        }
        .padding(.vertical, 4)
    }
}

// MARK: - How it was compiled

/// The compile that made an installed watch: what was asked, how it ended, and
/// the compiler's own words, one attempt at a time.
@available(iOS 17.0, *)
struct WatchCompileRecordView: View {
    let runId: String

    @Environment(AppStore.self) private var store
    @State private var record: WatchCompileRecord?
    @State private var entries: [WatchCompileEntry]?
    @State private var attempt: String?
    @State private var loadError: Error?
    @State private var transcriptError: Error?

    var body: some View {
        WatchCompileRecordContent(
            record: record,
            entries: entries,
            attempt: $attempt,
            loadError: loadError,
            transcriptError: transcriptError,
            onRetry: { Task { await load() } }
        )
        .navigationTitle("Compilation transcript")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .task(id: attempt) { await loadTranscript() }
    }

    private func load() async {
        guard let client = store.watches else {
            loadError = URLError(.cannotConnectToHost)
            return
        }
        do {
            let latest = try await client.watchCompileRecord(runId: runId)
            record = latest
            loadError = nil
            // The last attempt is the one that decided it.
            if attempt == nil { attempt = latest.attempts.last?.fileName }
        } catch is CancellationError {
            return
        } catch {
            loadError = error
        }
    }

    private func loadTranscript() async {
        guard let attempt, let client = store.watches else { return }
        entries = nil
        transcriptError = nil
        do {
            entries = try await client.watchCompileTranscript(runId: runId, fileName: attempt)
        } catch is CancellationError {
            return
        } catch {
            transcriptError = error
        }
    }
}

@available(iOS 17.0, *)
struct WatchCompileRecordContent: View {
    let record: WatchCompileRecord?
    /// Nil while the attempt's transcript is read.
    let entries: [WatchCompileEntry]?
    @Binding var attempt: String?
    let loadError: Error?
    var transcriptError: Error?
    let onRetry: () -> Void

    var body: some View {
        Group {
            if let record {
                ScrollView {
                    VStack(alignment: .leading, spacing: Theme.Spacing.lg) {
                        header(record)
                        if !record.refusals.isEmpty {
                            FlatSection(String(localized: "Why it could not be compiled")) {
                                ForEach(record.refusals, id: \.self) { reason in
                                    Text(reason).font(.subheadline).foregroundStyle(Theme.textPrimary)
                                }
                            }
                        }
                        FlatSection(String(localized: "Transcript")) { transcript(record) }
                    }
                    .padding(Theme.Spacing.lg)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            } else if let loadError {
                GatewayErrorView(context: "load this compile", error: loadError, onRetry: onRetry)
            } else {
                LoadingSkeleton(style: .detail).page
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.bgPrimary.ignoresSafeArea())
    }

    private func header(_ record: WatchCompileRecord) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(record.request ?? String(localized: "Watch request"))
                .font(.headline)
                .foregroundStyle(Theme.textPrimary)
            Text(record.outcomeLabel)
                .font(.subheadline)
                .foregroundStyle(record.status == "failed" ? Theme.warning : Theme.textSecondary)
            if let model = record.model {
                Text(String(localized: "Compiled by \(model)")).font(.caption).foregroundStyle(Theme.textSecondary)
            }
            if let startedAt = record.startedAt {
                Text(startedAt.formatted(date: .abbreviated, time: .shortened))
                    .font(.caption)
                    .foregroundStyle(Theme.textSecondary)
            }
        }
    }

    @ViewBuilder
    private func transcript(_ record: WatchCompileRecord) -> some View {
        if record.attempts.isEmpty {
            Text(String(localized: "No transcript was kept for this compile."))
                .font(.subheadline)
                .foregroundStyle(Theme.textSecondary)
        } else {
            if record.attempts.count > 1 {
                Picker("Attempt", selection: $attempt) {
                    ForEach(Array(record.attempts.enumerated()), id: \.element.fileName) { index, item in
                        Text(String(localized: "Attempt \((item.attempt ?? index + 1).formatted())")).tag(String?.some(item.fileName))
                    }
                }
                .pickerStyle(.menu)
            }
            if let transcriptError {
                Text(GatewayErrorView.classify(transcriptError).detail(for: "load the transcript"))
                    .font(.caption)
                    .foregroundStyle(Theme.textSecondary)
            } else if let entries {
                LazyVStack(alignment: .leading, spacing: Theme.Spacing.md) {
                    ForEach(entries) { WatchCompileEntryRow(entry: $0) }
                }
            } else {
                LoadingSkeleton(style: .compact, count: 3)
            }
        }
    }
}

// MARK: - Previews

#if DEBUG
@available(iOS 17.0, *)
#Preview("Watch history") {
    NavigationStack {
        WatchHistoryContent(
            page: PreviewMocks.watchPage(),
            instructions: PreviewMocks.watchPageInstructions,
            activity: [],
            activityError: nil,
            onOpenCompile: {}
        )
    }
}

@available(iOS 17.0, *)
#Preview("Watch compile record") {
    NavigationStack {
        WatchCompileRecordContent(
            record: PreviewMocks.watchCompileRecord,
            entries: PreviewMocks.watchCompileTranscript.entries,
            attempt: .constant("attempt-2.json"),
            loadError: nil,
            onRetry: {}
        )
    }
}
#endif
#endif
