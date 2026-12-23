// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// How much of the owner's history the Brain has read, and the decision to have it read.
struct BrainHistoryView: View {
    @Environment(AppStore.self) private var store
    @State var status = DebugLoader<BrainReport.Bootstrap>()
    @State var timeline = DebugLoader<BrainReport.Timeline>()
    @State var backlog = DebugLoader<BrainReport.Backlog>()
    @State var action = DebugAction()
    @State var confirming = false
    var previewOwnerActions: Bool?

    var body: some View {
        DebugScreen(title: DebugText.historyRead, refresh: load) {
            DebugLoaded(load: status, what: "load how far the Brain has read", retry: load, content: {
                ActionFailure(error: action.error)
                if let reading = status.value { state(reading) }
                if let reading = status.value, reading.countsBacklog, !backlog.unsupported {
                    SectionTitle(DebugText.backlog)
                    DebugLoaded(load: backlog, what: "count what is left", retry: recount, content: {
                        if let count = backlog.value { left(count, of: reading) }
                    })
                }
                SectionTitle(DebugText.monthsTitle)
                DebugLoaded(load: timeline, what: "count what is left", retry: measure, content: {
                    if let count = timeline.value { months(count) }
                })
            })
        }
        .pollWhileVisible(every: .seconds(60), load)
        .loadOnce(timeline) { await count(cachedOnly: true) }
        .alert(DebugText.bootStartTitle, isPresented: $confirming) {
            Button(DebugText.bootStart) { act { try await $0.startBootstrap() } }
            Button(DebugText.cancel, role: .cancel) {}
        } message: {
            Text(DebugText.bootStartBody)
        }
    }

    private func load() async {
        await status.load { try await store.debug { try await $0.bootstrap() } }
        guard status.value?.countsBacklog == true, !backlog.hasValue, backlog.error == nil else { return }
        await backlog.load {
            try await store.debug { client in
                let last = try await client.bootstrapBacklog(cachedOnly: true)
                // With nothing counted yet, the gateway counts once; what it finds is then kept for a while.
                return last.pending ? try await client.bootstrapBacklog(cachedOnly: false) : last
            }
        }
    }

    private func recount() async {
        await backlog.load { try await store.debug { try await $0.bootstrapBacklog(cachedOnly: false) } }
    }

    private func left(_ count: BrainReport.Backlog, of reading: BrainReport.Bootstrap) -> some View {
        let again = count.canRecount(now: Date())
        return DebugCard {
            if let remaining = count.remaining {
                // Documents not yet scanned for dates can still join the count, so no pace is stated until they are.
                let growing = count.dateScanPending > 0
                Fact(DebugText.remaining, DebugFormat.number(remaining))
                if !growing, let days = reading.daysToRead(remaining) {
                    Secondary(DebugText.etaPace(
                        DebugFormat.duration(ms: Double(days) * 86_400_000),
                        DebugFormat.number(reading.settings?.maxRunsPerDay)
                    ))
                }
                Fact(DebugText.dateScanned, DebugFormat.number(count.dateScanned))
                if growing {
                    Notice(
                        "\(DebugText.growing) \(DebugText.scanGrowing(DebugFormat.number(count.dateScanPending)))",
                        tint: Theme.warning
                    )
                } else {
                    Secondary(DebugText.scanCaughtUp)
                }
                Secondary(DebugText.measuredAt(DebugFormat.instant(count.computedAt)))
                if !again { Secondary(DebugText.recountAvailable(DebugFormat.instant(count.staleAfter))) }
            } else {
                Secondary(DebugText.notMeasured)
            }
            HStack {
                Button(DebugText.measure) { Task { await recount() } }.buttonStyle(.bordered)
                if backlog.loading { ProgressView() }
            }
            .disabled(backlog.loading || !again)
        }
    }

    /// Has the gateway count again. That reads every document, so it only happens when asked for.
    private func measure() async {
        await count(cachedOnly: false)
    }

    private func count(cachedOnly: Bool) async {
        await timeline.load { try await store.debug { try await $0.bootstrapTimeline(cachedOnly: cachedOnly) } }
    }

