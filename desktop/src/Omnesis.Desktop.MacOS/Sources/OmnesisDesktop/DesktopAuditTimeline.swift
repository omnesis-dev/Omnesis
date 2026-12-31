// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import Omnesis
import SwiftUI

/// Native menu items use the intrinsic image dimensions, ignoring a SwiftUI frame.
/// Size a copy so the timeline and detail views keep their original artwork.
@MainActor
func auditMenuImage(_ art: DesktopIdentityArt) -> NSImage? {
    guard let source = art.image, let original = DesktopIdentityImageCache.image(for: source),
          let icon = original.copy() as? NSImage else { return nil }
    let longest = max(original.size.width, original.size.height)
    guard longest > 0 else { return nil }
    icon.size = NSSize(width: original.size.width * 16 / longest, height: original.size.height * 16 / longest)
    icon.isTemplate = art.template
    return icon
}

/// What the Audit page shows of the timeline: the pinned items still waiting for the owner, and
/// the rest narrowed as the controls ask, as the portal's Audit timeline does.
enum DesktopAuditFeed {
    /// A held answer waits for the owner: it is pinned above the timeline, not listed in it.
    static func isWaiting(_ exchange: PrivacyExchangePresentation) -> Bool {
        exchange.outcome == .needsReview && exchange.approval?.status == .pending
    }

    static func entries(_ window: AuditTimelineWindow, filter: AuditTimelineFilter) -> [AuditTimelineEntry] {
        window.entries.filter { entry in
            switch entry.value {
            case .answer(let exchange): if isWaiting(exchange) { return false }
            case .review(let approval): if approval.status == "pending" { return false }
            case .direct, .activity: break
            }
            return filter.matches(entry)
        }
    }

    /// The pinned items: held answers and watch requests waiting for a decision, newest first.
    @MainActor
    static func waiting(_ model: AuditTimelineModel) -> [AuditTimelineEntry] {
        // A held answer older than the loaded ones is not in the window, and still waits.
        let loaded = model.window(for: .all).entries.filter { entry in
            switch entry.value {
            case .answer(let exchange): isWaiting(exchange)
            case .review(let approval): approval.status == "pending"
            case .direct, .activity: false
            }
        }
        let shown = Set(loaded.map(\.id))
        let waiting = model.heldBeyondLoaded + model.exchanges.filter(isWaiting)
        let older = waiting.map(AuditTimelineEntry.answer).filter { !shown.contains($0.id) }
        return loaded + older.sorted { $0.at > $1.at }
    }

    /// Whether recent privacy checks could not finish, so that more answers than usual wait for the owner. Nil when
    /// the library did not say, as one that predates the question does not.
    @MainActor
    static func reviewerTrouble(context: DesktopAPIContext) async -> Bool? {
        let health = try? await context.perform { try await DesktopApprovalCenter.privacy($0).getReviewerHealth() }
        return health.map { $0.status == .attention }
    }

    static func status(_ status: AuditTimelineStatus?) -> (DesktopStatusKind, String)? {
        guard let status else { return nil }
        let kind: DesktopStatusKind = switch status.tone {
        case .done: .ready
        case .kept, .neutral: .off
        case .failed: .failed
        case .review: .attention
        case .waiting: .working
        }
        return (kind, status.label)
    }

    static func time(_ milliseconds: Int64) -> String {
        Date(timeIntervalSince1970: Double(milliseconds) / 1000).formatted(date: .omitted, time: .shortened)
    }
}

