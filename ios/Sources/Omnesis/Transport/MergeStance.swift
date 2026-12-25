// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// What Omnesis makes of two people who may be the same. The cases every client agrees on are in
/// `wire-fixtures/merge-suggestions.json`.
public enum MergeStance: String, Sendable {
    case same, different, unsure, unchecked

    /// Nil when nothing has looked at the pair. The judgement's lane is its answer; its verdict only says whether the
    /// model replied. An assistant and a judgement that disagree leave the pair unsure.
    public init?(verdict: String?, status: String?, judged: Bool, lane: String?) {
        let assistant = verdict.flatMap { $0.isEmpty ? nil : Self(verdict: $0, status: status) }
        let check = judged ? Self(lane: lane) : nil
        guard let either = assistant ?? check else { return nil }
        self = either == (check ?? either) ? either : .unsure
    }

    /// A merge the assistant decided takes the pair out of the pending ones, so one that is still there was refused and
    /// settled nothing.
    private init(verdict: String, status: String?) {
        switch verdict {
        case "merge": self = status == "accepted" || status == "denied" ? .same : .unsure
        case "distinct": self = .different
        default: self = .unsure
        }
    }

    /// A held lane, or one this build does not know, settled nothing.
    private init(lane: String?) {
        switch lane {
        case "merge": self = .same
        case "distinct": self = .different
        case "unavailable": self = .unchecked
        default: self = .unsure
        }
    }

    public var sentence: String {
        switch self {
        case .same: String(localized: "Omnesis thinks this is the same person.")
        case .different: String(localized: "Omnesis thinks these are different people.")
        case .unsure: String(localized: "Omnesis isn’t sure and leaves this to you.")
        case .unchecked: String(localized: "Omnesis couldn’t check this one.")
        }
    }

    /// Whether a group's people start ticked: only when every opinion on its pairs is that they are the same.
    public static func startsTicked(_ stances: [MergeStance?]) -> Bool {
        stances.allSatisfy { $0 == nil || $0 == .same }
    }
}

extension MergeCandidate {
    public var stance: MergeStance? {
        MergeStance(verdict: adjudicationVerdict, status: status, judged: judgement != nil, lane: judgement?.lane)
    }
}

/// Which people of each group a merge takes in: those the owner ticked or unticked, and for the rest what the group
/// starts with. Kept by group, so loading the list again changes no choice.
public struct MergeTicks {
    private var chosen: [String: [String: Bool]] = [:]

    public init() {}

    public func ticked(_ people: [String], in group: String, startsTicked: Bool) -> [String] {
        people.filter { chosen[group]?[$0] ?? startsTicked }
    }

    public mutating func set(_ people: [String], in group: String, ticked: Bool) {
        for person in people {
            chosen[group, default: [:]][person] = ticked
        }
    }

    /// Drops the choices about a group once it is answered.
    public mutating func forget(_ group: String) {
        chosen[group] = nil
    }
}