    private func act(_ change: @escaping (DebugClient) async throws -> Void) {
        Task {
            await action.run { try await store.debug(change) }
            await load()
        }
    }

    private func state(_ reading: BrainReport.Bootstrap) -> some View {
        DebugCard {
            CardTitle(title(reading.state))
            if let reason = reading.reason?.filled { Secondary(reason) }
            if let outage = reading.providerOutage?.lastError?.filled { Notice(outage, tint: Theme.warning) }
            if store.offersOwnerActions(previewOwnerActions) {
                switch reading.state {
                case "unstarted": button(DebugText.bootStart) { confirming = true }
                case "off": button(DebugText.bootResume) { act { try await $0.setBootstrapEnabled(true) } }
                default: button(DebugText.bootPause) { act { try await $0.setBootstrapEnabled(false) } }
                }
            }
        }
    }

    private func button(_ title: String, _ tapped: @escaping () -> Void) -> some View {
        Button(title, action: tapped).buttonStyle(.borderedProminent).disabled(action.running)
    }

    private func title(_ state: String) -> String {
        switch state {
        case "off": DebugText.bootOff
        case "unstarted": DebugText.bootUnstarted
        case "running": DebugText.bootRunning
        case "waiting": DebugText.bootWaiting
        case "drained": DebugText.bootDrained
        default: DebugFormat.humanized(state)
        }
    }

    @ViewBuilder
    private func months(_ count: BrainReport.Timeline) -> some View {
        DebugCard {
            if count.measured {
                Fact(DebugText.remaining, DebugFormat.number(count.months.reduce(0) { $0 + $1.remaining }))
                Secondary(DebugText.measuredAt(DebugFormat.instant(count.computedAt)))
            } else {
                Secondary(DebugText.notMeasured)
            }
            HStack {
                Button(DebugText.measure) { Task { await measure() } }.buttonStyle(.bordered)
                if timeline.loading { ProgressView() }
            }
            .disabled(timeline.loading)
        }
        if count.measured {
            ForEach(count.months, id: \.month) { month in
                DebugCard {
                    Fact(
                        DebugFormat.month(text: month.month),
                        DebugText.readOf(DebugFormat.number(month.read), DebugFormat.number(month.total))
                    )
                    ProgressView(value: month.total > 0 ? Double(month.read) / Double(month.total) : 1).tint(Theme.accent)
                }
            }
        }
    }
}

/// What the Brain used over the last days, and what today allows.
struct SpendReading {
    let rows: [BrainReport.SpendRow]
    let budget: BrainReport.Budget
}

struct BrainSpendView: View {
    private static let days = 14

    @Environment(AppStore.self) private var store
    @State var spend = DebugLoader<SpendReading>()

    var body: some View {
        DebugScreen(title: DebugText.spend, refresh: load) {
            DebugLoaded(load: spend, what: "load what the Brain used", retry: load, content: {
                if let reading = spend.value {
                    today(reading.budget)
                    SectionTitle(DebugText.lastDaysN(DebugFormat.number(Self.days)))
                    used(reading.rows)
                }
            })
        }
        .pollWhileVisible(every: .seconds(60), load)
    }

    private func load() async {
        await spend.load {
            try await store.debug { client in
                async let rows = client.brainSpend(days: Self.days)
                async let budget = client.brainBudget()
                return try await SpendReading(rows: rows, budget: budget)
            }
        }
    }

    private func today(_ budget: BrainReport.Budget) -> some View {
        DebugCard {
            CardTitle(DebugText.todaySpend)
            if let reason = budget.exhausted?.reason?.filled { Notice(reason, tint: Theme.warning) }
            Fact(DebugText.tokens, used(budget.usedTokens, of: budget.dailyTokens))
            Fact(DebugText.runs, used(budget.usedRuns, of: budget.dailyRuns))
            if let cached = budget.breakdown?.cacheHitRate { Fact(DebugText.cachedShare, DebugFormat.percent(cached)) }
            if budget.dailyTokens == nil, budget.dailyRuns == nil { Secondary(DebugText.noLimit) }
        }
    }

    private func used(_ used: Int, of limit: Int?) -> String {
        limit.map { DebugText.ofLimit(DebugFormat.number(used), DebugFormat.number($0)) } ?? DebugFormat.number(used)
    }