/// Audit: every question an assistant asked, every document one read directly, and every watch
/// request and delivery, newest first, by day.
struct DesktopAuditView: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    /// A timeline handed in already loaded, for previews and tests; otherwise one is made for the
    /// current library connection.
    private let fixed: AuditTimelineModel?
    @State private var made: AuditTimelineModel?
    @State private var madeFor: UInt64?
    @State private var filter = AuditTimelineFilter()
    @State private var openedContext: DesktopAPIContext?
    @State private var openedExchange: PrivacyExchangePresentation?
    @State private var openedSession: DirectAuditSessionSummary?
    @State private var openedReview: PrivacySubscriptionApprovalSummary?
    @State private var openedHeld: PrivacyApprovalSummary?
    @State private var openedWatch: DesktopWatchSummary?
    /// Older pages are kept while they are shown, so the page stops refreshing by itself.
    @State private var lookingBack = false
    @State private var reviewerTrouble = false

    @MainActor init(timeline: AuditTimelineModel? = nil) {
        fixed = timeline
    }

    private var timeline: AuditTimelineModel? {
        fixed ?? (madeFor == store.apiContextEpoch ? made : nil)
    }

    var body: some View {
        DesktopPage(title: "Audit", subtitle: "What assistants asked, read and watched, and what left your library.") {
            if lookingBack {
                Button("Show Newest") { refresh(reset: true) }.buttonStyle(DesktopButtonStyle())
                    .accessibilityIdentifier("audit-show-newest")
            }
        } content: {
            if reviewerTrouble {
                DesktopStatusCard(
                    kind: .attention,
                    title: "Some recent privacy checks could not finish. Those answers stay here until you review them."
                ).accessibilityIdentifier("audit-reviewer-trouble")
            }
            if let timeline {
                DesktopAuditTimelineContent(timeline: timeline, filter: $filter, open: open, loadOlder: loadOlder)
            } else {
                DesktopLoadingRows(count: 5)
            }
        }
        .desktopPage(item: $openedExchange, onDismiss: {
            openedContext = nil
            if !lookingBack { refresh(reset: false) }
        }) { exchange in
            DesktopAuditExchangeView(exchange: exchange, context: openedContext).environment(store)
        }
        .desktopPage(item: $openedSession, onDismiss: { refresh(reset: false) }) { session in
            DesktopDirectSessionView(session: session).environment(store)
        }
        .desktopPage(item: $openedReview, onDismiss: { refresh(reset: false) }) { review in
            DesktopWatchRequestView(request: review).environment(store)
        }
        .desktopPage(item: $openedHeld, onDismiss: { refresh(reset: false) }) { approval in
            DesktopHeldAnswerView(approval: approval).environment(store)
        }
        .desktopPage(item: $openedWatch, onDismiss: { refresh(reset: false) }) { DesktopWatchView(watch: $0).environment(store) }
        .task(id: store.apiContextEpoch) {
            if let context = store.apiContext { await DesktopAssistantMarks.shared.load(context) }
        }
        .task(id: store.apiContextEpoch) {
            reviewerTrouble = false
            guard let context = store.apiContext else { return }
            while !Task.isCancelled, context.isCurrent {
                // The timeline is as good without this answer, so a failed read keeps what is shown.
                let trouble = await DesktopAuditFeed.reviewerTrouble(context: context)
                guard !Task.isCancelled, context.isCurrent else { return }
                if let trouble { reviewerTrouble = trouble }
                do { try await Task.sleep(for: .seconds(30)) } catch { break }
            }
        }
        .task(id: store.apiContextEpoch) {
            guard fixed == nil else { return }
            guard let context = store.apiContext else {
                made = nil
                madeFor = nil
                return
            }
            // Returning from detail must keep the selected page of history and its loaded rows.
            let model: AuditTimelineModel
            if let made, madeFor == context.id {
                model = made
            } else {
                model = AuditTimelineModel(loaders: .gateway(
                    privacy: DesktopApprovalCenter.privacy(context.api),
                    watches: DesktopApprovalCenter.watches(context.api),
                    watchesEnabled: store.approvals.features.watches
                ), heldLimit: AuditTimelineModel.pageSize)
                made = model
                madeFor = context.id
                filter = AuditTimelineFilter()
                lookingBack = false
            }
            while !Task.isCancelled, context.isCurrent {
                if !lookingBack { await model.refresh() }
                let inFlight = model.exchanges.contains { $0.outcome == .checking || $0.outcome == .needsReview || $0.outcome == .ready }
                do { try await Task.sleep(for: .seconds(inFlight ? 5 : 30)) } catch { break }
            }
        }
        .onChange(of: scenePhase) { if scenePhase == .active, !lookingBack { refresh(reset: false) } }
    }

    private func open(_ entry: AuditTimelineEntry) {
        switch entry.value {
        case .answer(let exchange):
            if DesktopAuditFeed.isWaiting(exchange), let id = exchange.approval?.id,
               let held = store.approvals.answers.first(where: { $0.id == id }) {
                openedHeld = held
            } else {
                openedContext = store.apiContext
                openedExchange = exchange
            }
        case .direct(let session): openedSession = session
        case .review(let approval): openedReview = approval
        case .activity(let item):
            if let id = item.watchId { openedWatch = DesktopWatchSummary(id: id, title: item.watch?.label ?? "Watch") }
        }
    }

    private func loadOlder(_ kind: AuditTimelineKind) {
        guard let timeline else { return }
        lookingBack = true
        Task { await timeline.loadOlder(for: kind) }
    }

    private func refresh(reset: Bool) {
        guard let timeline else { return }
        if reset { lookingBack = false }
        Task { await timeline.refresh() }
    }
}

