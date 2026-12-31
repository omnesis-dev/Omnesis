// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// Keep the ledger's order, including additional reviews and reductions. An approval, a release
/// and an assistant actually receiving the answer can be three different moments.
struct DesktopAuditStory<Review: View>: View {
    let record: DesktopAuditRecord
    /// The attempt that is running now, while the library tells of it.
    var live: PrivacyLiveAnswerTranscript?
    @ViewBuilder var review: () -> Review

    private var exchange: PrivacyExchangePresentation { record.exchange }

    var body: some View {
        let order = privacySpineOrder(exchange: exchange, events: record.events)
        let receivedAt = order.released?.createdAt ?? exchange.sharedAt
        let days = dayBreaks(order, receivedAt: receivedAt)
        VStack(spacing: 0) {
            DesktopAuditMoment(at: order.askedAt, date: days.contains("asked"), local: false) {
                request
            }
            boundary("Your machine", symbol: "desktopcomputer")
            ForEach(Array(order.inside.enumerated()), id: \.offset) { index, moment in
                DesktopAuditMoment(at: time(moment), date: days.contains("inside-\(index)"), local: true) {
                    switch moment {
                    case .draft(let event):
                        draft(event)
                        DesktopAuditTranscripts(
                            traces: exchange.agentTraces, omitted: exchange.agentTraceOmittedAttempts, live: live
                        )
                    case .check(let event):
                        check(event)
                    case .step(let event):
                        DesktopAuditStep(event: event)
                    }
                }
            }
            if order.released != nil || !order.afterRelease.isEmpty || exchange.outcome == .shared || exchange.outcome == .sharedWithReductions {
                if exchange.outcome == .ready, order.afterRelease.isEmpty {
                    boundary("Released, awaiting collection", symbol: "clock")
                } else {
                    boundary("Left your machine", symbol: "arrow.up.right")
                }
                if order.released != nil || exchange.externallyVisibleAnswer != nil {
                    DesktopAuditMoment(at: receivedAt, date: days.contains("release"), local: false) {
                        if let released = order.released {
                            DesktopAuditStep(event: released, hidePreview: exchange.externallyVisibleAnswer != nil)
                        }
                        if let answer = exchange.externallyVisibleAnswer {
                            received(answer)
                        }
                    }
                }
                ForEach(Array(order.afterRelease.enumerated()), id: \.offset) { index, event in
                    DesktopAuditMoment(at: event.createdAt, date: days.contains("outside-\(index)"), local: false) {
                        DesktopAuditStep(event: event)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .font(DesktopDesignTokens.Typography.body)
    }

    private func time(_ moment: PrivacySpineMoment) -> Int64? {
        moment.event?.createdAt ?? (moment.isCheck ? exchange.resolvedAt : nil)
    }

    private func dayBreaks(_ order: PrivacySpineOrder, receivedAt: Int64?) -> Set<String> {
        var moments: [(id: String, at: Int64?)] = [("asked", order.askedAt)]
        for (index, item) in order.inside.enumerated() { moments.append(("inside-\(index)", time(item))) }
        if order.released != nil || exchange.externallyVisibleAnswer != nil { moments.append(("release", receivedAt)) }
        for (index, item) in order.afterRelease.enumerated() { moments.append(("outside-\(index)", item.createdAt)) }
        return privacyDayBreaks(moments)
    }

    private func boundary(_ title: String, symbol: String) -> some View {
        HStack(spacing: 12) {
            Rectangle().frame(height: 1)
            Label(title, systemImage: symbol).font(DesktopDesignTokens.Typography.caption.bold())
                .textCase(.uppercase).tracking(1).fixedSize()
            Rectangle().frame(height: 1)
        }
        .foregroundStyle(DesktopTheme.accent)
        .padding(.vertical, DesktopDesignTokens.Space.small)
        .background(DesktopTheme.accent.opacity(0.065))
    }

    private var request: some View {
        let facts = privacyExternalAgentFacts(exchange.externalAgent)
        return DesktopAuditCard {
            HStack {
                DesktopIdentityIcon(art: DesktopAssistantBrand.art(for: exchange.externalAgent), size: 24)
                Text(externalAgentNarrativeName(exchange.externalAgent) + " asked").font(DesktopDesignTokens.Typography.section)
            }
            Text(verbatim: exchange.question).auditQuote().accessibilityIdentifier("audit-question")
            Divider()
            Grid(alignment: .leading, horizontalSpacing: 20, verticalSpacing: 6) {
                fact(facts.identityLabel, facts.principal)
                if let connection = facts.connection { fact("Connection", connection) }
                fact("Workflow", exchange.workflow.name.isEmpty ? "Unnamed workflow" : exchange.workflow.name)
                fact("Stated purpose", exchange.workflow.purpose.isEmpty ? "None supplied." : exchange.workflow.purpose)
            }
        }
    }

    private func fact(_ label: String, _ value: String) -> some View {
        GridRow(alignment: .top) {
            Text(label).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary).fixedSize()
            Text(verbatim: value).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
        }
    }

    private func draft(_ event: PrivacyAuditEventSummary?) -> some View {
        let draft = exchange.draftAnswer ?? exchange.candidateAwaitingReview
        return DesktopAuditCard {
            HStack {
                DesktopBrandMark(size: 22, color: DesktopTheme.accent)
                Text(privacyDraftActorLabel(exchange)).font(DesktopDesignTokens.Typography.section)
            }
            if let draft, !draft.isEmpty {
                DesktopAnswerText(text: draft, showsDestinations: true).auditQuote().accessibilityIdentifier("audit-draft")
                Text("This is the local draft. The privacy check records what happened next.")
                    .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
            } else if exchange.status == .running {
                DesktopLoadingRows(count: 2, style: .compact)
            } else {
                Text("No draft was recorded.").foregroundStyle(DesktopTheme.secondary)
            }
            if let list = privacyDraftCitationList(exchange) { DesktopAuditCitations(list: list) }
            if privacyAnswerGenerationFailed(exchange) { failure }
            DesktopAuditModelLine(event: event)
        }
    }

    private func check(_ event: PrivacyAuditEventSummary?) -> some View {
        let status = DesktopAuditOutcome.status(exchange.outcome)
        let labels = privacyFindingLabels(privacyReviewFindings(exchange.review))
        return DesktopAuditCard {
            HStack {
                Label("Privacy check", systemImage: "checkmark.shield").font(DesktopDesignTokens.Typography.section)
                Spacer()
                DesktopStatusBadge(kind: status.0, label: status.1)
            }
            if exchange.outcome == .unknown {
                Text("The recorded outcome could not be read.")
            } else {
                Text(privacyExchangeDecisionCopy(exchange))
            }
            if let reason = DesktopAuditOutcome.reason(exchange.denialReason), exchange.userDecision == nil,
               exchange.denialReason != .hardStop, exchange.denialReason != .approvalNotAvailable, exchange.denialReason != .canceled {
                Text(reason)
            }
            if exchange.status == .running, exchange.draftAnswer != nil { DesktopActivityIndicator("Checking the answer…") }
            if !privacyAnswerGenerationFailed(exchange) { failure }
            if let reason = rationale(event) { Text(verbatim: reason).auditQuote() }
            if !labels.isEmpty {
                DesktopFlowLayout(spacing: 6) {
                    ForEach(labels, id: \.self) { label in
                        Text(label).font(DesktopDesignTokens.Typography.metadata)
                            .padding(.vertical, 4).padding(.horizontal, 8).background(DesktopTheme.selected, in: Capsule())
                    }
                }
            }
            if !exchange.reductions.isEmpty {
                Text("Details removed").bold()
                ForEach(Array(exchange.reductions.enumerated()), id: \.offset) { _, reduction in
                    Label(reduction, systemImage: "eye.slash")
                }
            }
            DesktopAuditModelLine(event: event)
            DesktopReviewedUnderRow(familyId: exchange.review?.policyFamilyId, name: exchange.review?.policyFamilyName)
            if let held = exchange.candidateAwaitingReview, held != exchange.draftAnswer, exchange.draftAnswer != nil {
                Text("Answer awaiting approval").bold()
                DesktopAnswerText(text: held, showsDestinations: true).auditQuote()
            }
            if let list = privacyPendingCitationList(exchange) { DesktopAuditCitations(list: list) }
            review()
        }
    }

    private func rationale(_ event: PrivacyAuditEventSummary?) -> String? {
        if let reason = exchange.review?.rationale, !reason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return reason }
        return event?.display.text
    }

    @ViewBuilder private var failure: some View {
        if let message = privacyFailureMessage(exchange) { Text(message).foregroundStyle(DesktopTheme.danger) }
        if let detail = privacyFailureDetailLine(exchange) {
            DisclosureGroup("Technical details") {
                Text(verbatim: detail).font(.body.monospaced()).textSelection(.enabled)
            }
        }
    }

    private func received(_ answer: String) -> some View {
        DesktopAuditCard {
            HStack {
                DesktopIdentityIcon(art: DesktopAssistantBrand.art(for: exchange.externalAgent))
                Text("What \(externalAgentNarrativeName(exchange.externalAgent)) received").font(DesktopDesignTokens.Typography.section)
                Spacer()
                if let shared = exchange.sharedAt, shared > 0 {
                    Text(Date(timeIntervalSince1970: Double(shared) / 1000), style: .time)
                        .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                }
            }
            DesktopAnswerText(text: answer, showsDestinations: true).auditQuote().accessibilityIdentifier("audit-shared-answer")
            if let list = privacySharedCitationList(exchange) {
                DesktopAuditCitations(list: list)
            } else if !exchange.sharedCitations.isEmpty {
                Text("The citations match the draft.").foregroundStyle(DesktopTheme.secondary)
            }
        }
    }
}

/// A continuous vertical rule is solid inside the machine and dashed outside it.
private struct DesktopAuditMoment<Content: View>: View {
    let at: Int64?
    let date: Bool
    let local: Bool
    @ViewBuilder var content: () -> Content

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .trailing, spacing: 2) {
                if let at, at > 0 {
                    let instant = Date(timeIntervalSince1970: Double(at) / 1000)
                    if date { Text(instant.formatted(date: .abbreviated, time: .omitted)).fontWeight(.medium) }
                    Text(instant.formatted(date: .omitted, time: .standard)).monospacedDigit()
                }
            }
            .font(DesktopDesignTokens.Typography.caption).foregroundStyle(DesktopTheme.secondary)
            .frame(width: 90, alignment: .trailing)
            Circle().fill(local ? DesktopTheme.accent : DesktopTheme.tertiary).frame(width: 8, height: 8).padding(.top, 4)
            VStack(alignment: .leading, spacing: 12) { content() }
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.vertical, 12).padding(.trailing, 16)
        .background {
            GeometryReader { bounds in
                Path { path in
                    path.move(to: CGPoint(x: 106, y: 0))
                    path.addLine(to: CGPoint(x: 106, y: bounds.size.height))
                }
                .stroke(local ? DesktopTheme.accent.opacity(0.65) : DesktopTheme.tertiary,
                        style: StrokeStyle(lineWidth: local ? 2 : 1, dash: local ? [] : [4, 4]))
            }
        }
        .background(local ? DesktopTheme.accent.opacity(0.065) : Color.clear)
    }
}

private struct DesktopAuditCard<Content: View>: View {
    @ViewBuilder var content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: 12) { content() }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
            .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(DesktopTheme.border))
    }
}

extension View {
    func auditQuote() -> some View {
        textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading).padding(12)
            .background(DesktopTheme.surface, in: RoundedRectangle(cornerRadius: 6))
    }
}
