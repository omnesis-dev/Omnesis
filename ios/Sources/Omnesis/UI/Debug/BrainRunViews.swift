// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The Brain at a glance: what is running, what it did last, and the way into the rest.
struct BrainOverviewView: View {
    private static let parts: [(title: String, route: DebugRoute)] = [
        (DebugText.runs, .runs),
        (DebugText.knowledge, .knowledge),
        (DebugText.observations, .observations),
        (DebugText.maintenance, .maintenance),
        (DebugText.decisions, .decisions),
        (DebugText.historyRead, .history),
        (DebugText.spend, .spend),
        (DebugText.interest, .interest),
        (DebugText.calibration, .calibration),
        (DebugText.behavioralNotes, .notes),
    ]

    @Environment(AppStore.self) private var store
    @State var pulse = DebugLoader<Brain.Pulse>()
    @State var kinds: [Brain.RunKind] = []

    var body: some View {
        DebugScreen(title: DebugText.brain, refresh: load) {
            DebugLoaded(load: pulse, what: "load the Brain", retry: load, content: {
                if let value = pulse.value {
                    counts(value.counts)
                    DebugCard { ForEach(Self.parts, id: \.route) { LinkRow(title: $0.title, route: $0.route) } }
                    if !value.runningRuns.isEmpty { runs(DebugText.running, value.runningRuns) }
                    runs(DebugText.recentRuns, value.recentSettledRuns)
                    if value.recentSettledRuns.isEmpty { EmptyNote(DebugText.nothing) }
                    if !value.upcomingRuns.isEmpty { runs(DebugText.scheduled, value.upcomingRuns) }
                }
            })
        }
        .pollWhileVisible(every: .seconds(15), load)
        .runKinds($kinds, store)
    }

    private func load() async {
        await pulse.load { try await store.debug { try await $0.brainPulse() } }
    }

    private func counts(_ counts: Brain.Counts) -> some View {
        DebugCard {
            Figures(
                .init(DebugText.queued, DebugFormat.number(counts.queuedRuns)),
                .init(DebugText.failed24h, DebugFormat.number(counts.failedRuns24h), alarming: counts.failedRuns24h > 0)
            )
            Figures(
                .init(DebugText.openLoops, DebugFormat.number(counts.openLoops)),
                .init(DebugText.openObservations, DebugFormat.number(counts.openObservations))
            )
        }
    }

    private func runs(_ title: String, _ runs: [Brain.Run]) -> some View {
        TitledList(title) {
            ForEach(runs) { BrainRunCard(run: $0, kinds: kinds) }
        }
    }
}

extension View {
    /// Learns what the gateway calls each kind of run. Until then, or when it does not say, a run is
    /// listed under the words of its kind.
    func runKinds(_ kinds: Binding<[Brain.RunKind]>, _ store: AppStore) -> some View {
        task {
            guard kinds.wrappedValue.isEmpty else { return }
            if let named = try? await store.debug({ try await $0.brainRunKinds() }) { kinds.wrappedValue = named }
        }
    }
}

extension Brain.Run {
    func title(_ kinds: [Brain.RunKind]) -> String {
        kinds.first { $0.kind == kind }?.label.filled ?? DebugFormat.humanized(kind)
    }

    var pill: TonePill {
        switch state(now: Date()) {
        case .running: TonePill(DebugText.stateRunning, .active)
        case .queued: TonePill(DebugText.queued, .neutral)
        case .scheduled: TonePill(DebugText.scheduled, .neutral)
        case .retrying: TonePill(DebugText.retrying, .warn)
        case .completed: TonePill(DebugText.completed, .good)
        case .gated: TonePill(DebugText.gated, .neutral)
        case .failed: TonePill(DebugText.failed, .bad)
        case .unknown: TonePill(DebugFormat.humanized(status).filled ?? DebugText.unknown, .neutral)
        }
    }
}

private struct BrainRunCard: View {
    let run: Brain.Run
    let kinds: [Brain.RunKind]

    var body: some View {
        DebugLink(route: .run(run.id)) {
            DebugCard {
                CardTitle(run.title(kinds), chevron: true)
                run.pill
                if let trigger = run.trigger?.type.filled { Secondary(DebugFormat.humanized(trigger)) }
                Secondary(DebugFormat.instant(
                    run.completedAt ?? run.lastAttemptAt ?? run.nextAttemptAt ?? run.fireAt ?? run.enqueuedAt
                ))
                if let error = run.lastError?.filled { Secondary(error, tint: Theme.danger).lineLimit(2) }
            }
        }
    }
}