/// The timeline itself: the kind, agent and outcome controls, the pinned items, the days, and
/// the way further back.
struct DesktopAuditTimelineContent: View {
    let timeline: AuditTimelineModel
    @Binding var filter: AuditTimelineFilter
    let open: (AuditTimelineEntry) -> Void
    let loadOlder: (AuditTimelineKind) -> Void

    private var kind: AuditTimelineKind {
        timeline.kinds.contains(filter.kind) ? filter.kind : .all
    }

    var body: some View {
        let window = timeline.window(for: kind)
        let rows = DesktopAuditFeed.entries(window, filter: narrowing)
        let waiting = DesktopAuditFeed.waiting(timeline)
        controls
        if !timeline.isLoaded(kind) {
            DesktopLoadingRows(count: 5)
        } else {
            failures
            if !waiting.isEmpty {
                DesktopSection(title: "Waiting for you") {
                    DesktopRowList(items: waiting) { entry in DesktopAuditEntryRow(entry: entry, showsKind: true) { open(entry) } }
                }
            }
            if rows.isEmpty {
                empty(canLookBack: !window.next.isEmpty)
            } else {
                ForEach(auditTimelineDays(rows)) { day in
                    DesktopSection(title: day.heading) {
                        DesktopRowList(items: day.entries) { entry in
                            DesktopAuditEntryRow(entry: entry, showsKind: kind == .all) { open(entry) }
                        }
                    }
                }
            }
            if !window.next.isEmpty { older(window) }
            footnotes(window)
        }
    }

    private var narrowing: AuditTimelineFilter {
        var narrowing = filter
        narrowing.kind = kind
        return narrowing
    }

    @ViewBuilder
    private var controls: some View {
        let agents = timeline.agents
        let marks = agentMarks
        HStack(spacing: DesktopDesignTokens.Space.small) {
            if timeline.kinds.count > 1 {
                Picker("Show", selection: Binding(get: { kind }, set: { filter.kind = $0 })) {
                    ForEach(timeline.kinds) { option in Text(option.label).tag(option) }
                }
                .pickerStyle(.segmented).labelsHidden().fixedSize()
                .accessibilityIdentifier("audit-kind")
            }
            if agents.count > 1 || filter.agent != nil {
                Menu {
                    Button("All assistants") { filter.agent = nil }
                    Divider()
                    ForEach(agents, id: \.self) { name in
                        Button { filter.agent = name } label: {
                            if let art = marks[name], let icon = auditMenuImage(art) {
                                Label { Text(name) } icon: { Image(nsImage: icon) }
                            } else {
                                Text(name)
                            }
                        }
                    }
                } label: {
                    Label(filter.agent ?? "All assistants", systemImage: "person.crop.circle")
                }
                .menuStyle(.borderlessButton).fixedSize()
                .accessibilityIdentifier("audit-agent")
            }
            Spacer()
        }
        if kind == .answer {
            HStack(spacing: 6) {
                ForEach(PrivacyFeedFilter.allCases) { option in
                    DesktopFilterChip(title: option.label, selected: filter.outcome == option) { filter.outcome = option }
                }
            }
            .accessibilityIdentifier("audit-outcome")
        }
    }

    private var agentMarks: [String: DesktopIdentityArt] {
        var marks: [String: DesktopIdentityArt] = [:]
        for source in timeline.sources {
            for entry in timeline.stream(source).entries where marks[entry.agent] == nil {
                let art = DesktopAuditEntryRow.art(for: entry.value)
                if art.image != nil { marks[entry.agent] = art }
            }
        }
        return marks
    }

    private var failures: some View {
        ForEach(timeline.activeSources(for: kind).filter { timeline.stream($0).error != nil }, id: \.self) { source in
            DesktopStatusCard(kind: .failed, title: "Your \(Self.label(source)) could not be read.") {
                DesktopActionButton(title: "Try Again", workingTitle: "Trying…") {
                    await timeline.refresh(source)
                }
            }
        }
    }

    private func empty(canLookBack: Bool) -> some View {
        let narrowed = canLookBack || filter.agent != nil || (kind == .answer && filter.outcome != .all)
        let title = if narrowed {
            "No matching activity loaded"
        } else {
            switch kind {
            case .direct: "No direct reads recorded"
            case .answer: "Nothing has left your library"
            case .all, .watches: "No activity recorded"
            }
        }
        return DesktopEmptyState(
            symbol: "checkmark.shield",
            title: title,
            message: canLookBack ? "Load older activity to look further back."
                : "Questions, direct reads and watch activity appear here as assistants use Omnesis."
        )
    }