    @ViewBuilder
    private func used(_ rows: [BrainReport.SpendRow]) -> some View {
        let days = rows.byDay
        if let first = days.first, let last = days.last {
            DebugCard {
                Bars(days.map { Double($0.tokens) }, label: DebugText.tokens)
                Secondary("\(DebugFormat.day(text: first.day)) – \(DebugFormat.day(text: last.day))")
            }
            SectionTitle(DebugText.byWork)
            ForEach(rows.byWork, id: \.label) { work in
                DebugCard {
                    CardTitle(work.label)
                    Fact(
                        DebugText.tokens,
                        DebugText.tokensInOut(DebugFormat.number(work.promptTokens), DebugFormat.number(work.completionTokens))
                    )
                    if work.runs > 0 { Fact(DebugText.runs, DebugFormat.number(work.runs)) }
                }
            }
        } else {
            EmptyNote(DebugText.nothing)
        }
    }
}

/// What the Brain learned about the owner's interests, and the suggestions it held back because of it.
struct BrainInterestView: View {
    @Environment(AppStore.self) private var store
    @State var interest = DebugLoader<BrainReport.Interest>()
    @State var lookup = DebugLoader<BrainReport.Lookup>()
    @State var action = DebugAction()
    @State var subject = ""
    @State var wanted = ""
    @State var interested: Bool?
    var previewOwnerActions: Bool?

    var body: some View {
        DebugScreen(title: DebugText.interest, refresh: load) {
            DebugLoaded(load: interest, what: "load what interests you", retry: load, content: {
                ActionFailure(error: action.error)
                if let value = interest.value { content(value) }
            })
        }
        .loadOnce(interest, load)
    }

    private func load() async {
        await interest.load { try await store.debug { try await $0.brainInterest() } }
    }

    @ViewBuilder
    private func content(_ value: BrainReport.Interest) -> some View {
        DebugCard {
            Figures(
                .init(DebugText.interested, DebugFormat.number(value.counts.positive)),
                .init(DebugText.notInterested, DebugFormat.number(value.counts.negative))
            )
        }
        tryOut
        if !value.withheld.isEmpty {
            TitledList(DebugText.withheld) {
                ForEach(value.withheld, id: \.seq) { withheld($0) }
            }
        }
        TitledList(DebugText.signals) {
            Choices(
                options: [(nil, DebugText.allKinds), (true, DebugText.interested), (false, DebugText.notInterested)],
                selection: $interested
            )
            FilterField(label: DebugText.searchSignals, text: $wanted)
            let signals = value.signals.matching(wanted, interested: interested)
            if signals.isEmpty { EmptyNote(DebugText.nothing) }
            ForEach(Array(signals.enumerated()), id: \.offset) { _, signal in
                DebugCard {
                    CardTitle(signal.text)
                    TonePill(signal.polarity > 0 ? DebugText.interested : DebugText.notInterested, signal.polarity > 0 ? .good : .neutral)
                    if let note = signal.note?.filled { Secondary(note) }
                    Secondary("\(DebugFormat.humanized(signal.kind)) · \(DebugFormat.instant(signal.createdAt))")
                }
            }
        }
        if !value.decisions.isEmpty {
            TitledList(DebugText.decisions) {
                ForEach(value.decisions) { decision in DebugCard { DecisionBody(decision: decision) } }
            }
        }
    }

    private func withheld(_ suggestion: BrainReport.Withheld) -> some View {
        DebugCard {
            CardTitle(suggestion.title)
            if let note = suggestion.note?.filled { Secondary(note) }
            Secondary(DebugFormat.instant(suggestion.at))
            if store.offersOwnerActions(previewOwnerActions) {
                Button(DebugText.offerAgain) { offerAgain(suggestion.seq) }
                    .buttonStyle(.bordered)
                    .disabled(action.running)
            }
        }
    }

    /// Undoes withholding a suggestion, so it is offered after all.
    private func offerAgain(_ seq: Int) {
        Task {
            await action.run { _ = try await store.tasks?.undo(seq: seq) }
            await load()
        }
    }

