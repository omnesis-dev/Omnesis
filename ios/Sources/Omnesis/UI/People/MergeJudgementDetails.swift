// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// What the automatic check made of a pair: its answer in a sentence, the two people, why, and how likely it found each
/// possibility. Its scores, its model and the exact question are for whoever looks into the check itself, one row down.
@available(iOS 17.0, *)
struct MergeJudgementDetails: View {
    enum Record {
        case loading, failed
        /// A gateway that keeps no such record, or has dropped this one.
        case missing
        case loaded(MergeDecisionInspection)
    }

    @Environment(AppStore.self) private var store
    let judgement: MergeJudgement
    /// The two people as the page above names them.
    let people: String
    @State var record = Record.loading
    @State var showsTechnical = false

    private var outcome: JudgementOutcome? {
        JudgementOutcome(judgement)
    }

    private var payload: DecisionPayload? {
        if case .loaded(let inspection) = record { DecisionPayload(inspection) } else { nil }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.md) {
            VStack(alignment: .leading, spacing: 2) {
                Text(outcome?.sentence ?? judgement.verdict ?? judgement.lane ?? "").foregroundStyle(Theme.textPrimary)
                Text(verbatim: people).foregroundStyle(Theme.textSecondary)
            }
            switch record {
            case .loading:
                HStack(spacing: Theme.Spacing.sm) {
                    ProgressView().controlSize(.small)
                    Text(String(localized: "Loading…")).foregroundStyle(Theme.textMuted)
                }
            case .failed:
                Text(String(localized: "This could not be loaded. Close it and open it again to retry."))
                    .foregroundStyle(Theme.danger)
            case .missing: EmptyView()
            case .loaded:
                ForEach(payload?.answers ?? [], id: \.id) { MergeLikelihoods(answer: $0) }
            }
        }
        .font(.subheadline)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .task(id: judgement.id) { await load() }
        GroupedDisclosure(
            title: String(localized: "Technical details"),
            identifier: "merge.judgement.technical",
            isExpanded: $showsTechnical
        ) { technical }
    }

    private var technical: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            Text(String(localized: "Automatic check: \(outcome?.label ?? judgement.verdict ?? judgement.lane ?? "")"))
            if let scoreLine { Text(scoreLine) }
            switch record {
            case .loading, .failed: EmptyView()
            case .missing: Text(String(localized: "Nothing was kept from this check."))
            case .loaded(let inspection): MergeDecisionRecord(inspection: inspection)
            }
        }
        .font(.footnote)
        .foregroundStyle(Theme.textSecondary)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .textSelection(.enabled)
    }

    private var scoreLine: String? {
        guard let score = judgement.score else { return nil }
        let number = FloatingPointFormatStyle<Double>.number.precision(.fractionLength(2))
        guard let threshold = judgement.threshold else { return String(localized: "Score \(score.formatted(number))") }
        return String(localized: "Score \(score.formatted(number)), needs \(threshold.formatted(number))")
    }

    private func load() async {
        guard case .loading = record else { return }
        guard let client = store.search else {
            record = .failed
            return
        }
        do {
            record = try await .loaded(client.mergeDecision(id: judgement.id))
        } catch GatewayClient.Error.notFound {
            record = .missing
        } catch {
            if !Task.isCancelled { record = .failed }
        }
    }
}

private func percent(_ share: Double) -> String {
    share.formatted(.percent.precision(.fractionLength(0)))
}

/// One thing the check was asked, why it answered as it did, and how likely it found each possibility.
@available(iOS 17.0, *)
private struct MergeLikelihoods: View {
    let answer: DecisionPayload.Answer

    private var question: String? {
        switch answer.id {
        case "samePerson": String(localized: "Are they the same person?")
        case "individuals": String(localized: "Are both of them people?")
        default: nil
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            if let question { Text(question).fontWeight(.medium).foregroundStyle(Theme.textPrimary) }
            if let explanation = answer.explanation { Text(explanation).foregroundStyle(Theme.textSecondary) }
            ForEach(answer.probabilities, id: \.key) { level in
                VStack(alignment: .leading, spacing: 4) {
                    HStack(alignment: .firstTextBaseline, spacing: Theme.Spacing.md) {
                        Text(level.shortDescription).foregroundStyle(Theme.textSecondary)
                        Spacer(minLength: 0)
                        Text(percent(level.share)).foregroundStyle(Theme.textPrimary).monospacedDigit()
                    }
                    .font(.footnote)
                    ProgressView(value: min(max(level.share, 0), 1)).tint(Theme.accent)
                }
                .accessibilityElement(children: .combine)
            }
        }
    }
}

/// The question the check was sent and the answer it gave, as they were recorded.
@available(iOS 17.0, *)
private struct MergeDecisionRecord: View {
    let inspection: MergeDecisionInspection

    var body: some View {
        if let payload = DecisionPayload(inspection) {
            if payload.retained {
                Text(String(localized: "The exact question was not kept. This is the summary Omnesis recorded."))
            }
            if payload.redacted {
                Text(String(localized: "Personal details were left out of this record, so it is not word for word what was asked."))
            }
            answer(payload)
            request(payload)
        } else if inspection.input?.availability == "oversized" {
            Text(String(localized: "This record is too long to show here."))
        } else {
            Text(String(localized: "The question and answer were not kept."))
        }
    }

    @ViewBuilder
    private func answer(_ payload: DecisionPayload) -> some View {
        if payload.hasResponse {
            if let model = payload.answeredBy { Text(String(localized: "answered by \(model)")) }
            ForEach(payload.answers, id: \.id) { Text(verbatim: summary($0)) }
        } else {
            Text(String(localized: "The answer was not kept."))
        }
        if let failure = payload.failure {
            heading(String(localized: "What went wrong"))
            Text(verbatim: failure)
        }
    }

    @ViewBuilder
    private func request(_ payload: DecisionPayload) -> some View {
        if payload.hasRequest {
            heading(String(localized: "What was asked"))
            ForEach(payload.questions, id: \.id) { question in
                if let instructions = question.instructions { Text(verbatim: instructions) }
                fields(question.criteria)
            }
            if !payload.state.isEmpty {
                heading(String(localized: "What it was shown"))
                fields(payload.state)
            }
        } else {
            Text(String(localized: "The question was not kept."))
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

    private func fields(_ fields: [DecisionPayload.Field]) -> some View {
        ForEach(Array(fields.enumerated()), id: \.offset) { _, field in
            Text(verbatim: [field.name, field.value.nilIfBlank].compactMap(\.self).joined(separator: " · "))
        }
    }

    private func heading(_ value: String) -> some View {
        Text(value).fontWeight(.semibold).foregroundStyle(Theme.textPrimary).padding(.top, Theme.Spacing.xs)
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
            GroupedDisclosure(title: String(localized: "Details"), identifier: "merge.judgement", isExpanded: $open) {
                MergeJudgementDetails(
                    judgement: judgement,
                    people: String(localized: "\(opinion.firstName) and \(opinion.secondName)")
                )
            }
        }
    }
}
#endif