    private func older(_ window: AuditTimelineWindow) -> some View {
        let loading = window.next.contains { timeline.stream($0).loadingMore }
        return Button { loadOlder(kind) } label: {
            HStack(spacing: DesktopDesignTokens.Space.small) {
                if loading { DesktopActivityIndicator().controlSize(.small) }
                Text(loading ? "Loading older activity…" : "Load Older Activity")
            }
        }
        .buttonStyle(DesktopButtonStyle()).disabled(loading)
        .accessibilityIdentifier("audit-older")
    }

    @ViewBuilder
    private func footnotes(_ window: AuditTimelineWindow) -> some View {
        ForEach(window.next.filter { timeline.stream($0).loadMoreError != nil }, id: \.self) { source in
            DesktopInlineFailure(message: "Older \(Self.label(source)) could not be read. Try again.")
        }
        if timeline.activeSources(for: kind).contains(.direct), timeline.stream(.direct).capped, window.boundary > Int64.min {
            Text("Direct history keeps its \(AuditTimelineModel.directLimit) most recent sessions. The timeline shows activity newer than "
                + "\(Date(timeIntervalSince1970: Double(window.boundary) / 1000).formatted(date: .long, time: .shortened)).")
                .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    static func label(_ source: AuditTimelineSource) -> String {
        switch source {
        case .answer: "answers"
        case .direct: "direct reads"
        case .reviews: "watch requests"
        case .watches: "watch activity"
        }
    }
}

/// One timeline row: what happened, who did it, when, and how it ended.
struct DesktopAuditEntryRow: View {
    let entry: AuditTimelineEntry
    let showsKind: Bool
    let action: () -> Void

    /// Use the same reported identity for the filter and the row, including watch events.
    static func art(for value: AuditTimelineValue) -> DesktopIdentityArt {
        switch value {
        case .answer(let exchange): return DesktopAssistantBrand.art(for: exchange.externalAgent)
        case .direct(let session): return DesktopAssistantBrand.art(for: session.clientName)
        case .review(let approval):
            let mark = DesktopAssistantBrand.art(for: approval.integration)
            return mark.image == nil ? DesktopIdentityArt(symbol: "eye") : mark
        case .activity(let item):
            let mark = DesktopAssistantBrand.art(for: item.connection.externalAgent)
            return mark.image == nil ? DesktopIdentityArt(symbol: "bell") : mark
        }
    }

    var body: some View {
        switch entry.value {
        case .answer(let exchange):
            DesktopListRow(
                title: exchange.question,
                detail: line([showsKind ? "Answer" : nil, externalAgentNarrativeName(exchange.externalAgent),
                              privacyExternalAgentFacts(exchange.externalAgent).connection, privacyFeedFiringDetail(exchange)]),
                art: Self.art(for: entry.value),
                status: DesktopAuditOutcome.status(exchange.outcome),
                action: action
            ).accessibilityIdentifier("audit-exchange-\(exchange.id)")
        case .direct(let session):
            DesktopListRow(
                title: "\(directAuditAgentName(session)) read your library",
                detail: line([
                    showsKind ? "Direct" : nil,
                    directAuditSessionLabel(session),
                    directAuditCallCountLabel(session.eventCount),
                ]),
                art: Self.art(for: entry.value),
                action: action
            ).accessibilityIdentifier("audit-direct-\(session.id)")
        case .review(let approval):
            DesktopListRow(
                title: watchReviewSentence(approval),
                detail: line([showsKind ? "Watch" : nil, watchReviewSummary(approval)]),
                art: Self.art(for: entry.value),
                status: DesktopAuditFeed.status(watchReviewStatus(approval)),
                action: action
            ).accessibilityIdentifier("audit-review-\(approval.id)")
        case .activity(let item):
            let display = watchActivityDisplay(item)
            DesktopListRow(
                title: display.sentence,
                detail: line([showsKind ? "Watch" : nil, display.detail]),
                art: Self.art(for: entry.value),
                status: DesktopAuditFeed.status(display.status),
                action: item.watchId == nil ? nil : action
            ).accessibilityIdentifier("audit-activity-\(item.id)")
        }
    }

    private func line(_ parts: [String?]) -> String {
        (parts.compactMap { $0 } + [DesktopAuditFeed.time(entry.at)]).joined(separator: " · ")
    }
}
