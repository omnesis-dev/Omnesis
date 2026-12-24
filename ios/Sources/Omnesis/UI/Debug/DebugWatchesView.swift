// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The watch engine's health, and every watch it runs.
struct DebugWatchesView: View {
    @Environment(AppStore.self) private var store
    @State var report = DebugLoader<WatchEngine.Report>()
    @State var watches = DebugLoader<WatchEngine.Watches>()

    var body: some View {
        DebugScreen(title: DebugText.watches, refresh: load) {
            if report.stale { Notice(DebugText.stale, tint: Theme.warning) }
            if let report = report.value { engine(report) }
            SectionTitle(DebugText.watches)
            DebugLoaded(load: watches, what: "load the watches", retry: load, content: {
                if let list = watches.value {
                    if list.watches.isEmpty { EmptyNote(DebugText.noWatches) }
                    ForEach(list.watches) { watch in
                        DebugLink(route: .watch(watch.id)) { card(watch, journalHead: list.journalHead) }
                    }
                }
            })
        }
        .pollWhileVisible(every: .seconds(5), load)
    }

    private func load() async {
        async let engine: Void = report.load { try await store.debug { try await $0.watchReport() } }
        async let list: Void = watches.load { try await store.debug { try await $0.watches() } }
        _ = await (engine, list)
    }

    private func card(_ watch: WatchEngine.Watch, journalHead: Int) -> some View {
        DebugCard {
            CardTitle(watch.title, chevron: true) { watch.pill }
            if let note = watch.note?.filled { Secondary(note, tint: Theme.warning).lineLimit(2) }
            Secondary(DebugText.firingsN(DebugFormat.number(watch.firings)))
            let behind = watch.behind(journalHead: journalHead)
            if behind > 0 { Secondary(DebugText.behindN(DebugFormat.number(behind))) }
        }
    }

    private func engine(_ report: WatchEngine.Report) -> some View {
        let health = report.health
        return DebugCard {
            CardTitle(DebugText.engine)
            if health.liveness.stalled || health.alarm.map({ $0 != .null }) == true {
                // The gateway's own words for what is wrong, when it gave any.
                Notice(health.alarm?.text?.filled ?? DebugText.engineStalled, tint: Theme.danger)
            } else {
                Secondary(DebugText.engineHealthy)
            }
            Figures(
                .init(DebugText.active, DebugFormat.number(health.active)),
                .init(DebugText.paused, DebugFormat.number(health.paused)),
                .init(DebugText.stopped, DebugFormat.number(health.stopped.total))
            )
            Disclosure(DebugText.details) {
                Fact(DebugText.lastEvaluated, DebugFormat.instant(health.liveness.lastEvaluatedAt))
                Fact(DebugText.evalP50, DebugFormat.duration(ms: report.evaluation.p50Ms))
                Fact(DebugText.evalP95, DebugFormat.duration(ms: report.evaluation.p95Ms))
                Fact(DebugText.journalHead, DebugFormat.number(report.journalHead))
                Fact(DebugText.journalEvents, DebugFormat.number(report.journalEvents))
                Fact(DebugText.compiles, DebugFormat.number(report.compiles.running))
                Fact(DebugText.judgeCalls, DebugFormat.number(report.judge.calls))
                Fact(DebugText.deliveries, deliveries(report.delivery))
                readiness(DebugText.judge, report.judge)
                readiness(DebugText.decisionModel, report.decision)
            }
        }
    }

    private func deliveries(_ deliveries: WatchEngine.Deliveries) -> String {
        let attempted = DebugFormat.number(deliveries.attempted)
        return deliveries.dailyCap.map { DebugText.ofLimit(attempted, DebugFormat.number($0)) } ?? attempted
    }

    @ViewBuilder
    private func readiness(_ label: String, _ model: WatchEngine.Readiness) -> some View {
        Fact(label, model.loadable ? DebugText.available : DebugText.unavailable)
        if !model.loadable, let reason = model.reason?.filled { Secondary(reason) }
    }
}

extension WatchEngine.Watch {
    fileprivate var pill: TonePill {
        switch status {
        case "active": TonePill(DebugText.active, .good)
        case "paused": TonePill(DebugText.paused, .neutral)
        case "stopped", "retired": TonePill(DebugText.stopped, .bad)
        default: TonePill(DebugFormat.humanized(status), .neutral)
        }
    }
}

/// One watch: its steps, what they hold now, what they made of each event, and what the judge was asked.
struct DebugWatchView: View {
    @Environment(AppStore.self) private var store
    let id: String
    @State var watch = DebugLoader<WatchEngine.Watch>()
    @State var live = DebugLoader<WatchEngine.State>()
    @State var history = DebugLoader<[WatchEngine.Path]>()
    @State var judge = DebugLoader<[WatchEngine.Exchange]>()

    var body: some View {
        DebugScreen(title: watch.value?.title ?? DebugText.watches, refresh: load) {
            if watch.unsupported {
                // The list came from the same gateway, so a watch it lacks was deleted.
                EmptyNote(DebugText.watchGone)
            } else {
                DebugLoaded(load: watch, what: "load this watch", retry: load, content: {
                    if let watch = watch.value { content(watch) }
                })
            }
        }
        .pollWhileVisible(every: .seconds(5), load)
    }

    private func load() async {
        async let definition: Void = watch.load { try await store.debug { try await $0.watch(id: id) } }
        async let state: Void = live.load { try await store.debug { try await $0.watchState(id: id) } }
        async let paths: Void = history.load { try await store.debug { try await $0.watchHistory(id: id) } }
        async let exchanges: Void = judge.load { try await store.debug { try await $0.judgeExchanges(id: id) } }
        _ = await (definition, state, paths, exchanges)
    }