    private var tryOut: some View {
        DebugCard {
            CardTitle(DebugText.lookup)
            Secondary(DebugText.lookupHint)
            HStack {
                TextField(DebugText.lookup, text: $subject)
                    .submitLabel(.search)
                    .onSubmit(search)
                Button(action: search) { Image(systemName: "magnifyingglass").frame(width: 44, height: 44) }
                    .accessibilityLabel(DebugText.lookup)
                    .disabled(subject.filled == nil || lookup.loading)
            }
            .padding(.leading, Theme.Spacing.md)
            .background(Theme.bgTertiary, in: .rect(cornerRadius: Theme.Radius.medium))
            if let error = lookup.error { ActionFailure(error: error) }
            if let found = lookup.value {
                if found.interested.isEmpty, found.notInterested.isEmpty { Secondary(DebugText.noMatch) }
                examples(DebugText.interested, found.interested)
                examples(DebugText.notInterested, found.notInterested)
            }
        }
    }

    private func search() {
        let text = subject.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        Task { await lookup.load(clear: true) { try await store.debug { try await $0.interestLookup(text) } } }
    }

    @ViewBuilder
    private func examples(_ title: String, _ examples: [BrainReport.Example]) -> some View {
        if !examples.isEmpty {
            Secondary(title)
            ForEach(Array(examples.enumerated()), id: \.offset) { _, example in
                Fact(example.text, DebugFormat.percent(example.similarity))
            }
        }
    }
}

/// The preferences and lessons the agent keeps for itself.
struct BrainNotesView: View {
    @Environment(AppStore.self) private var store
    @State var notes = DebugLoader<BrainReport.Notes>()
    @State var raw = false

    var body: some View {
        DebugScreen(title: DebugText.behavioralNotes, refresh: load) {
            DebugLoaded(load: notes, what: "load the behavioral notes", retry: load, content: {
                Secondary(DebugText.behavioralNotesHint)
                if let text = notes.value?.content.filled {
                    ReadableOrRaw(raw: $raw)
                    if raw { CodeBlock(text) } else { MarkdownView(text: text) }
                } else {
                    EmptyNote(DebugText.behavioralNotesEmpty)
                }
            })
        }
        .loadOnce(notes, load)
    }

    private func load() async {
        await notes.load { try await store.debug { try await $0.brainNotes() } }
    }
}

/// How often the Brain's notes were right, against how sure it was of them.
struct BrainCalibrationView: View {
    @Environment(AppStore.self) private var store
    @State var report = DebugLoader<BrainReport.Calibration>()

    var body: some View {
        DebugScreen(title: DebugText.calibration, refresh: load) {
            DebugLoaded(load: report, what: "load the calibration", retry: load, content: {
                let families = report.value?.families ?? []
                Secondary(DebugText.calibrationHint)
                if families.isEmpty { EmptyNote(DebugText.nothing) }
                ForEach(families, id: \.family) { family in
                    DebugCard {
                        CardTitle(title(family.family))
                        Secondary(DebugText.labelledN(DebugFormat.number(family.labeled), DebugFormat.number(family.total)))
                        if let error = family.ece { Fact(DebugText.expectedError, DebugFormat.percent(error)) }
                        // A band nothing was labelled in has no rate to state.
                        ForEach(family.bins.filter { $0.count >= 1 }, id: \.low) { bin in
                            Divider().overlay(Theme.border)
                            BodyText("\(DebugText.confidence) \(DebugFormat.percent(bin.low)) – \(DebugFormat.percent(bin.high))")
                            Fact(DebugText.samples, DebugFormat.number(bin.count))
                            Fact(DebugText.meanStated, DebugFormat.percent(bin.meanConfidence))
                            Fact(DebugText.observed, DebugFormat.percent(bin.empiricalCorrectness))
                            Fact(DebugText.gap, DebugFormat.percent(bin.gap))
                        }
                    }
                }
            })
        }
        .loadOnce(report, load)
    }

    private func load() async {
        await report.load { try await store.debug { try await $0.brainCalibration() } }
    }

    private func title(_ family: String) -> String {
        switch family {
        case "doc-annotation": DebugText.kindDocNote
        case "person-annotation": DebugText.kindPersonNote
        default: DebugFormat.humanized(family)
        }
    }
}
#endif
