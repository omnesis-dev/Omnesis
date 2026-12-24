// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// What a compiling or not-compiled row opens: the request as the list read
/// it. Kept on the route so the page still has its title once the request
/// leaves the list.
@available(iOS 17.0, *)
struct WatchCompilingRoute: Hashable {
    let requestId: String
    let watchId: String?
    let title: String
    let condition: String
    let agentName: String
    /// Set when the request had already ended without a watch: how it ended,
    /// and why. Nil for a request that was compiling.
    let ended: Ended?

    struct Ended: Hashable {
        let outcome: String
        let reasons: [String]
    }

    init(_ request: WatchAgentRequest) {
        requestId = request.id
        watchId = request.watchId
        title = watchRequestTitle(request)
        condition = request.condition
        agentName = externalAgentConnectionName(request.externalAgent)
            ?? externalAgentNarrativeName(request.externalAgent)
        ended = request.isNotCompiled ? Ended(outcome: request.status, reasons: request.whyNotCompiled) : nil
    }
}

/// How the page follows a compile.
enum WatchCompileFollowMode: Equatable {
    case connecting
    /// The gateway's live feed.
    case live
    /// Re-reading the transcript, where the feed could not be opened.
    case polling
    /// The gateway holds no transcript for this request, or serves none.
    case unavailable
}

/// A connected app's watch request while it compiles: what was asked, who
/// asked, and the compiler at work as it happens. A request that already
/// ended without a watch opens here too, saying why. When the compile ends the
/// page turns into what the request became — the approval it waits on, or the
/// watch — through `onSettled`.
///
/// A gateway without the live transcript (`watchCompileTranscript`) still
/// opens this page: it shows the request alone and re-reads the requests until
/// this one leaves the compiling list.
@available(iOS 17.0, *)
struct WatchCompilingView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase

    let request: WatchCompilingRoute
    /// Puts a request that ended without a watch away from the list.
    var onDismissRequest: () -> Void = {}
    let onSettled: () async -> Void

    @State private var transcript = WatchCompileTranscript()
    @State private var mode = WatchCompileFollowMode.connecting

    private static let pollInterval: Duration = .seconds(3)

    var body: some View {
        WatchCompilingContent(request: request, transcript: transcript, mode: mode, onDismissRequest: onDismissRequest)
            .navigationTitle("Watch request")
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Theme.bgPrimary, for: .navigationBar)
            // Followed only while the app is in front; coming back reads the
            // compile afresh.
            .task(id: FollowKey(request: request, active: scenePhase == .active)) { await follow() }
    }

    private struct FollowKey: Hashable {
        let request: WatchCompilingRoute
        let active: Bool
    }

    private func follow() async {
        if let ended = request.ended {
            // Nothing left to follow: the gateway keeps no live transcript
            // for a compile that is over, and the request says why it ended.
            transcript.done = WatchCompileDone(outcome: ended.outcome)
            mode = .unavailable
            return
        }
        guard scenePhase == .active else { return }
        guard let client = store.watches else {
            mode = .unavailable
            return
        }
        let supported = store.statusSnapshot?.capabilities.supportsWatchCompileTranscript ?? false
        if supported, let watchId = request.watchId {
            await followTranscript(client: client, watchId: watchId)
        } else {
            mode = .unavailable
        }
        if Task.isCancelled { return }
        if let done = transcript.done {
            // A compile that ended without a watch stays here, where its
            // transcript says why.
            if done.compiled { await onSettled() }
            return
        }
        await waitForRequestToLeave(client: client)
        if !Task.isCancelled { await onSettled() }
    }

    /// Reads the transcript, then follows it live, falling back to re-reading
    /// it when the feed cannot be opened or drops. Returns once the compile
    /// has ended or the gateway no longer holds the transcript.
    private func followTranscript(client: WatchesClient, watchId: String) async {
        do {
            transcript = try await WatchCompileTranscript(client.fetchLiveCompile(watchId: watchId))
            mode = .polling
        } catch GatewayClient.Error.notFound {
            mode = .unavailable
            return
        } catch {
            if Task.isCancelled { return }
        }
        guard transcript.done == nil else { return }
        do {
            try await client.followCompile(watchId: watchId) { event in
                apply(event, client: client, watchId: watchId)
            }
        } catch {
            if Task.isCancelled { return }
        }
        while transcript.done == nil, !Task.isCancelled {
            do { try await Task.sleep(for: Self.pollInterval) } catch { return }
            do {
                transcript = try await WatchCompileTranscript(client.fetchLiveCompile(watchId: watchId))
                mode = .polling
            } catch GatewayClient.Error.notFound {
                mode = .unavailable
                return
            } catch {
                continue
            }
        }
    }

    private func apply(_ event: WatchCompileEvent, client: WatchesClient, watchId: String) {
        mode = .live
        switch event {
        case .snapshot(let document):
            transcript = WatchCompileTranscript(document)
        case .entry(let entry):
            transcript.upsert(entry)
        case .queue(let ahead):
            transcript.queuedAhead = ahead
            // The compile started: the document now names the model running it.
            if ahead == nil {
                Task { await readStarted(client: client, watchId: watchId) }
            }
        case .done(let done):
            transcript.done = done
        }
    }

    /// Reads the document of a compile that just left the queue, keeping what
    /// the live feed brought meanwhile.
    private func readStarted(client: WatchesClient, watchId: String) async {
        guard let document = try? await client.fetchLiveCompile(watchId: watchId) else { return }
        transcript.merge(WatchCompileTranscript(document))
    }

    /// Re-reads the requests until this one is no longer compiling.
    private func waitForRequestToLeave(client: WatchesClient) async {
        while !Task.isCancelled {
            do { try await Task.sleep(for: Self.pollInterval) } catch { return }
            guard let requests = try? await client.listAgentRequests() else { continue }
            let stillCompiling = requests.contains { candidate in
                candidate.isCompiling && (candidate.id == request.requestId
                    || (request.watchId != nil && candidate.watchId == request.watchId))
            }
            if !stillCompiling { return }
        }
    }
}

