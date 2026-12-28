// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// One firing in full: what happened, where it went, and what the agent asked
/// Omnesis about it. A firing nothing was sent for shows what the watch's own
/// ledger holds.
@available(iOS 17.0, *)
struct WatchFiringView: View {
    let row: WatchFiringRow
    let page: WatchPage?

    @Environment(AppStore.self) private var store
    @State private var detail: SubscriptionFiringDetail?
    @State private var loading = false
    @State private var loadError: Error?
    @State private var document: DocumentRoute?
    @State private var exchange: PrivacyRoute?

    private var subscriptionId: String? {
        row.sent?.subscriptionId ?? page?.disclosure?.subscriptionId
    }

    private var firingId: String? {
        row.sent?.id ?? row.caught?.receipt?.firingId
    }

    var body: some View {
        WatchFiringContent(
            row: row,
            page: page,
            detail: detail,
            loading: loading,
            loadError: loadError,
            onOpenDocument: { document = $0 },
            onOpenExchange: { conversationId, taskId in
                exchange = .exchange(conversationId: conversationId, taskId: taskId)
            },
            onRetry: { Task { await load() } }
        )
        .navigationTitle("Firing")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .navigationDestination(item: $document) { route in
            DocumentDetailView(documentId: route.documentId, presetTitle: route.title, focusItemId: route.itemId)
        }
        .navigationDestination(item: $exchange) { route in
            PrivacyRouteDestination(route: route) { store.notificationRouter.approvalAvailable() }
        }
    }

    private func load() async {
        guard let subscriptionId, let firingId else { return }
        guard let client = store.watches else {
            loadError = URLError(.cannotConnectToHost)
            return
        }
        loading = detail == nil
        defer { loading = false }
        do {
            detail = try await client.subscriptionFiring(subscriptionId: subscriptionId, firingId: firingId)
            loadError = nil
        } catch GatewayClient.Error.notFound {
            // The record is gone; the ledger's own half still stands.
            loadError = nil
        } catch is CancellationError {
            return
        } catch {
            loadError = error
        }
    }
}

/// Rendering split from the fetch so every state is previewable.
@available(iOS 17.0, *)
struct WatchFiringContent: View {
    let row: WatchFiringRow
    let page: WatchPage?
    let detail: SubscriptionFiringDetail?
    var loading = false
    var loadError: Error?
    var onOpenDocument: (DocumentRoute) -> Void = { _ in }
    var onOpenExchange: (_ conversationId: String, _ taskId: String) -> Void = { _, _ in }
    var onRetry: () -> Void = {}

    @State private var showingTechnical = false

    private var evidence: (items: [WatchFiringItem], documents: [WatchFiringDocument]) {
        watchFiringEvidence(documents: documents, items: items)
    }

    private var documents: [WatchFiringDocument] {
        if let caught = row.caught, !caught.documents.isEmpty { return caught.documents }
        return detail?.documents ?? []
    }

    private var items: [WatchFiringItem] {
        if let caught = row.caught, !caught.items.isEmpty { return caught.items }
        return detail?.items ?? []
    }

    private var app: String? {
        detail?.connection?.externalAgent.map { externalAgentConnectionName($0) ?? externalAgentNarrativeName($0) }
            ?? watchAppName(agent: page?.externalAgent, disclosure: page?.disclosure)
    }

    var body: some View {
        Form {
            Section { header }
            matched
            Section {
                Text(page?.request ?? page?.name ?? String(localized: "Watch")).foregroundStyle(Theme.textPrimary)
            } header: {
                GroupHeading(String(localized: "Watch"))
            }
            .groupedRows()
            delivery
            technical
        }
        .documentPictures(for: documents.map(\.id))
        .groupedPage()
    }

    /// The matched words lead, as they are what the reader came for; without
    /// any, the moment it fired does.
    private var header: some View {
        let subject = watchFiringSubject(documents: documents, items: items)
        let fired = row.at.map { String(localized: "Fired \(subscriptionDate($0))") }
        return PageHeader(title: subject ?? fired ?? String(localized: "Firing")) {
            VStack(alignment: .leading, spacing: 4) {
                if row.caught?.forced == true {
                    Text(String(localized: "Fired by hand, to test the watch."))
                }
                if subject != nil, let fired { Text(fired) }
                // A firing carries the time of the thing it is about — the
                // date on the document, the moment a meeting starts — which
                // can be months from when Omnesis noticed it.
                if let caught = row.caught, let noticed = caught.noticedAt, !sameMinute(caught.firedAt, noticed) {
                    Text(String(localized: "About something dated \(display(caught.firedAt))"))
                }
            }
            .font(.subheadline)
            .foregroundStyle(Theme.textSecondary)
        }
    }

