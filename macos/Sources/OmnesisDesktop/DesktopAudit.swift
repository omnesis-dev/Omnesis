// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// How one exchange ended, in a word or two, with its badge.
enum DesktopAuditOutcome {
    static func status(_ outcome: PrivacyExchangeOutcome) -> (DesktopStatusKind, String) {
        switch outcome {
        case .shared: (.ready, "Shared")
        case .sharedWithReductions: (.ready, "Shared, details removed")
        case .notShared: (.off, "Not shared")
        case .canceled: (.off, "Canceled")
        case .needsReview: (.attention, "Needs you")
        case .checking: (.working, "Checking")
        case .ready: (.working, "Approved, waiting")
        case .failed: (.failed, "Nothing shared")
        case .unknown: (.off, "Unknown")
        }
    }

    static func reason(_ reason: PrivacyExchangeDenialReason?) -> String? {
        switch reason {
        case .privacyPolicy?: "Your privacy policy kept it private."
        case .hardStop?: "It touched something that is never shared."
        case .userDenied?: "You declined it."
        case .expired?: "Nobody approved it in time."
        case .canceled?: "The assistant stopped waiting."
        case .approvalNotAvailable?: "It needed your approval, which this assistant can’t wait for."
        case .unknown?, nil: nil
        }
    }

    enum Filter: String, CaseIterable, Identifiable {
        case all = "All", shared = "Shared", notShared = "Not shared", waiting = "Waiting"
        var id: String {
            rawValue
        }

        func includes(_ outcome: PrivacyExchangeOutcome) -> Bool {
            switch self {
            case .all: true
            case .shared: outcome == .shared || outcome == .sharedWithReductions
            case .notShared: outcome == .notShared || outcome == .canceled || outcome == .failed
            case .waiting: outcome == .checking || outcome == .needsReview || outcome == .ready
            }
        }
    }
}

@MainActor @Observable
final class DesktopAuditModel {
    var exchanges: [PrivacyExchangePresentation] = []
    var directSessions: [DirectAuditSessionSummary] = []
    var nextCursor: String?
    var loaded = false
    var loadingMore = false
    var failure: String?

    init(exchanges: [PrivacyExchangePresentation] = [], directSessions: [DirectAuditSessionSummary] = [], loaded: Bool = false) {
        self.exchanges = exchanges
        self.directSessions = directSessions
        self.loaded = loaded
    }

    var inFlight: Bool {
        exchanges.contains { $0.outcome == .checking || $0.outcome == .needsReview || $0.outcome == .ready }
    }

    func load(context: DesktopAPIContext) async {
        do {
            let page = try await context.perform { try await DesktopApprovalCenter.privacy($0).listExchangeFeed(limit: 50) }
            let sessions = (try? await context.perform { try await DesktopApprovalCenter.privacy($0).listDirectSessions(limit: 20) }) ?? directSessions
            guard !Task.isCancelled else { return }
            (exchanges, nextCursor) = Self.refreshed(shown: exchanges, nextCursor: nextCursor, newest: page)
            directSessions = sessions
            failure = nil
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { return }
            if exchanges.isEmpty { failure = DesktopPlainFailure.message(error, fallback: "The audit could not be loaded.") }
        }
        loaded = true
    }

    /// Puts the newest page in front of what is shown. Older pages the person already loaded stay,
    /// with their cursor, only while the newest page reaches them: when it shares no exchange with
    /// what is shown, more arrived than one page holds and the exchanges between the two were never
    /// loaded, so the older ones are dropped and paging continues from the newest page's cursor.
    static func refreshed(
        shown: [PrivacyExchangePresentation],
        nextCursor: String?,
        newest page: PrivacyExchangeFeedPage
    ) -> (exchanges: [PrivacyExchangePresentation], nextCursor: String?) {
        let fresh = Set(page.exchanges.map(\.id))
        let oldest = page.exchanges.last?.createdAt ?? .max
        let older = shown.filter { !fresh.contains($0.id) && $0.createdAt < oldest }
        let contiguous = shown.contains { fresh.contains($0.id) }
        guard contiguous, shown.count > page.exchanges.count, !older.isEmpty else { return (page.exchanges, page.nextCursor) }
        return (page.exchanges + older, nextCursor)
    }

