// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// One merge-judge decision: what it concluded, its score against the
/// threshold, and on demand the request it was sent and the answer it gave.
@available(iOS 17.0, *)
struct MergeJudgementCard: View {
    @Environment(AppStore.self) private var store
    let judgement: MergeJudgement
    @State private var open = false

    private var outcome: JudgementOutcome? {
        JudgementOutcome(judgement)
    }

    private var tint: Color {
        switch outcome?.tone {
        case .positive: Theme.success
        case .warning: Theme.warning
        case .neutral, .none: Theme.textSecondary
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.xs) {
            HStack(spacing: 6) {
                Image(systemName: "scalemass")
                    .font(.system(size: 12))
                    .foregroundStyle(Theme.textMuted)
                    .accessibilityHidden(true)
                Text(String(localized: "Merge judge"))
                    .scaledFont(size: 11)
                    .foregroundStyle(Theme.textMuted)
                Text(outcome?.label ?? judgement.verdict ?? judgement.lane ?? "")
                    .scaledFont(size: 12, weight: .semibold)
                    .foregroundStyle(tint)
            }
            if let scoreLine {
                Text(scoreLine)
                    .scaledFont(size: 11, design: .monospaced)
                    .foregroundStyle(Theme.textMuted)
            }
            if let outcome {
                Text(outcome.sentence)
                    .scaledFont(size: 12)
                    .foregroundStyle(Theme.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Button { open.toggle() } label: {
                HStack(spacing: Theme.Spacing.xs) {
                    Text(String(localized: "Request and answer"))
                    Image(systemName: open ? "chevron.up" : "chevron.down").font(.system(size: 10, weight: .semibold))
                }
                .scaledFont(size: 12, weight: .medium)
                .foregroundStyle(Theme.accent)
                .frame(minHeight: 36)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if open { MergeDecisionLoader(id: judgement.id, client: store.search) }
        }
        .padding(Theme.Spacing.sm)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.bgPrimary)
        .overlay(RoundedRectangle(cornerRadius: Theme.Radius.medium).stroke(Theme.borderLight, lineWidth: 1))
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.medium))
    }

    private var scoreLine: String? {
        guard let score = judgement.score else { return nil }
        let number = FloatingPointFormatStyle<Double>.number.precision(.fractionLength(2))
        let line = String(localized: "score") + " " + score.formatted(number)
        guard let threshold = judgement.threshold else { return line }
        return line + (score >= threshold ? " ≥ " : " < ") + String(localized: "threshold") + " " + threshold.formatted(number)
    }
}

@available(iOS 17.0, *)
private struct MergeDecisionLoader: View {
    private enum Load {
        case loading, failed
        /// A gateway that keeps no such record, or has dropped this one.
        case missing
        case loaded(MergeDecisionInspection)
    }

    let id: String
    let client: SearchClient?
    @State private var state = Load.loading

    var body: some View {
        Group {
            switch state {
            case .loading:
                HStack(spacing: Theme.Spacing.sm) {
                    ProgressView().controlSize(.small)
                    Text(String(localized: "Loading decision…")).foregroundStyle(Theme.textMuted)
                }
            case .failed:
                Text(String(localized: "Decision inspection could not be loaded. Close and reopen to retry."))
                    .foregroundStyle(Theme.danger)
            case .missing:
                Text(String(localized: "No model request or answer is retained for this judgement."))
                    .foregroundStyle(Theme.textMuted)
            case .loaded(let inspection):
                MergeDecisionBody(inspection: inspection)
            }
        }
        .scaledFont(size: 12)
        .fixedSize(horizontal: false, vertical: true)
        .task(id: id) { await load() }
    }

    private func load() async {
        guard let client else {
            state = .failed
            return
        }
        do {
            state = try await .loaded(client.mergeDecision(id: id))
        } catch GatewayClient.Error.notFound {
            state = .missing
        } catch {
            if !Task.isCancelled { state = .failed }
        }
    }
}

