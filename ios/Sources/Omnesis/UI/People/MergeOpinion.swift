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

    /// What Omnesis makes of the pair: the assistant's view, or the automatic check's where the assistant has none.
    var sentence: String {
        switch verdict {
        case "merge": String(localized: "Omnesis thinks this is the same person, but wants you to check.")
        case "distinct": String(localized: "Omnesis thinks these are different people.")
        case .some where needsOperator: String(localized: "Omnesis isn’t sure and leaves this to you.")
        case .some: String(localized: "Omnesis isn’t sure yet.")
        case nil:
            switch judgement.flatMap(JudgementOutcome.init) {
            case .merged, .wouldMerge, .mergeHeld:
                String(localized: "Omnesis thinks this is the same person, but wants you to check.")
            case .dismissed, .wouldDismiss, .distinctHeld: String(localized: "Omnesis thinks these are different people.")
            case .unsure, .wouldBeUnsure, .unavailable, nil: String(localized: "Omnesis isn’t sure yet.")
            }
        }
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

    var label: String {
        switch self {
        case .merged, .wouldMerge: String(localized: "same person")
        case .dismissed, .wouldDismiss: String(localized: "different people")
        case .unsure, .wouldBeUnsure: String(localized: "not sure")
        case .mergeHeld: String(localized: "same person, not merged")
        case .distinctHeld: String(localized: "different people, not dismissed")
        case .unavailable: String(localized: "could not check")
        }
    }

    var sentence: String {
        switch self {
        case .merged: String(localized: "Omnesis merged them. You can undo it.")
        case .wouldMerge, .wouldDismiss, .wouldBeUnsure:
            String(localized: "This check only gives an opinion. Nothing was changed.")
        case .dismissed: String(localized: "Omnesis dismissed this and won’t suggest it again.")
        case .unsure: String(localized: "Left for you to decide.")
        case .mergeHeld:
            String(
                // swiftlint:disable:next line_length
                localized: "Not merged, because one of them is you, a shared mailbox or somebody already merged, or because this was already settled."
            )
        case .distinctHeld: String(localized: "Not dismissed, because this was already settled.")
        case .unavailable: String(localized: "The check could not run. Omnesis will try again.")
        }
    }
}

/// How to tell a person from others of the same name, strongest first: addresses and numbers, then other names. An
/// app's internal identifier says nothing to a reader, so it only stands in where there is nothing else.
func mergeIdentifiers(_ person: MergeRulePerson) -> [String] {
    let rank = ["email": 0, "phone": 1, "name": 3]
    let aliases = (person.aliases ?? [])
        .filter { $0.alias.nilIfBlank != nil && $0.alias != person.canonicalName }
        .sorted { (rank[$0.aliasType] ?? 2, $0.alias) < (rank[$1.aliasType] ?? 2, $1.alias) }
    let readable = aliases.filter { $0.aliasType != "lid" }
    return (readable.isEmpty && person.canonicalName.nilIfBlank == nil ? aliases : readable).map(\.alias)
}