    func loadMore(context: DesktopAPIContext) async {
        guard let cursor = nextCursor, !loadingMore else { return }
        loadingMore = true
        defer { loadingMore = false }
        do {
            let page = try await context.perform { try await DesktopApprovalCenter.privacy($0).listExchangeFeed(limit: 50, cursor: cursor) }
            let known = Set(exchanges.map(\.id))
            exchanges += page.exchanges.filter { !known.contains($0.id) }
            nextCursor = page.nextCursor
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { return }
            failure = DesktopPlainFailure.message(error, fallback: "Older activity could not be loaded.")
        }
    }
}

/// Audit: every question an assistant asked and what left your library in answer, newest first.
struct DesktopAuditView: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @State private var model: DesktopAuditModel
    @State private var filter = DesktopAuditOutcome.Filter.all
    @State private var opened: PrivacyExchangePresentation?
    @State private var showingPolicies = false

    @MainActor init(model: DesktopAuditModel? = nil) {
        _model = State(initialValue: model ?? DesktopAuditModel())
    }

    private var visible: [PrivacyExchangePresentation] {
        model.exchanges.filter { filter.includes($0.outcome) }
    }

    private var days: [(day: String, items: [PrivacyExchangePresentation])] {
        var result: [(String, [PrivacyExchangePresentation])] = []
        for exchange in visible {
            let day = DesktopFriendlyDate.day(Date(timeIntervalSince1970: Double(exchange.createdAt) / 1000))
            if result.last?.0 == day { result[result.count - 1].1.append(exchange) } else { result.append((day, [exchange])) }
        }
        return result.map { (day: $0.0, items: $0.1) }
    }

    var body: some View {
        DesktopPage(title: "Audit", subtitle: "What assistants asked, and what left your library.") {
            Button { showingPolicies = true } label: { Label("Privacy policies", systemImage: "hand.raised") }
                .buttonStyle(DesktopButtonStyle()).accessibilityIdentifier("audit-policies")
        } content: {
            if let failure = model.failure, model.exchanges.isEmpty {
                DesktopInlineFailure(message: failure)
            } else if !model.loaded {
                DesktopLoadingRows(count: 5)
            } else if model.exchanges.isEmpty, model.directSessions.isEmpty {
                DesktopEmptyState(symbol: "checkmark.shield", title: "Nothing has left your library",
                                  message: "When an assistant asks a question, you’ll see it here with exactly what it received.") {
                    Button("Connect an assistant") { store.destination = .assistants }.buttonStyle(DesktopButtonStyle(primary: true))
                }
            } else {
                if !model.exchanges.isEmpty { exchangesList }
                if !model.directSessions.isEmpty { directList }
            }
        }
        .desktopPage(item: $opened) { exchange in DesktopAuditExchangeView(exchange: exchange).environment(store) }
        .desktopPage(isPresented: $showingPolicies) { DesktopPrivacyPoliciesView().environment(store) }
        .task(id: store.apiContextEpoch) {
            if let context = store.apiContext { await DesktopAssistantMarks.shared.load(context) }
        }
        .task(id: store.apiContextEpoch) {
            guard let context = store.apiContext else { return }
            while !Task.isCancelled, context.isCurrent {
                await model.load(context: context)
                do { try await Task.sleep(for: .seconds(model.inFlight ? 5 : 30)) } catch { break }
            }
        }
        .onChange(of: scenePhase) {
            if scenePhase == .active { store.apiContext?.run { scope in await model.load(context: scope) } }
        }
    }

    private var exchangesList: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
            HStack(spacing: 6) {
                ForEach(DesktopAuditOutcome.Filter.allCases) { option in
                    DesktopFilterChip(title: option.rawValue, selected: filter == option) { filter = option }
                }
            }
            if visible.isEmpty {
                Text("Nothing here.").foregroundStyle(DesktopTheme.secondary)
            }
            ForEach(days, id: \.day) { group in
                DesktopSection(title: group.day) {
                    DesktopRowList(items: group.items) { exchange in
                        DesktopListRow(
                            title: exchange.question,
                            detail: "\(exchange.externalAgent.displayName) · " +
                                Date(timeIntervalSince1970: Double(exchange.createdAt) / 1000).formatted(date: .omitted, time: .shortened),
                            art: DesktopAssistantBrand.art(for: exchange.externalAgent),
                            status: DesktopAuditOutcome.status(exchange.outcome),
                            action: { opened = exchange }
                        ).accessibilityIdentifier("audit-exchange-\(exchange.id)")
                    }
                }
            }
            if model.nextCursor != nil {
                Button(model.loadingMore ? "Loading…" : "Show older") {
                    store.apiContext?.run { scope in await model.loadMore(context: scope) }
                }.buttonStyle(DesktopButtonStyle()).disabled(model.loadingMore)
            }
        }
    }

    private var directList: some View {
        DesktopSection(title: "Read directly", footnote: "These assistants read documents themselves, without a checked answer.") {
            DesktopRowList(items: model.directSessions) { session in
                DesktopListRow(
                    title: "\(session.principalName ?? "An assistant") read your library",
                    detail: [
                        session.eventCount == 1 ? "1 request" : "\(session.eventCount) requests",
                        DesktopFriendlyDate.short(DesktopFriendlyDate.date(milliseconds: session.lastEventAt)),
                    ].compactMap { $0 }.joined(separator: " · "),
                    art: DesktopAssistantBrand.art(for: session.clientName)
                )
            }
        }
    }
}

