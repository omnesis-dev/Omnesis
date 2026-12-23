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
        List {
            Section {
                VStack(alignment: .leading, spacing: 4) {
                    Text(page?.request ?? page?.name ?? String(localized: "Watch"))
                        .font(.body)
                        .foregroundStyle(Theme.textPrimary)
                    if let at = row.at {
                        Text(String(localized: "Fired \(subscriptionDate(at))"))
                            .font(.caption)
                            .foregroundStyle(Theme.textSecondary)
                    }
                    if row.caught?.forced == true {
                        WatchIndicator(text: String(localized: "Test firing"))
                    }
                }
                .padding(.vertical, 4)
            }
            .listRowBackground(Theme.bgPrimary)
            whatHappened
            whereItWent
            if detail != nil { whatTheAgentDid }
            technical
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(Theme.bgPrimary.ignoresSafeArea())
    }

    private var whatHappened: some View {
        Section {
            if row.caught?.forced == true, evidence.items.isEmpty, evidence.documents.isEmpty {
                note(String(localized: "Fired by hand, to test the watch."))
            } else if let sentence = watchFiringSentence(documents: documents, items: items) {
                Text(sentence)
                    .font(.subheadline)
                    .foregroundStyle(Theme.textPrimary)
                ForEach(evidence.items, id: \.evidenceKey) { item in
                    Button { onOpenDocument(route(item)) } label: { WatchFiringItemRow(item: item, documents: documents) }
                }
                ForEach(evidence.documents) { document in
                    Button {
                        onOpenDocument(DocumentRoute(documentId: document.id, title: document.title))
                    } label: {
                        WatchFiringDocumentRow(document: document).frame(minHeight: 36)
                    }
                }
            } else if !loading {
                note(String(
                    localized: "Nothing in the corpus is behind this one — it came true on a clock, a row, or a deadline passing."
                ))
            }
        } header: {
            WatchSectionTitle("What happened")
        }
        .listRowBackground(Theme.bgPrimary)
    }

    private var whereItWent: some View {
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
                Text(outcome.label)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(outcome.tone.tint)
                if let text = outcome.detail { note(text) }
            } else if let delivery = row.caught?.delivery {
                WatchFiringDeliveryLine(delivery: delivery)
            } else if page?.disclosure == nil, row.caught != nil {
                note(String(localized: "Recorded only"))
            } else {
                note(String(localized: "Omnesis recorded the firing but not where it went."))
            }
            if let error = detail?.outbox?.lastError {
                Text(error).font(.caption).foregroundStyle(Theme.danger)
            }
            if let loadError {
                Button(action: onRetry) {
                    Label(
                        GatewayErrorView.classify(loadError).detail(for: "load the rest of this firing"),
                        systemImage: "arrow.clockwise"
                    )
                    .font(.caption)
                }
            }
        } header: {
            WatchSectionTitle("Where it went")
        }
        .listRowBackground(Theme.bgPrimary)
    }

    @ViewBuilder
    private var whatTheAgentDid: some View {
        let agent = app ?? String(localized: "the agent")
        Section {
            let tasks = detail?.answerTasks ?? []
            if tasks.isEmpty {
                note(String(
                    localized: """
                    \(agent) has not asked Omnesis about this firing. Whatever else it did runs in its own session, which Omnesis \
                    does not see.
                    """
                ))
            }
            ForEach(tasks) { task in
                Button {
                    if let conversationId = task.conversationId { onOpenExchange(conversationId, task.taskId) }
                } label: {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(question(task, agent: agent))
                            .font(.subheadline)
                            .foregroundStyle(Theme.textPrimary)
                            .multilineTextAlignment(.leading)
                        if let at = task.createdAt {
                            Text(subscriptionDate(at)).font(.caption).foregroundStyle(Theme.textSecondary)
                        }
                    }
                }
                .disabled(task.conversationId == nil)
            }
        } header: {
            Text(String(localized: "What \(agent) did with it"))
                .textCase(.uppercase)
                .font(.caption.weight(.semibold))
                .foregroundStyle(Theme.textSecondary)
        }
        .listRowBackground(Theme.bgPrimary)
    }

    private var technical: some View {
        Section {
            DisclosureGroup("Technical", isExpanded: $showingTechnical) {
                if let id = detail?.id ?? row.sent?.id { fact("Firing", id) }
                if let id = detail?.subscriptionId ?? row.sent?.subscriptionId { fact("Record", id) }
                if let seq = row.caught?.seq ?? detail?.seq { fact("Journal event", String(seq)) }
                if let route = detail?.connection?.route { fact("Connection route", route) }
                if let state = receipt?.state { fact("Delivery state", state) }
                if let outbox = detail?.outbox {
                    fact("Wake outbox", outbox.attempts.map { "\(outbox.status) · \($0)" } ?? outbox.status)
                    if let run = outbox.localRunId { fact("Agent run", run) }
                }
            }
            .font(.subheadline)
            .foregroundStyle(Theme.textPrimary)
        }
        .listRowBackground(Theme.bgPrimary)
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

    private func note(_ text: String) -> some View {
        Text(text).font(.subheadline).foregroundStyle(Theme.textSecondary)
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

/// One item behind a firing: who wrote it, when, and its words, else the
/// document it sits in.
@available(iOS 17.0, *)
private struct WatchFiringItemRow: View {
    let item: WatchFiringItem
    let documents: [WatchFiringDocument]

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                if let author = item.author { Text(String(localized: "From \(author)")) }
                Spacer(minLength: 8)
                if let at = item.at { Text(at.formatted(date: .abbreviated, time: .shortened)) }
            }
            .font(.caption)
            .foregroundStyle(Theme.textSecondary)
            if let excerpt = item.excerpt, !excerpt.isEmpty {
                Text(excerpt)
                    .font(.subheadline)
                    .foregroundStyle(Theme.textPrimary)
                    .lineLimit(4)
                    .multilineTextAlignment(.leading)
            }
            if let document = documents.first(where: { $0.id == item.docId }) {
                WatchFiringDocumentRow(document: document)
            }
        }
        .padding(.vertical, 4)
    }
}

/// What the runtime's own ledger says of a delivery that is not a connected
/// app's: a push to the owner, or a wake.
@available(iOS 17.0, *)
struct WatchFiringDeliveryLine: View {
    let delivery: WatchFiringDelivery

    var body: some View {
        if delivery.delivered > 0 {
            Text(delivery.kind == "agent-wake" ? "Woke an agent" : "Notified you")
                .font(.caption)
                .foregroundStyle(Theme.textSecondary)
        } else {
            // It fired and nobody was told. Without this line that looks the
            // same as a watch that never fired.
            Text(delivery.error.map { String(localized: "Not delivered: \($0)") } ?? String(localized: "Not delivered"))
                .font(.caption)
                .foregroundStyle(Theme.danger)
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
