// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// What has been said about one candidate pair, by the assistant and by the merge judge.
struct MergeOpinion: Identifiable {
    let id: String
    let firstName: String
    let secondName: String
    /// The assistant's verdict; nil when it has not looked, or the judge's own decision is all there is.
    let verdict: String?
    let reason: String?
    /// The assistant has said all it can on the current evidence and left the pair to the owner.
    let needsOperator: Bool
    let judgement: MergeJudgement?

    /// Nil when nothing has looked at the pair.
    init?(_ candidate: MergeCandidate) {
        let verdict = candidate.adjudicationVerdict?.nilIfBlank
        let reason = candidate.adjudicationReason?.nilIfBlank
        let hasNote = verdict != nil && reason != nil && !Self.stampedByJudge(candidate)
        guard hasNote || candidate.judgement != nil else { return nil }
        id = candidate.id
        firstName = Self.name(candidate.resolvedSideA)
        secondName = Self.name(candidate.resolvedSideB)
        self.verdict = hasNote ? verdict : nil
        self.reason = hasNote ? reason : nil
        needsOperator = hasNote && candidate.needsOperator
        judgement = candidate.judgement
    }

    /// An acting judge writes its decision into the assistant's fields too; its
    /// own card already says it.
    private static func stampedByJudge(_ candidate: MergeCandidate) -> Bool {
        guard let judgement = candidate.judgement, judgement.enforced == true,
              let judgedAt = judgement.createdAt,
              let adjudicated = candidate.adjudicatedAt.flatMap(NotesTime.date(fromISO:)) else { return false }
        return adjudicated.timeIntervalSince1970 * 1000 <= judgedAt
    }

    private static func name(_ side: [MergeRulePerson]) -> String {
        guard let person = side.first else { return "?" }
        return person.canonicalName.nilIfBlank ?? person.aliases?.first?.alias.nilIfBlank ?? "?"
    }
}

/// How one lane of the merge judge reads: a short label, and what happened because of it.
enum JudgementOutcome: CaseIterable {
    case merged, wouldMerge, dismissed, wouldDismiss, unsure, wouldBeUnsure
    case mergeHeld, distinctHeld, unavailable

    enum Tone { case positive, neutral, warning }

    /// Nil for a lane this build does not know, which shows the gateway's own word instead.
    init?(_ judgement: MergeJudgement) {
        let shadow = judgement.enforced == false
        switch judgement.lane {
        case "merge": self = shadow ? .wouldMerge : .merged
        case "distinct": self = shadow ? .wouldDismiss : .dismissed
        case "unsure": self = shadow ? .wouldBeUnsure : .unsure
        case "merge-held": self = .mergeHeld
        case "distinct-held": self = .distinctHeld
        case "unavailable": self = .unavailable
        default: return nil
        }
    }

    var tone: Tone {
        switch self {
        case .merged: .positive
        case .wouldMerge, .dismissed, .wouldDismiss, .wouldBeUnsure: .neutral
        case .unsure, .mergeHeld, .distinctHeld, .unavailable: .warning
        }
    }

    var label: String {
        switch self {
        case .merged: String(localized: "same person")
        case .wouldMerge: String(localized: "would merge")
        case .dismissed: String(localized: "different")
        case .wouldDismiss: String(localized: "would dismiss")
        case .unsure, .wouldBeUnsure: String(localized: "unsure")
        case .mergeHeld: String(localized: "same person, held")
        case .distinctHeld: String(localized: "different, not applied")
        case .unavailable: String(localized: "unavailable")
        }
    }

    var sentence: String {
        switch self {
        case .merged: String(localized: "Merged as an undoable rule.")
        case .wouldMerge, .wouldDismiss, .wouldBeUnsure:
            String(localized: "Shadow judge: not acted on; the suggestion stays for you.")
        case .dismissed: String(localized: "Dismissed; this pair is not suggested again.")
        case .unsure: String(localized: "Left for you to decide.")
        case .mergeHeld:
            String(
                // swiftlint:disable:next line_length
                localized: "Not merged: a safeguard held it back (it involves you, a side is a shared mailbox or now resolves to someone else) or the suggestion was already settled."
            )
        case .distinctHeld: String(localized: "Not dismissed: the suggestion was already settled or gone.")
        case .unavailable: String(localized: "Not judged; the suggestion stays pending and is asked again.")
        }
    }
}
