// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Omnesis

/// The source decisions of one capability, changed the way the portal's grant builder changes them:
/// each change keeps every other decision as it stands.
extension AccessSourceBoundary {
    /// What a new capability starts with: no source until one is chosen.
    static let none = AccessSourceBoundary(mode: .allowlist, sourceIds: [])

    func allows(_ id: String) -> Bool {
        switch mode {
        case .all: true
        case .allowlist: sourceIds.contains(id)
        case .denylist: !sourceIds.contains(id)
        }
    }

    /// Whether a source connected later is shared too.
    var allowsFutureSources: Bool {
        mode != .allowlist
    }

    /// Whether every source, now and later, is shared: what keeping watches needs.
    var readsEverySource: Bool {
        mode == .all || (mode == .denylist && sourceIds.isEmpty)
    }

    func allowing(_ id: String, _ allowed: Bool) -> AccessSourceBoundary {
        if mode == .all {
            return allowed ? self : AccessSourceBoundary(mode: .denylist, sourceIds: [id])
        }
        var listed = Set(sourceIds)
        if (mode == .allowlist) == allowed { listed.insert(id) } else { listed.remove(id) }
        return AccessSourceBoundary(mode: mode, sourceIds: listed.sorted())
    }

    /// Changes only whether sources connected later are shared, keeping each current decision.
    func allowingFutureSources(_ allowed: Bool, known: [String]) -> AccessSourceBoundary {
        let allowedNow = known.filter(allows)
        guard allowed else { return AccessSourceBoundary(mode: .allowlist, sourceIds: Array(Set(allowedNow)).sorted()) }
        if allowedNow.count == known.count { return AccessSourceBoundary(mode: .all, sourceIds: []) }
        return AccessSourceBoundary(mode: .denylist, sourceIds: Array(Set(known).subtracting(allowedNow)).sorted())
    }

    /// Allow all: every current source, leaving whether later ones are shared as it was.
    func allowingAll(known: [String]) -> AccessSourceBoundary {
        switch mode {
        case .all: AccessSourceBoundary(mode: .all, sourceIds: [])
        case .denylist: AccessSourceBoundary(mode: .denylist, sourceIds: [])
        case .allowlist: AccessSourceBoundary(mode: .allowlist, sourceIds: Array(Set(known)).sorted())
        }
    }

    /// Block all: nothing now and nothing later, so a source connected afterwards stays blocked.
    static var blockingAll: AccessSourceBoundary {
        .none
    }

    /// Whether at least one current source can be read. With no source known yet this holds; an
    /// empty allowlist is refused on its own.
    func readsAny(of known: [String]) -> Bool {
        mode == .all || known.isEmpty || known.contains(where: allows)
    }
}

/// An assistant's permissions while they are being changed: the portal's grant builder state, with
/// the same rules for what may be saved.
struct DesktopGrantDraft: Equatable {
    /// One capability's per-source filters, set in the portal. The app keeps them as they were saved and sends
    /// back the filters of the accounts the capability still shares, with the revision the save is checked against.
    struct Filters: Equatable {
        var revision: Int?
        var policies: [ScopePolicy] = []

        func shared(by sources: AccessSourceBoundary) -> [ScopePolicy] {
            policies.filter { sources.allows($0.sourceId) }
        }

        /// What the filters do, whichever capability they are written for.
        var content: [ScopePolicy] {
            policies.map { policy in
                var copy = policy
                copy.audience.accessLevel = ""
                copy.audience.capability = ""
                return copy
            }
            .sorted { $0.sourceId < $1.sourceId }
        }
    }

    struct Answer: Equatable {
        var sources: AccessSourceBoundary
        var reviewed: Bool
        var policyFamilyId: String
        var watches: AccessWatchApproval
        var filters = Filters()
    }

    var answer: Answer?
    var direct: AccessSourceBoundary?
    var directFilters = Filters()
    var notes = false

    init(answer: Answer? = nil, direct: AccessSourceBoundary? = nil, notes: Bool = false) {
        self.answer = answer
        self.direct = direct
        self.notes = notes
    }

