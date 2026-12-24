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

    /// What the agent is asked to do; nil on a watch no app keeps.
    private var instructionText: String? {
        guard page.disclosure != nil else { return nil }
        return instructions?.instructions ?? page.disclosure?.instruction ?? String(localized: "No instructions were saved.")
    }

    var body: some View {
        Form {
            if let instructionText {
                Section {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(instructionText)
                            .foregroundStyle(Theme.textPrimary)
                            .textSelection(.enabled)
                        if let prefer = instructions?.prefer {
                            Text(prefer.text).font(.footnote).foregroundStyle(Theme.textSecondary)
                        }
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.vertical, 2)
                } header: {
                    GroupHeading(String(localized: "Instructions"))
                }
                .groupedRows()
            }
            if page.request != nil || onOpenCompile != nil {
                Section {
                    if let request = page.request { fact(String(localized: "Your request"), request) }
                    if let reading = page.disclosure?.interpretation, reading != page.request {
                        fact(String(localized: "Omnesis read it as"), reading)
                    }
                    if let onOpenCompile {
                        GroupedOpenRow(title: String(localized: "Compilation transcript"), action: onOpenCompile)
                            .accessibilityIdentifier("watch-open-compile")
                    }
                } header: {
                    GroupHeading(String(localized: "What was asked"))
                }
                .groupedRows()
            }
            if let estimate = watchFiringEstimateText(page.delivery?.firingEstimate) {
                Section {
                    Text(estimate).foregroundStyle(Theme.textPrimary)
                } header: {
                    GroupHeading(String(localized: "How often"))
                }
                .groupedRows()
            }
            Section {
                ForEach(watchDecisionEntries(page: page, activity: activity ?? [])) { entry in
                    GroupedRow(
                        title: entry.sentence,
                        caption: entry.at?.formatted(date: .abbreviated, time: .shortened)
                    )
                }
                if activityError != nil {
                    GroupedOutcome(text: String(localized: "Its history could not be read."), failed: true)
                } else if activity == nil {
                    LoadingSkeleton(style: .compact, count: 1)
                }
            } header: {
                GroupHeading(String(localized: "Changes and decisions"))
            }
            .groupedRows()
        }
        .groupedPage(startsWithHeading: true)
    }

    private func fact(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.footnote).foregroundStyle(Theme.textSecondary)
            Text(value).foregroundStyle(Theme.textPrimary).textSelection(.enabled)
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(.vertical, 2)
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
                Form {
                    Section { header(record) }
                    if !record.refusals.isEmpty {
                        Section {
                            ForEach(record.refusals, id: \.self) { Text($0).foregroundStyle(Theme.textPrimary) }
                        } header: {
                            GroupHeading(String(localized: "Why it could not be compiled"))
                        }
                        .groupedRows()
                    }
                    if record.attempts.count > 1 { Section { attemptPicker(record) }.groupedRows() }
                    Section {
                        transcript(record)
                    } header: {
                        GroupHeading(String(localized: "Transcript"))
                    } footer: {
                        if let model = record.model {
                            Text(String(localized: "Compiled by \(model)")).font(.footnote).foregroundStyle(Theme.textSecondary)
                        }
                    }
                    .groupedRows()
                }
                .groupedPage()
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
        PageHeader(title: record.request ?? String(localized: "Watch request")) {
            VStack(alignment: .leading, spacing: 4) {
                StatusLine(
                    text: record.outcomeLabel,
                    color: record.status == "failed" ? Theme.warning
                        : record.status == "completed" ? Theme.success : Theme.textSecondary
                )
                if let startedAt = record.startedAt {
                    Text(startedAt.formatted(date: .abbreviated, time: .shortened))
                        .font(.footnote)
                        .foregroundStyle(Theme.textSecondary)
                }
            }
        }
    }

    private func attemptPicker(_ record: WatchCompileRecord) -> some View {
        Picker(selection: $attempt) {
            ForEach(Array(record.attempts.enumerated()), id: \.element.fileName) { index, item in
                Text(verbatim: "\((item.attempt ?? index + 1).formatted())").tag(String?.some(item.fileName))
            }
        } label: {
            Text(String(localized: "Attempt")).foregroundStyle(Theme.textPrimary)
        }
        .pickerStyle(.menu)
        .accessibilityIdentifier("watch-compile-attempt")
    }

    @ViewBuilder
    private func transcript(_ record: WatchCompileRecord) -> some View {
        if record.attempts.isEmpty {
            Text(String(localized: "No transcript was kept for this compile.")).foregroundStyle(Theme.textSecondary)
        } else if let transcriptError {
            GroupedOutcome(
                text: GatewayErrorView.classify(transcriptError).detail(for: "load the transcript"),
                failed: true
            )
        } else if let entries {
            ForEach(entries) { WatchCompileEntryRow(entry: $0) }
        } else {
            LoadingSkeleton(style: .compact, count: 3)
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