    @ViewBuilder
    private var matched: some View {
        let count = evidence.items.count + evidence.documents.count
        if count > 0 {
            Section {
                ForEach(evidence.items, id: \.evidenceKey) { item in
                    Button { onOpenDocument(route(item)) } label: {
                        WatchFiringItemRow(item: item, documents: documents, showsExcerpt: count > 1)
                    }
                }
                ForEach(evidence.documents) { document in
                    Button {
                        onOpenDocument(DocumentRoute(documentId: document.id, title: document.title))
                    } label: {
                        HStack(spacing: Theme.Spacing.md) {
                            WatchFiringDocumentName(document: document) { EmptyView() }
                            Spacer(minLength: 0)
                            GroupedChevron()
                        }
                        .frame(minHeight: 32)
                        .contentShape(Rectangle())
                    }
                }
            } header: {
                GroupHeading(String(localized: "What it matched"), count: count > 1 ? count : nil)
            }
            .groupedRows()
        } else if !loading, row.caught?.forced != true {
            Section {
                Text(String(localized: "Nothing was matched: a time or a deadline was reached."))
                    .foregroundStyle(Theme.textSecondary)
            } header: {
                GroupHeading(String(localized: "What it matched"))
            }
            .groupedRows()
        }
    }

    private var delivery: some View {
        Section {
            if loading {
                LoadingSkeleton(style: .compact, count: 1)
            } else if let receipt {
                let outcome = watchFiringOutcome(
                    receipt,
                    route: route,
                    lastConnectedAt: detail?.connection?.lastConnectedAt ?? page?.delivery?.lastConnectedAt,
                    app: app
                )
                GroupedRow(
                    title: outcome.label,
                    caption: outcome.detail,
                    titleColor: outcome.tone == .bad ? Theme.danger : Theme.textPrimary
                )
            } else if let delivery = row.caught?.delivery {
                let reach = watchFiringReach(delivery)
                GroupedRow(title: reach.label, titleColor: reach.tone == .bad ? Theme.danger : Theme.textPrimary)
            } else if page?.disclosure == nil, row.caught != nil {
                GroupedRow(title: String(localized: "Kept here only"), caption: String(localized: "This watch tells nobody."))
            } else {
                Text(String(localized: "Omnesis recorded the firing but not where it went.")).foregroundStyle(Theme.textSecondary)
            }
            if detail != nil { asked }
            if let loadError {
                GroupedOutcome(text: GatewayErrorView.classify(loadError).detail(for: "load the rest of this firing"), failed: true)
                GroupedActionRow(title: String(localized: "Try again"), symbol: "arrow.clockwise", action: onRetry)
            }
        } header: {
            GroupHeading(String(localized: "Delivery and activity"))
        }
        .groupedRows()
    }

    /// What the agent asked Omnesis about the firing. Each question opens the
    /// conversation it was asked in, when there is one.
    @ViewBuilder
    private var asked: some View {
        let agent = app ?? String(localized: "the agent")
        let tasks = detail?.answerTasks ?? []
        if tasks.isEmpty {
            Text(String(localized: """
            \(agent) has not asked Omnesis about this firing. Whatever else it did runs in its own session, which Omnesis \
            does not see.
            """))
            .font(.subheadline)
            .foregroundStyle(Theme.textSecondary)
        }
        ForEach(tasks) { task in
            let text = question(task, agent: agent)
            let when = task.createdAt.map(subscriptionDate)
            if let conversationId = task.conversationId {
                GroupedOpenRow(title: text, caption: when) { onOpenExchange(conversationId, task.taskId) }
            } else {
                GroupedRow(title: text, caption: when)
            }
        }
    }

    private var technical: some View {
        Section {
            GroupedDisclosure(title: String(localized: "Technical details"), symbol: "info.circle", isExpanded: $showingTechnical) {
                if let id = detail?.id ?? row.sent?.id { fact("Firing", id) }
                if let id = detail?.subscriptionId ?? row.sent?.subscriptionId { fact("Record", id) }
                if let seq = row.caught?.seq ?? detail?.seq { fact("Journal event", String(seq)) }
                if let route = detail?.connection?.route { fact("Connection route", route) }
                if let state = receipt?.state { fact("Delivery state", state) }
                if let error = detail?.outbox?.lastError ?? row.caught?.delivery?.error { fact("Last error", error) }
                if let outbox = detail?.outbox {
                    fact("Wake outbox", outbox.attempts.map { "\(outbox.status) · \($0)" } ?? outbox.status)
                    if let run = outbox.localRunId { fact("Agent run", run) }
                }
            }
        }
        .groupedRows()
    }

    private func display(_ iso: String) -> String {
        guard let date = ISO8601DateFormatter.omnesisParser.date(from: iso) else { return iso }
        return date.formatted(date: .abbreviated, time: .shortened)
    }

