// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Where a Debug screen can lead.
enum DebugRoute: Hashable {
    case health, calendar, data, activity, brain, watches, graph
    case sql(DebugStore, String?)
    case table(DebugStore, String)
    case watch(String)
    case runs, run(String), transcript(String)
    case knowledge, page(String), brainTask(String), retiredTask(String)
    case observations, observation(String), morningBrief, wouldPush
    case maintenance, batch(String), pendingWork(Knowledge.Work)
    case decisions, decision(String)
    case history, spend, interest, calibration, notes
    case document(String, title: String?)
    case person(String, name: String?)
    case task(String)
}

/// The screen a `DebugRoute` names, built only once it is opened.
struct DebugDestination: View {
    @Environment(AppStore.self) private var store
    let route: DebugRoute

    var body: some View {
        switch route {
        case .health: DebugHealthView()
        case .calendar: DebugCalendarView()
        case .sql(let database, let sql): DebugSqlView(editor: SqlEditor(store: database, sql: sql))
        case .data: DebugDataView()
        case .table(let database, let name): DebugTableView(database: database, name: name)
        case .activity: DebugActivityView()
        case .watches: DebugWatchesView()
        case .watch(let id): DebugWatchView(id: id)
        case .graph: DebugGraphView()
        case .document(let id, let title): DocumentDetailView(documentId: id, presetTitle: title)
        case .person(let id, let name): PersonDetailView(personId: id, presetName: name)
        case .task(let id): TaskHistoryView(model: TasksModel(service: store.tasks), taskId: id)
        default: brain
        }
    }

    @ViewBuilder
    private var brain: some View {
        switch route {
        case .runs: BrainRunsView()
        case .run(let id): BrainRunView(id: id)
        case .transcript(let fileName): BrainTranscriptView(fileName: fileName)
        case .knowledge: BrainKnowledgeView()
        case .page(let id): KnowledgePageView(id: id)
        case .brainTask(let id): BrainTaskView(id: id)
        case .retiredTask(let id): RetiredTaskView(id: id)
        case .observations: BrainObservationsView()
        case .observation(let id): BrainObservationView(id: id)
        case .morningBrief: BrainMorningBriefView()
        case .wouldPush: BrainWouldPushView()
        case .maintenance: BrainMaintenanceView()
        case .batch(let id): BrainBatchView(id: id)
        case .pendingWork(let group): PendingWorkView(group: group)
        case .decisions: BrainDecisionsView()
        case .decision(let id): BrainDecisionView(id: id)
        case .history: BrainHistoryView()
        case .spend: BrainSpendView()
        case .interest: BrainInterestView()
        case .calibration: BrainCalibrationView()
        case .notes: BrainNotesView()
        default: BrainOverviewView()
        }
    }
}

/// A section of the Debug area, in the order it is listed.
enum DebugSection: CaseIterable {
    case health, calendar, sql, data, activity, brain, watches, graph

    /// The Brain and the watch engine are listed only while the owner has them switched on.
    static func offered(brain: Bool, watches: Bool) -> [DebugSection] {
        allCases.filter {
            switch $0 {
            case .brain: brain
            case .watches: watches
            default: true
            }
        }
    }

    var route: DebugRoute {
        switch self {
        case .health: .health
        case .calendar: .calendar
        case .sql: .sql(.sqlite, nil)
        case .data: .data
        case .activity: .activity
        case .brain: .brain
        case .watches: .watches
        case .graph: .graph
        }
    }

    var symbol: String {
        switch self {
        case .health: "stethoscope"
        case .calendar: "calendar"
        case .sql: "terminal"
        case .data: "tablecells"
        case .activity: "waveform.path.ecg"
        case .brain: "brain"
        case .watches: "eye"
        case .graph: "point.3.connected.trianglepath.dotted"
        }
    }

    var title: String {
        switch self {
        case .health: DebugText.health
        case .calendar: DebugText.calendar
        case .sql: DebugText.sql
        case .data: DebugText.data
        case .activity: DebugText.activity
        case .brain: DebugText.brain
        case .watches: DebugText.watches
        case .graph: DebugText.graph
        }
    }

    var subtitle: String {
        switch self {
        case .health: DebugText.healthSub
        case .calendar: DebugText.calendarSub
        case .sql: DebugText.sqlSub
        case .data: DebugText.dataSub
        case .activity: DebugText.activitySub
        case .brain: DebugText.brainSub
        case .watches: DebugText.watchesSub
        case .graph: DebugText.graphSub
        }
    }
}

/// The Debug area: what the portal's Debug page and calendar show, read on a phone.
struct DebugHubView: View {
    @Environment(AppStore.self) private var store
    /// Set by previews, which have no gateway to say which sections are on.
    var previewSections: [DebugSection]?

    private var sections: [DebugSection] {
        previewSections ?? DebugSection.offered(
            brain: store.experimentalEnabled && store.brainEnabled,
            watches: store.watchesEnabled
        )
    }

    var body: some View {
        DebugScreen(title: DebugText.title) {
            DebugCard {
                ForEach(sections, id: \.self) { section in
                    if section != sections.first { Divider().overlay(Theme.border) }
                    DebugLink(route: section.route) { row(section) }
                }
            }
        }
    }

    private func row(_ section: DebugSection) -> some View {
        HStack(spacing: Theme.Spacing.lg) {
            Image(systemName: section.symbol)
                .scaledFont(size: 18)
                .foregroundStyle(Theme.accent)
                .frame(width: 28)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(section.title).scaledFont(size: 16).foregroundStyle(Theme.textPrimary)
                Secondary(section.subtitle)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Chevron()
        }
        .frame(minHeight: 52)
        .contentShape(.rect)
    }
}
#endif