@available(iOS 17.0, *)
struct MergeDecisionBody: View {
    let inspection: MergeDecisionInspection

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            if let payload = DecisionPayload(inspection) {
                if payload.retained {
                    note(String(localized: "An exact snapshot is unavailable. This is the retained decision ledger."))
                }
                if payload.redacted {
                    note(
                        String(
                            // swiftlint:disable:next line_length
                            localized: "Source context was redacted from the recorded request; it is not an exact replay of the model input."
                        )
                    )
                }
                request(payload)
                response(payload)
                if let failure = payload.failure {
                    heading(String(localized: "Recorded failure"))
                    text(failure)
                }
            } else if inspection.input?.availability == "oversized" {
                note(String(localized: "The recorded request or result exceeds the inspection limit."))
            } else {
                note(String(localized: "The exact request and result are unavailable; they have not been reconstructed."))
            }
        }
        .scaledFont(size: 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .textSelection(.enabled)
    }

    @ViewBuilder
    private func request(_ payload: DecisionPayload) -> some View {
        if payload.hasRequest {
            heading(String(localized: "Request sent"))
            if !payload.state.isEmpty {
                subheading(String(localized: "State"))
                fields(payload.state)
            }
            ForEach(payload.questions, id: \.id) { question in
                subheading(String(localized: "Question \(question.id)"))
                if let instructions = question.instructions { text(instructions) }
                fields(question.criteria)
            }
        } else {
            note(String(localized: "No model request is retained for this judgement."))
        }
    }

    @ViewBuilder
    private func response(_ payload: DecisionPayload) -> some View {
        if payload.hasResponse {
            heading(String(localized: "Answer received"))
            if let model = payload.answeredBy { note(String(localized: "answered by \(model)")) }
            ForEach(payload.answers, id: \.id) { answer in
                subheading(summary(answer))
                if let explanation = answer.explanation { text(explanation) }
                ForEach(answer.probabilities, id: \.key) { probabilityRow($0) }
            }
        } else {
            note(String(localized: "No model answer is retained for this judgement."))
        }
    }

    private func summary(_ answer: DecisionPayload.Answer) -> String {
        let value = switch answer.kind {
        case .yes(let share): String(localized: "yes") + " " + (share.map(percent) ?? "—")
        case .choice(let choice): choice
        case .score(let score):
            String(localized: "score") + " " + (score?.formatted(.number.precision(.fractionLength(0 ... 2))) ?? "—")
        }
        let confidence = answer.confidence.map { " · " + String(localized: "confidence") + " " + percent($0) }
        return "\(answer.id) · \(value)\(confidence ?? "")"
    }

    private func percent(_ share: Double) -> String {
        share.formatted(.percent.precision(.fractionLength(0)))
    }

    private func probabilityRow(_ level: DecisionPayload.Probability) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .firstTextBaseline, spacing: Theme.Spacing.sm) {
                Text([level.key, level.description].compactMap(\.self).joined(separator: "  "))
                    .foregroundStyle(Theme.textSecondary)
                Spacer(minLength: 0)
                Text(percent(level.share)).foregroundStyle(Theme.textPrimary)
            }
            .scaledFont(size: 11)
            ProgressView(value: min(max(level.share, 0), 1)).tint(Theme.accent)
        }
    }

    private func fields(_ fields: [DecisionPayload.Field]) -> some View {
        ForEach(Array(fields.enumerated()), id: \.offset) { _, field in
            VStack(alignment: .leading, spacing: 0) {
                if let name = field.name {
                    Text(name)
                        .scaledFont(size: 11, design: .monospaced)
                        .foregroundStyle(Theme.textMuted)
                }
                if field.value.nilIfBlank != nil { text(field.value) }
            }
        }
    }

    private func heading(_ value: String) -> some View {
        Text(value).fontWeight(.semibold).foregroundStyle(Theme.textPrimary)
    }

    private func subheading(_ value: String) -> some View {
        Text(value).fontWeight(.medium).foregroundStyle(Theme.textSecondary)
    }

    private func text(_ value: String) -> some View {
        Text(value).foregroundStyle(Theme.textPrimary).fixedSize(horizontal: false, vertical: true)
    }

    private func note(_ value: String) -> some View {
        Text(value).foregroundStyle(Theme.textMuted).fixedSize(horizontal: false, vertical: true)
    }
}

/// What the assistant and the judge said about one pair of a cluster.
@available(iOS 17.0, *)
struct MergeOpinionRow: View {
    let opinion: MergeOpinion
    /// Off in a cluster of one pair, whose names the card already shows.
    let showPair: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.xs) {
            if showPair {
                Text([opinion.firstName, opinion.secondName].joined(separator: " · "))
                    .scaledFont(size: 12, weight: .semibold)
                    .foregroundStyle(Theme.textPrimary)
            }
            if let verdict = opinion.verdict {
                HStack(spacing: 6) {
                    Text(String(localized: "assistant: \(verdictText(verdict))"))
                        .scaledFont(size: 12, weight: .medium)
                        .foregroundStyle(Theme.textSecondary)
                    if opinion.needsOperator {
                        Text(String(localized: "your call"))
                            .scaledFont(size: 11, weight: .semibold)
                            .foregroundStyle(Theme.warning)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(Theme.warning.opacity(0.14))
                            .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.small))
                    }
                }
            }
            if let reason = opinion.reason {
                Text(reason)
                    .scaledFont(size: 12)
                    .foregroundStyle(Theme.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let judgement = opinion.judgement { MergeJudgementCard(judgement: judgement) }
        }
        .padding(Theme.Spacing.md)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// A "merge" still listed here was held back for the owner.
    private func verdictText(_ verdict: String) -> String {
        verdict == "merge" ? String(localized: "merge (blocked — needs review)") : verdict
    }
}
#endif