    private func sameMinute(_ first: String, _ second: String) -> Bool {
        let parser = ISO8601DateFormatter.omnesisParser
        guard let left = parser.date(from: first), let right = parser.date(from: second) else { return first == second }
        return abs(left.timeIntervalSince(right)) < 60
    }

    // MARK: - What is known of its delivery

    /// In order of authority: the connected app's delivery on the firing
    /// itself, the watch's list of its latest firings, the wake outbox, then
    /// what the runtime's ledger noted.
    private var receipt: WatchDeliveryReceipt? {
        if let connection = detail?.connection { return connection.receipt }
        let id = detail?.id ?? row.sent?.id
        if let id, let listed = page?.delivery?.firings.first(where: { $0.firingId == id }) { return listed }
        if let outbox = detail?.outbox { return watchOutboxReceipt(outbox) }
        return row.caught?.receipt
    }

    private var route: WatchRoute? {
        if let connection = detail?.connection, let kind = connection.route {
            return WatchRoute(kind: kind, open: connection.streamOpen)
        }
        return page?.delivery?.route
    }

    private func route(_ item: WatchFiringItem) -> DocumentRoute {
        DocumentRoute(
            documentId: item.docId,
            itemId: item.id,
            title: item.title ?? documents.first { $0.id == item.docId }?.title
        )
    }

    private func question(_ task: SubscriptionFiringDetail.AnswerTask, agent: String) -> String {
        if let question = task.question?.trimmingCharacters(in: .whitespacesAndNewlines), !question.isEmpty {
            return String(localized: "\(agent) asked “\(question)”")
        }
        return String(localized: "\(agent) asked Omnesis about it")
    }

    private func fact(_ label: LocalizedStringKey, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.caption).foregroundStyle(Theme.textSecondary)
            Text(verbatim: value)
                .font(.system(.caption, design: .monospaced))
                .foregroundStyle(Theme.textPrimary)
                .textSelection(.enabled)
        }
    }
}

/// One item behind a firing: the document it sits in, who wrote it and when.
/// Its words are said once, so a lone item leaves them to the page's heading.
@available(iOS 17.0, *)
private struct WatchFiringItemRow: View {
    let item: WatchFiringItem
    let documents: [WatchFiringDocument]
    let showsExcerpt: Bool
    @Environment(AppStore.self) private var store: AppStore?

    private var document: WatchFiringDocument? {
        documents.first { $0.id == item.docId }
    }

    private var origin: String? {
        let when = item.at?.formatted(date: .abbreviated, time: .shortened)
        let parts = [item.author.map { String(localized: "From \($0)") }, when].compactMap(\.self)
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    var body: some View {
        HStack(spacing: Theme.Spacing.md) {
            Group {
                if showsExcerpt, let excerpt = item.excerpt, !excerpt.isEmpty {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(verbatim: excerpt).foregroundStyle(Theme.textPrimary).lineLimit(3)
                        if let document { WatchFiringDocumentRow(document: document) }
                        originLine
                    }
                } else if let document {
                    if store?.imageUnderstandingEnabled == true {
                        WatchFiringDocumentName(document: document) { originLine }
                    } else {
                        VStack(alignment: .leading, spacing: 3) {
                            WatchFiringDocumentName(document: document) { EmptyView() }
                            originLine
                        }
                    }
                } else {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(item.title ?? String(localized: "Matched item")).foregroundStyle(Theme.textPrimary)
                        originLine
                    }
                }
            }
            .multilineTextAlignment(.leading)
            Spacer(minLength: 0)
            GroupedChevron()
        }
        .padding(.vertical, 2)
        .contentShape(Rectangle())
    }

    @ViewBuilder
    private var originLine: some View {
        if let origin { Text(origin).font(.footnote).foregroundStyle(Theme.textSecondary) }
    }
}

/// A document as the subject of its own row, with `detail` under its title.
@available(iOS 17.0, *)
private struct WatchFiringDocumentName<Detail: View>: View {
    let document: WatchFiringDocument
    @ViewBuilder let detail: Detail
    @Environment(AppStore.self) private var store: AppStore?

    var body: some View {
        HStack(spacing: Theme.Spacing.sm) {
            if let store {
                DocumentIcon(documentId: document.id, sourceId: document.sourceId, store: store, size: 18, pictureSize: 24)
            }
            VStack(alignment: .leading, spacing: 3) {
                Text(document.title.isEmpty ? String(localized: "Untitled") : document.title)
                    .foregroundStyle(Theme.textPrimary)
                    .lineLimit(2)
                detail
            }
        }
    }
}

// MARK: - Previews

#if DEBUG
@available(iOS 17.0, *)
#Preview("Watch firing — asked about") {
    NavigationStack {
        WatchFiringContent(
            row: PreviewMocks.watchFiringRowDelivered,
            page: PreviewMocks.watchPage(),
            detail: PreviewMocks.watchFiringDetail
        )
    }
}
#endif
#endif