/// One exchange: the question, how it ended and, when something left, exactly what.
struct DesktopAuditExchangeView: View {
    @Environment(DesktopStore.self) private var store
    let exchange: PrivacyExchangePresentation
    @State private var reviewing: PrivacyApprovalSummary?

    private var waitingApproval: PrivacyApprovalSummary? {
        guard exchange.outcome == .needsReview, let id = exchange.approval?.id else { return nil }
        return store.approvals.answers.first { $0.id == id }
    }

    var body: some View {
        let status = DesktopAuditOutcome.status(exchange.outcome)
        DesktopPage(title: exchange.externalAgent.displayName + " asked", width: DesktopDesignTokens.Layout.readingWidth) {
            Text(exchange.question).font(DesktopDesignTokens.Typography.body).textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("audit-question")
            DesktopStatusCard(
                kind: status.0,
                title: status.1,
                message: DesktopAuditOutcome.reason(exchange.denialReason)
                    ?? Date(timeIntervalSince1970: Double(exchange.sharedAt ?? exchange.createdAt) / 1000).formatted(date: .long, time: .shortened)
            ) {
                if let waitingApproval {
                    Button("Review") { reviewing = waitingApproval }.buttonStyle(DesktopButtonStyle(primary: true))
                }
            }
            if let answer = exchange.externallyVisibleAnswer {
                DesktopSection(title: "What it received") {
                    DesktopAnswerText(text: answer).font(DesktopDesignTokens.Typography.body).textSelection(.enabled)
                        .padding(DesktopDesignTokens.Space.regular).frame(maxWidth: .infinity, alignment: .leading)
                        .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
                        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
                        .accessibilityIdentifier("audit-shared-answer")
                }
            }
            DesktopReviewedUnderRow(familyId: exchange.review?.policyFamilyId, name: exchange.review?.policyFamilyName)
            if !exchange.reductions.isEmpty {
                DesktopSection(title: "Details removed") {
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(exchange.reductions, id: \.self) { reduction in
                            Label(reduction, systemImage: "eye.slash").font(DesktopDesignTokens.Typography.body)
                        }
                    }
                }
            }
        }
        .desktopPage(item: $reviewing) { approval in DesktopHeldAnswerView(approval: approval).environment(store) }
    }
}