/// The compiling page, split from the follow so every state is previewable.
@available(iOS 17.0, *)
struct WatchCompilingContent: View {
    let request: WatchCompilingRoute
    let transcript: WatchCompileTranscript
    let mode: WatchCompileFollowMode
    var onDismissRequest: () -> Void = {}

    private var notCompiled: Bool {
        transcript.done.map { !$0.compiled } ?? false
    }

    private var running: Bool {
        transcript.done == nil
    }

    var body: some View {
        ScrollViewReader { proxy in
            Form {
                Section { header }
                if let ended = request.ended {
                    Section {
                        Text(watchNotCompiledReason(ended.reasons)).foregroundStyle(Theme.textPrimary)
                    } header: {
                        GroupHeading(String(localized: "Why it could not be compiled"))
                    }
                    .groupedRows()
                }
                if request.ended == nil || !transcript.entries.isEmpty {
                    Section {
                        transcriptBody
                    } header: {
                        GroupHeading(notCompiled ? String(localized: "How it was compiled") : String(localized: "Compiling"))
                    } footer: {
                        if let model = transcript.model {
                            Text(String(localized: "Compiled by \(model)")).font(.footnote).foregroundStyle(Theme.textSecondary)
                        }
                    }
                    .groupedRows()
                }
                if request.ended != nil {
                    Section {
                        GroupedActionRow(title: String(localized: "Dismiss request"), action: onDismissRequest)
                            .accessibilityIdentifier("watch-request-dismiss")
                    }
                    .groupedRows()
                }
            }
            .groupedPage()
            .onChange(of: transcript.entries) { _, _ in
                if let last = transcript.entries.last { withAnimation { proxy.scrollTo(last.id, anchor: .bottom) } }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.bgPrimary.ignoresSafeArea())
    }

    private var header: some View {
        PageHeader(
            title: request.title,
            detail: request.condition == request.title || request.condition.isEmpty ? nil : request.condition
        ) {
            VStack(alignment: .leading, spacing: 4) {
                if notCompiled {
                    StatusLine(text: String(localized: "Not compiled"), color: Theme.warning)
                } else if running {
                    StatusLine(text: String(localized: "Compiling…"), color: Theme.accent)
                } else {
                    StatusLine(text: String(localized: "Compiled"), color: Theme.success)
                }
                Text(String(localized: "Asked by \(request.agentName)"))
                    .font(.footnote)
                    .foregroundStyle(Theme.textSecondary)
            }
        }
    }

    @ViewBuilder
    private var transcriptBody: some View {
        if mode == .unavailable {
            Text(
                notCompiled
                    ? String(localized: "The compiler's transcript is no longer kept.")
                    : String(localized: "Omnesis is turning the request into a watch. This page updates when it is done.")
            )
            .foregroundStyle(Theme.textSecondary)
            if running { working(String(localized: "Working…")) }
        } else if let ahead = transcript.queuedAhead, running, transcript.entries.isEmpty {
            working(watchCompileQueuedLine(ahead))
        } else if transcript.entries.isEmpty {
            working(running ? String(localized: "Starting the compiler…") : String(localized: "Nothing was recorded."))
        } else {
            if transcript.truncated {
                Text(String(localized: "Earlier steps are not shown.")).font(.footnote).foregroundStyle(Theme.textSecondary)
            }
            ForEach(transcript.entries) { entry in
                WatchCompileEntryRow(entry: entry).id(entry.id)
            }
            if running { working(String(localized: "Working…")) }
        }
    }

    private func working(_ text: String) -> some View {
        HStack(spacing: Theme.Spacing.sm) {
            if running { ProgressView().controlSize(.small) }
            Text(text).foregroundStyle(Theme.textSecondary)
        }
    }
}

/// One step of the compiler's transcript: what it is, when, and its words.
@available(iOS 17.0, *)
struct WatchCompileEntryRow: View {
    let entry: WatchCompileEntry

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: Theme.Spacing.sm) {
                Text(watchCompileEntryKindLabel(entry))
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(entry.kind == "error" ? Theme.danger : Theme.textPrimary)
                Spacer(minLength: 0)
                if let at = entry.at {
                    Text(Date(timeIntervalSince1970: TimeInterval(at) / 1000)
                        .formatted(date: .omitted, time: .standard))
                        .font(.footnote)
                        .monospacedDigit()
                        .foregroundStyle(Theme.textMuted)
                }
            }
            Text(entry.text)
                .font(.subheadline)
                .foregroundStyle(Theme.textSecondary)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.vertical, 2)
    }
}

