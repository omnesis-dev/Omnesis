// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// What the automatic check made of a pair, with its score, the question it was asked and the answer it gave.
@available(iOS 17.0, *)
struct MergeJudgementDetails: View {
    @Environment(AppStore.self) private var store
    let judgement: MergeJudgement

    private var outcome: JudgementOutcome? {
        JudgementOutcome(judgement)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            Text(String(localized: "Automatic check: \(outcome?.label ?? judgement.verdict ?? judgement.lane ?? "")"))
                .font(.subheadline)
                .foregroundStyle(Theme.textPrimary)
            if let outcome {
                Text(outcome.sentence).font(.subheadline).foregroundStyle(Theme.textSecondary)
            }
            if let scoreLine {
                Text(scoreLine).font(.footnote).foregroundStyle(Theme.textSecondary)
            }
            MergeDecisionLoader(id: judgement.id, client: store.search)
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var scoreLine: String? {
        guard let score = judgement.score else { return nil }
        let number = FloatingPointFormatStyle<Double>.number.precision(.fractionLength(2))
        guard let threshold = judgement.threshold else { return String(localized: "Score \(score.formatted(number))") }
        return String(localized: "Score \(score.formatted(number)), needs \(threshold.formatted(number))")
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
                    Text(String(localized: "Loading…")).foregroundStyle(Theme.textMuted)
                }
            case .failed:
                Text(String(localized: "This could not be loaded. Close it and open it again to retry."))
                    .foregroundStyle(Theme.danger)
            case .missing:
                Text(String(localized: "Nothing was kept from this check."))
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
                    note(String(localized: "The exact question was not kept. This is the summary Omnesis recorded."))
                }
                if payload.redacted {
                    note(
                        String(localized: "Personal details were left out of this record, so it is not word for word what was asked.")
                    )
                }
                request(payload)
                response(payload)
                if let failure = payload.failure {
                    heading(String(localized: "What went wrong"))
                    text(failure)
                }
            } else if inspection.input?.availability == "oversized" {
                note(String(localized: "This record is too long to show here."))
            } else {
                note(String(localized: "The question and answer were not kept."))
            }
        }
        .scaledFont(size: 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .textSelection(.enabled)
    }

    @ViewBuilder
    private func request(_ payload: DecisionPayload) -> some View {
        if payload.hasRequest {
            heading(String(localized: "What was asked"))
            if !payload.state.isEmpty {
                subheading(String(localized: "What it was shown"))
                fields(payload.state)
            }
            ForEach(payload.questions, id: \.id) { question in
                subheading(String(localized: "Question \(question.id)"))
                if let instructions = question.instructions { text(instructions) }
                fields(question.criteria)
            }
        } else {
            note(String(localized: "The question was not kept."))
        }
    }

    @ViewBuilder
    private func response(_ payload: DecisionPayload) -> some View {
        if payload.hasResponse {
            heading(String(localized: "The answer"))
            if let model = payload.answeredBy { note(String(localized: "answered by \(model)")) }
            ForEach(payload.answers, id: \.id) { answer in
                subheading(summary(answer))
                if let explanation = answer.explanation { text(explanation) }
                ForEach(answer.probabilities, id: \.key) { probabilityRow($0) }
            }
        } else {
            note(String(localized: "The answer was not kept."))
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

/// What Omnesis makes of a suggested pair, in a sentence, with the numbers behind it one tap away.
@available(iOS 17.0, *)
struct MergeOpinionRow: View {
    let opinion: MergeOpinion
    /// Off for a suggestion of one pair, whose names the rows above already show.
    let showPair: Bool
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            if showPair {
                Text(String(localized: "\(opinion.firstName) and \(opinion.secondName)"))
                    .font(.footnote)
                    .foregroundStyle(Theme.textSecondary)
            }
            Text(opinion.sentence).foregroundStyle(Theme.textPrimary)
            if let reason = opinion.reason {
                Text(reason).foregroundStyle(Theme.textSecondary)
            }
        }
        .font(.subheadline)
        .fixedSize(horizontal: false, vertical: true)
        if let judgement = opinion.judgement {
            GroupedDetails(title: String(localized: "Details"), identifier: "merge.judgement", isOpen: $open) {
                MergeJudgementDetails(judgement: judgement)
            }
        }
    }
}
#endif