    @ViewBuilder
    private func content(_ watch: WatchEngine.Watch) -> some View {
        DebugCard {
            CardTitle(watch.title) { watch.pill }
            if let note = watch.note?.filled { Notice(note, tint: Theme.warning) }
            if let request = watch.request?.filled {
                Secondary(DebugText.request)
                BodyText(request)
            }
        }
        let steps = WatchStep.steps(of: watch.dsl)
        if !steps.isEmpty {
            TitledList(DebugText.steps) {
                ForEach(steps, id: \.id) { step in
                    DebugCard {
                        CardTitle(step.id) { TonePill(step.type, .neutral) }
                        if !step.inputs.isEmpty { Fact(DebugText.inputs, step.inputs.joined(separator: ", ")) }
                        Disclosure(DebugText.details) { CodeBlock(step.definition.pretty) }
                    }
                }
            }
        }
        TitledList(DebugText.liveState) {
            DebugLoaded(load: live, what: "load what this watch holds", retry: load, content: {
                if let state = live.value { WatchHoldings(state: state) }
            })
        }
        TitledList(DebugText.whatItDid) {
            DebugLoaded(load: history, what: "load what this watch did", retry: load, content: {
                let paths = history.value ?? []
                if paths.isEmpty { EmptyNote(DebugText.didNothing) }
                ForEach(paths, id: \.seq) { WatchPathCard(path: $0) }
            })
        }
        exchanges
        if let definition = watch.dsl {
            DebugCard { Disclosure(DebugText.raw) { CodeBlock(definition.pretty) } }
        }
    }

    @ViewBuilder
    private var exchanges: some View {
        if let exchanges = judge.value, !exchanges.isEmpty {
            TitledList(DebugText.judgeQuestions) {
                ForEach(Array(exchanges.enumerated()), id: \.offset) { _, exchange in
                    DebugCard {
                        CardTitle(exchange.subject.filled ?? exchange.nodeId) {
                            TonePill(DebugFormat.humanized(exchange.verdict), .neutral)
                        }
                        Secondary("\(DebugFormat.instant(exchange.at)) · \(DebugFormat.duration(ms: exchange.ms))")
                        Disclosure(DebugText.judgedInput) { CodeBlock(exchange.prompt) }
                        Disclosure(DebugText.judgedOutput) { CodeBlock(exchange.reply) }
                    }
                }
            }
        }
    }
}

/// The keys, timers and postponed documents a watch keeps between events.
private struct WatchHoldings: View {
    let state: WatchEngine.State

    var body: some View {
        let held = state.nodes.filter { !$0.instances.isEmpty }
        if held.isEmpty, state.timers.isEmpty, state.parked.isEmpty { EmptyNote(DebugText.liveEmpty) }
        ForEach(held, id: \.id) { node in
            DebugCard {
                CardTitle(node.id) { TonePill(node.type, .neutral) }
                ForEach(Array(node.instances.enumerated()), id: \.offset) { _, cell in
                    Fact(cell.keyLabel.filled ?? "#\(cell.instance)", DebugFormat.humanized(cell.state))
                    if let deadline = cell.deadlineAt { Fact(DebugText.due, DebugFormat.instant(deadline)) }
                    if let fired = cell.lastFiredAt { Fact(DebugText.fired, DebugFormat.instant(fired)) }
                }
            }
        }
        if !state.timers.isEmpty {
            DebugCard {
                CardTitle(DebugText.due)
                ForEach(Array(state.timers.enumerated()), id: \.offset) { _, timer in
                    Fact(
                        [timer.nodeId, timer.keyLabel].compactMap(\.filled).joined(separator: " · "),
                        DebugFormat.instant(timer.dueAt),
                        tint: timer.overdue ? Theme.warning : Theme.textPrimary
                    )
                }
            }
        }
        ForEach(Array(state.parked.enumerated()), id: \.offset) { _, parked in
            DebugCard {
                CardTitle(parked.nodeId)
                if let failure = parked.failure?.filled { Notice(failure, tint: Theme.warning) }
                Secondary("\(DebugText.eventN(DebugFormat.number(parked.seq))) · \(DebugFormat.instant(parked.at))")
                if let document = parked.docId.filled {
                    LinkRow(title: DebugText.openDocument, route: .document(document, title: nil))
                }
            }
        }
    }
}

/// One event of the journal, and what the watch made of it.
private struct WatchPathCard: View {
    let path: WatchEngine.Path

    var body: some View {
        DebugCard {
            CardTitle(DebugFormat.capitalized(DebugText.eventN(DebugFormat.number(path.seq)))) {
                path.firings.isEmpty
                    ? TonePill(DebugFormat.humanized(path.outcome), .neutral)
                    : TonePill(DebugText.fired, .active)
            }
            Secondary(DebugFormat.instant(path.at))
            ForEach(Array(path.firings.enumerated()), id: \.offset) { _, firing in
                ForEach(firing.documents, id: \.id) { document in
                    LinkRow(title: document.title?.filled ?? document.id, route: .document(document.id, title: document.title))
                }
                if let error = firing.delivery?.error?.filled { Notice(error, tint: Theme.danger) }
            }
            if !path.nodes.isEmpty {
                Disclosure(DebugText.steps) {
                    ForEach(Array(path.nodes.enumerated()), id: \.offset) { _, step in
                        Fact(step.nodeId, DebugFormat.humanized(step.verdict))
                        if let detail = (step.failure ?? step.detail)?.filled { Secondary(detail) }
                    }
                }
            }
        }
    }
}
#endif