/// What one transcript entry is, in a word.
func watchCompileEntryKindLabel(_ entry: WatchCompileEntry) -> String {
    switch entry.kind {
    case "request": String(localized: "Request")
    case "feedback": String(localized: "Checker")
    case "reply": String(localized: "Compiler")
    case "thinking": String(localized: "Thinking")
    case "tool_call": String(localized: "Tool")
    case "tool_result": String(localized: "Result")
    case "error": String(localized: "Error")
    default: entry.type.isEmpty ? String(localized: "Step") : entry.type
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("Compiling — live transcript") {
    NavigationStack {
        WatchCompilingContent(
            request: PreviewMocks.watchCompilingRoute,
            transcript: PreviewMocks.watchCompileTranscript,
            mode: .live
        )
    }
    .omnesisColorScheme()
}

@available(iOS 17.0, *)
#Preview("Not compiled") {
    NavigationStack {
        WatchCompilingContent(
            request: PreviewMocks.watchNotCompiledRoute,
            transcript: WatchCompileTranscript(done: WatchCompileDone(outcome: "refused")),
            mode: .unavailable
        )
    }
    .omnesisColorScheme()
}

@available(iOS 17.0, *)
#Preview("Compiling — no transcript") {
    NavigationStack {
        WatchCompilingContent(
            request: PreviewMocks.watchCompilingRoute,
            transcript: WatchCompileTranscript(),
            mode: .unavailable
        )
    }
    .omnesisColorScheme()
}
#endif
#endif