struct BrainRunsView: View {
    private struct Filter: Equatable {
        let kind: String?
        let status: String?
    }

    @Environment(AppStore.self) private var store
    @State var runs = DebugPager<Brain.Run>()
    @State var kinds: [Brain.RunKind] = []
    @State var kind: String?
    @State var status: String?

    var body: some View {
        DebugScreen(title: DebugText.runs, refresh: { await runs.reload(fetch) }, content: {
            if !kinds.isEmpty {
                Choices(
                    options: [(nil, DebugText.allKinds)]
                        + kinds.map { ($0.kind, $0.label.filled ?? DebugFormat.humanized($0.kind)) },
                    selection: $kind
                )
            }
            Choices(
                options: [
                    (nil, DebugText.allStatuses), ("pending", DebugText.queued),
                    ("completed", DebugText.completed), ("failed", DebugText.failed),
                ],
                selection: $status
            )
            DebugPaged(pager: runs, what: "load the runs", fetch: fetch) { BrainRunCard(run: $0, kinds: kinds) }
        })
        .loadOnce(runs) { await runs.reload(fetch) }
        .onChange(of: Filter(kind: kind, status: status)) { Task { await runs.reload(clear: true, fetch) } }
        .runKinds($kinds, store)
    }

    private func fetch(_ cursor: String?) async throws -> DebugListPage<Brain.Run> {
        try await store.debug { try await $0.brainRuns(kind: kind, status: status, cursor: cursor) }
    }
}

struct BrainRunView: View {
    @Environment(AppStore.self) private var store
    let id: String
    @State var detail = DebugLoader<Brain.RunDetail>()
    @State var kinds: [Brain.RunKind] = []

    private var running: Bool {
        detail.value?.run.running == true
    }

    var body: some View {
        DebugScreen(title: detail.value?.run.title(kinds) ?? DebugText.runs, refresh: load) {
            DebugLoaded(load: detail, what: "load this run", retry: load, content: {
                if let value = detail.value { content(value) }
            })
        }
        .loadOnce(detail, load)
        .pollWhileVisible(every: .seconds(10), key: running) { if running { await load() } }
        .runKinds($kinds, store)
    }

    private func load() async {
        await detail.load { try await store.debug { try await $0.brainRun(id: id) } }
    }

    @ViewBuilder
    private func content(_ detail: Brain.RunDetail) -> some View {
        facts(detail.run)
        TitledList(DebugText.transcript) {
            if detail.transcripts.isEmpty {
                EmptyNote(detail.run.gateVerdict == "skip" ? DebugText.gatedNote : DebugText.noTranscript)
            }
            ForEach(detail.transcripts, id: \.fileName) { transcript in
                DebugLink(route: .transcript(transcript.fileName)) {
                    DebugCard {
                        CardTitle(DebugText.transcriptAttemptN(DebugFormat.number(transcript.attempt)), chevron: true)
                        Secondary(DebugFormat.instant(transcript.finishedAt))
                    }
                }
            }
        }
        if !detail.decisions.isEmpty || !detail.knowledgeDecisions.isEmpty {
            TitledList(DebugText.decisions) {
                ForEach(detail.decisions) { decision in DebugCard { DecisionBody(decision: decision) } }
                ForEach(detail.knowledgeDecisions) { DecisionCard(decision: $0) }
            }
        }
    }

    private func facts(_ run: Brain.Run) -> some View {
        DebugCard {
            run.pill
            if let error = run.lastError?.filled { Notice(error, tint: Theme.danger) }
            if let trigger = run.trigger?.type.filled { Fact(DebugText.trigger, DebugFormat.humanized(trigger)) }
            Fact(DebugText.attempts, DebugFormat.number(run.attempts))
            Fact(DebugText.created, DebugFormat.instant(run.enqueuedAt))
            if let finished = run.completedAt { Fact(DebugText.finished, DebugFormat.instant(finished)) }
            if let usage = run.usage {
                Fact(
                    DebugText.tokens,
                    DebugText.tokensInOut(DebugFormat.number(usage.promptTokens), DebugFormat.number(usage.completionTokens))
                )
                Fact(DebugText.toolCalls, DebugFormat.number(usage.toolCalls))
            }
        }
    }
}

struct DecisionCard: View {
    let decision: Brain.Decision

    var body: some View {
        DebugLink(route: .decision(decision.id)) {
            DebugCard {
                CardTitle(decision.title ?? DebugFormat.humanized(decision.purpose), chevron: true) { decision.pill }
                Secondary(details)
            }
        }
    }

