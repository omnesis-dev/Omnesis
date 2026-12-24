// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// A task as the Brain holds it: what it rests on, what is planned for it, and every change made to it.
struct BrainTaskView: View {
    @Environment(AppStore.self) private var store
    let id: String
    @State var detail = DebugLoader<Brain.TaskDetail>()
    /// What the Brain wrote about the task, for the tasks it wrote about.
    @State var page = DebugLoader<Knowledge.Node>()
    @State var observations = DebugPager<Brain.Observation>()
    @State var scheduled = DebugPager<Brain.Run>()
    @State var ledger = DebugPager<Brain.LedgerEntry>()

    var body: some View {
        DebugScreen(title: DebugText.brainTask, refresh: load) {
            DebugLoaded(load: detail, what: "load this task", retry: load, content: {
                if let value = detail.value { content(value) }
            })
        }
        .loadOnce(detail, load)
    }

    private func load() async {
        async let task: Void = detail.load { try await store.debug { try await $0.brainTask(id: id) } }
        async let written: Void = page.load { try await store.debug { try await $0.knowledgeNode(id: id) } }
        async let related: Void = observations.reload(fetchObservations)
        async let planned: Void = scheduled.reload(fetchScheduled)
        async let changes: Void = ledger.reload(fetchLedger)
        _ = await (task, written, related, planned, changes)
    }

    private func fetchObservations(_ cursor: String?) async throws -> DebugListPage<Brain.Observation> {
        try await store.debug { try await $0.brainTaskObservations(id: id, cursor: cursor) }
    }

    private func fetchScheduled(_ cursor: String?) async throws -> DebugListPage<Brain.Run> {
        try await store.debug { try await $0.brainTaskScheduled(id: id, cursor: cursor) }
    }

    private func fetchLedger(_ cursor: String?) async throws -> DebugListPage<Brain.LedgerEntry> {
        try await store.debug { try await $0.brainTaskLedger(id: id, cursor: cursor) }
    }

    @ViewBuilder
    private func content(_ detail: Brain.TaskDetail) -> some View {
        facts(detail)
        links(detail.loop)
        TitledList(DebugText.observations) {
            DebugPaged(
                pager: observations, what: "load this task", empty: DebugText.noLoopObservations, fetch: fetchObservations
            ) { observation in
                DebugLink(route: .observation(observation.id)) {
                    DebugCard { CardTitle(observation.summary, chevron: true) { StateText.pill(observation.state) } }
                }
            }
        }
        TitledList(DebugText.loopScheduled) {
            DebugPaged(pager: scheduled, what: "load this task", empty: DebugText.noneQueued, fetch: fetchScheduled) { run in
                DebugCard { LinkRow(title: DebugFormat.instant(run.fireAt), route: .run(run.id)) }
            }
        }
        TitledList(DebugText.loopLedger) {
            DebugPaged(pager: ledger, what: "load this task", empty: DebugText.noLedger, fetch: fetchLedger) { entry in
                DebugLink(route: .run(entry.runId)) {
                    DebugCard {
                        CardTitle(entry.note, chevron: true)
                        Secondary("#\(entry.seq) · \(DebugFormat.instant(entry.at))")
                    }
                }
            }
        }
        DebugCard {
            Fact(DebugText.confidence, DebugFormat.percent(detail.loop.confidence))
            Fact(DebugText.importance, DebugFormat.percent(detail.loop.importance))
            Fact(DebugText.lastDecayCheck, DebugFormat.instant(detail.loop.lastDecayCheck))
            Fact(DebugText.decayChecks, DebugFormat.number(detail.loop.decayCheckCount))
        }
    }

    private func facts(_ detail: Brain.TaskDetail) -> some View {
        let task = detail.loop
        return DebugCard {
            CardTitle(task.title.filled ?? task.id) { StateText.pill(task.state) }
            if let text = task.description.filled { BodyText(text) }
            Fact(DebugText.kindDeadline, BrainDeadline(task.deadline)?.label ?? DebugText.notSet)
            Fact(DebugText.created, DebugFormat.instant(task.createdAt))
            Fact(DebugText.updated, DebugFormat.instant(task.lastUpdate))
            if let run = task.createdByRun.filled {
                FactLink(
                    label: DebugText.createdByRun,
                    value: detail.provenance?.workflow?.label.filled ?? run,
                    route: .run(run)
                )
            }
            if let model = detail.provenance?.modelId?.filled { Fact(DebugText.model, model) }
            if page.hasValue { LinkRow(title: DebugText.readPage, route: .page(task.id)) }
            LinkRow(title: DebugText.openInTasks, route: .task(task.id))
        }
    }

    @ViewBuilder
    private func links(_ task: Brain.Task) -> some View {
        if !(task.actors.isEmpty && task.involved.isEmpty && task.docs.isEmpty && task.blockedBy.isEmpty) {
            DebugCard {
                references(DebugText.actors, task.actors) { person in person.name.map { ($0, .person(person.id, name: $0)) } }
                references(DebugText.involved, task.involved) { person in person.name.map { ($0, .person(person.id, name: $0)) } }
                // A document that is gone comes back without a title.
                references(DebugText.documents, task.docs) { doc in doc.title.map { ($0, .document(doc.id, title: $0)) } }
                references(DebugText.blockedBy, task.blockedBy.map { Brain.Reference(id: $0) }) { ($0.id, .brainTask($0.id)) }
            }
        }
    }

    @ViewBuilder
    private func references(
        _ title: String,
        _ items: [Brain.Reference],
        opens: @escaping (Brain.Reference) -> (String, DebugRoute)?
    )
        -> some View {
        if !items.isEmpty {
            Secondary(title)
            ForEach(items, id: \.id) { item in
                if let (name, route) = opens(item) { LinkRow(title: name, route: route) } else { BodyText(item.id) }
            }
        }
    }
}

/// What is left of a task that was retired.
struct RetiredTaskView: View {
    @Environment(AppStore.self) private var store
    let id: String
    @State var task = DebugLoader<Knowledge.Item>()

    var body: some View {
        DebugScreen(title: DebugText.brainTask, refresh: load) {
            DebugLoaded(load: task, what: "load this task", retry: load, content: {
                if let task = task.value { content(task) }
            })
        }
        .loadOnce(task, load)
    }

    private func load() async {
        await task.load { try await store.debug { try await $0.retiredTask(id: id) } }
    }

    @ViewBuilder
    private func content(_ task: Knowledge.Item) -> some View {
        Notice(DebugText.retiredNote)
        DebugCard {
            CardTitle(task.title.filled ?? task.id) { if let state = task.state { StateText.pill(state) } }
            if let text = task.plainText.filled { BodyText(text) }
            Fact(DebugText.kindDeadline, task.deadline?.label ?? DebugText.notSet)
            Fact(DebugText.importance, DebugFormat.percent(task.importance))
            Fact(DebugText.recurrences, DebugFormat.decimal(task.number("recurrenceCount") ?? 0, digits: 0))
            if let days = task.number("cadenceDays") { Fact(DebugText.cadence, DebugFormat.duration(ms: days * 86_400_000)) }
            Fact(DebugText.created, DebugFormat.instant(task.instant("createdAt")))
            Fact(DebugText.statusRetired, DebugFormat.instant(task.instant("retiredAt")))
        }
    }
}
#endif