    init(rules: [AccessGrantRule], fallbackPolicyFamilyId: String) {
        for rule in rules {
            switch rule {
            case .notes: notes = true
            case .direct(let sources, let revision, let policies):
                guard direct == nil else { continue }
                direct = sources
                directFilters = Filters(revision: revision, policies: policies)
            case .answer(let sources, let release, let watches, let revision, let policies):
                guard answer == nil else { continue }
                let reviewed: Bool, policy: String
                switch release {
                case .reviewed(let family): (reviewed, policy) = (true, family)
                case .unreviewed: (reviewed, policy) = (false, fallbackPolicyFamilyId)
                }
                answer = Answer(
                    sources: sources,
                    reviewed: reviewed,
                    policyFamilyId: policy,
                    watches: watches,
                    filters: Filters(revision: revision, policies: policies)
                )
            }
        }
    }

    /// The rules the library stores, in the portal's order.
    var rules: [AccessGrantRule] {
        var rules: [AccessGrantRule] = []
        if let answer {
            rules.append(.answer(
                sources: answer.sources,
                release: answer.reviewed ? .reviewed(policyFamilyId: answer.policyFamilyId) : .unreviewed,
                watches: answer.watches,
                filterRevision: answer.filters.revision,
                scopePolicies: answer.filters.shared(by: answer.sources)
            ))
        }
        if let direct {
            rules.append(.direct(
                sources: direct,
                filterRevision: directFilters.revision,
                scopePolicies: directFilters.shared(by: direct)
            ))
        }
        if notes { rules.append(.notes) }
        return rules
    }

    /// Whether asking and reading use one list of sources, edited once.
    var sharesSources: Bool {
        guard let answer, let direct else { return true }
        return answer.sources == direct && filtersMatch
    }

    /// Whether a capability holds a filter for an account it shares.
    var hasFilters: Bool {
        !(answer.map { $0.filters.shared(by: $0.sources) } ?? []).isEmpty
            || !(direct.map { directFilters.shared(by: $0) } ?? []).isEmpty
    }

    /// Whether asking and reading filter the same accounts the same way, so one list can stand for both.
    var filtersMatch: Bool {
        guard answer != nil, direct != nil else { return true }
        return answer?.filters.content == directFilters.content
    }

    mutating func setAnswer(_ on: Bool, defaultPolicyFamilyId: String) {
        guard on != (answer != nil) else { return }
        answer = on ? Answer(
            sources: direct ?? .none,
            reviewed: !defaultPolicyFamilyId.isEmpty,
            policyFamilyId: defaultPolicyFamilyId,
            watches: .off
        ) : nil
    }

    mutating func setDirect(_ on: Bool) {
        guard on != (direct != nil) else { return }
        direct = on ? (answer?.sources ?? .none) : nil
    }

    /// Changes the sources of asking or of reading, or of both when `together`: one list then
    /// stands for both.
    mutating func updateSources(answer forAnswer: Bool, together: Bool, _ change: (AccessSourceBoundary) -> AccessSourceBoundary) {
        if forAnswer || together, let current = answer?.sources {
            answer?.sources = change(current)
            if together, direct != nil { direct = answer?.sources }
        } else if let current = direct {
            direct = change(current)
            if together, answer != nil { answer?.sources = direct ?? current }
        }
    }

    /// Keeps one list for both, starting from asking's. Filters that differ between the two are left apart.
    mutating func shareSources() {
        guard filtersMatch else { return }
        if let sources = answer?.sources, direct != nil { direct = sources }
    }

    static let noCapabilityMessage = "Select at least one thing this assistant can do."
    static let watchesNeedAnswerMessage =
        "Watches needs Answer over every source without filters: the assistant learns what a watch saw only by asking Answer."

    /// Why these permissions can't be saved, or nil. `known` are the sources the library knows now.
    func problem(known: [String]) -> String? {
        if answer == nil, direct == nil, !notes { return Self.noCapabilityMessage }
        let boundaries: [(String, AccessSourceBoundary)] = if let answer, let direct, sharesSources {
            [("Asking and reading", answer.sources)]
        } else {
            [answer.map { ("Asking", $0.sources) }, direct.map { ("Reading", $0) }].compactMap { $0 }
        }
        for (scope, sources) in boundaries {
            if sources.mode == .allowlist, sources.sourceIds.isEmpty { return "Choose at least one source for \(scope.lowercased())." }
            if !sources.readsAny(of: known) { return "\(scope) would not be able to read any source." }
        }
        if let answer {
            if answer.watches != .off, !answer.sources.readsEverySource || !answer.filters.shared(by: answer.sources).isEmpty {
                return Self.watchesNeedAnswerMessage
            }
            if answer.reviewed, answer.policyFamilyId.isEmpty {
                return "Choose a privacy policy for answers, or let answers leave unchecked."
            }
        }
        return nil
    }
}