    private var details: String {
        [
            decision.title == nil ? nil : DebugFormat.humanized(decision.purpose),
            decision.score.map { "\(DebugText.score) \(DebugFormat.decimal($0, digits: 2))" },
            DebugFormat.instant(decision.createdAt),
        ].compactMap(\.self).joined(separator: " · ")
    }
}

extension Brain.Decision {
    @ViewBuilder
    fileprivate var pill: some View {
        if let outcome = outcome?.filled {
            TonePill(DebugFormat.humanized(outcome), error != nil || outcome == "unavailable" ? .warn : .neutral)
        }
    }
}

/// Everything one judgement recorded, with what was asked and answered folded away.
struct DecisionBody: View {
    let decision: Brain.Decision

    var body: some View {
        CardTitle(decision.title ?? DebugFormat.humanized(decision.purpose)) { decision.pill }
        if decision.title != nil { Secondary(DebugFormat.humanized(decision.purpose)) }
        if let error = decision.error?.filled { Notice(error, tint: Theme.danger) }
        if let score = decision.score { Fact(DebugText.score, DebugFormat.decimal(score, digits: 2)) }
        if let threshold = decision.threshold { Fact(DebugText.threshold, DebugFormat.decimal(threshold, digits: 2)) }
        if let outcome = decision.outcome { Fact(DebugText.verdict, DebugFormat.humanized(outcome)) }
        if let model = decision.modelId { Fact(DebugText.model, model) }
        if let tokens = decision.inputTokens { Fact(DebugText.tokens, DebugFormat.number(tokens)) }
        Fact(DebugText.created, DebugFormat.instant(decision.createdAt))
        if let asked = decision.judgedInput { Disclosure(DebugText.judgedInput) { CodeBlock(asked.pretty) } }
        if let answered = decision.judgedOutput { Disclosure(DebugText.judgedOutput) { CodeBlock(answered.pretty) } }
        if let input = decision.input, input.request == nil { Secondary(input.error?.filled ?? DebugText.inputUnavailable) }
        if let documentId = decision.documentId {
            LinkRow(title: DebugText.openDocument, route: .document(documentId, title: nil))
        }
    }
}

/// What a recorded run was asked, said and did, in order.
struct BrainTranscriptView: View {
    @Environment(AppStore.self) private var store
    let fileName: String
    @State var transcript = DebugLoader<Brain.Transcript>()

    var body: some View {
        DebugScreen(title: DebugText.transcript, refresh: load) {
            DebugLoaded(load: transcript, what: "load this transcript", retry: load, content: {
                if let value = transcript.value { content(value) }
            })
        }
        .loadOnce(transcript, load)
    }

    private func load() async {
        await transcript.load { try await store.debug { try await $0.brainTranscript(fileName: fileName) } }
    }

    @ViewBuilder
    private func content(_ transcript: Brain.Transcript) -> some View {
        let steps = TranscriptStep.steps(transcript.events)
        let spoke = steps.contains { if case .said = $0 { true } else { false } }
        DebugCard {
            Fact(DebugText.status, DebugFormat.humanized(transcript.outcome))
            if let model = transcript.modelName { Fact(DebugText.model, model) }
            if let error = transcript.errorMessage?.filled { Notice(error, tint: Theme.danger) }
            if let prompt = transcript.prompt.filled { Disclosure(DebugText.prompt) { CodeBlock(prompt) } }
        }
        ForEach(Array(steps.enumerated()), id: \.offset) { _, step in row(step) }
        // A run can end with an answer it never streamed; the answer is then only here.
        if !spoke, let answer = transcript.finalText.filled {
            SectionTitle(DebugText.finalAnswer)
            MarkdownView(text: answer)
        } else if steps.isEmpty {
            EmptyNote(DebugText.nothing)
        }
    }

    @ViewBuilder
    private func row(_ step: TranscriptStep) -> some View {
        switch step {
        case .said(let text): MarkdownView(text: text)
        case .thought(let text): Secondary(text)
        case .failed(let message): Notice(message, tint: Theme.danger)
        case .called(let call):
            DebugCard {
                Disclosure(DebugFormat.humanized(call.tool)) {
                    if let arguments = call.arguments {
                        Secondary(DebugText.judgedInput)
                        CodeBlock(arguments.pretty)
                    }
                    if let result = call.result {
                        Secondary(DebugText.judgedOutput)
                        CodeBlock(result.pretty)
                    }
                }
                if let summary = call.summary { Secondary(summary).lineLimit(2) }
            }
        }
    }
}
#endif
