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
    /// A deselected account keeps its filter in the editor until the owner saves or cancels.
    struct Filters: Equatable {
        var revision: Int?
        var policies: [ScopePolicy] = []

        func shared(by sources: AccessSourceBoundary) -> [ScopePolicy] {
            policies.filter { sources.allows($0.sourceId) }
        }

        func policy(sourceId: String) -> ScopePolicy? {
            policies.first { $0.sourceId == sourceId }
        }

        mutating func setPolicy(_ policy: ScopePolicy?, sourceId: String) {
            guard let policy else {
                policies.removeAll { $0.sourceId == sourceId }
                return
            }
            guard policy.sourceId == sourceId, policy.editable, policy.withinLimits,
                  !policy.rules[0].match.isEmpty else { return }
            if let index = policies.firstIndex(where: { $0.sourceId == sourceId }) {
                policies[index] = policy
            } else {
                policies.append(policy)
            }
        }

        func shared(by sources: AccessSourceBoundary, levelId: String, capability: String) -> [ScopePolicy] {
            shared(by: sources).map { Self.rebound($0, levelId: levelId, capability: capability) }
        }

        static func rebound(_ policy: ScopePolicy, levelId: String, capability: String) -> ScopePolicy {
            var copy = policy
            copy.audience.accessLevel = levelId
            copy.audience.capability = capability
            return copy
        }

        /// Labels and the order the owner picked items in are presentation details.
        func matches(_ other: Filters) -> Bool {
            guard policies.count == other.policies.count else { return false }
            return policies.allSatisfy { policy in
                guard let candidate = other.policy(sourceId: policy.sourceId),
                      policy.otherwise == candidate.otherwise, policy.rules.count == candidate.rules.count else { return false }
                return zip(policy.rules, candidate.rules).allSatisfy { lhs, rhs in
                    lhs.action == rhs.action
                        && Set(lhs.match.map(ScopePickerItemIdentity.init)) == Set(rhs.match.map(ScopePickerItemIdentity.init))
                }
            }
        }
    }

    struct Answer: Equatable {
        var sources: AccessSourceBoundary
        var reviewed: Bool
        var policyFamilyId: String
        var watches: AccessWatchApproval
        /// A missing choice shows the default but stays absent on the wire until explicitly changed.
        var agentAppApprovals: AccessAgentAppApprovals?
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
            case .answer(let sources, let release, let watches, let agentAppApprovals, let revision, let policies):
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
                    agentAppApprovals: agentAppApprovals,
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
                agentAppApprovals: answer.agentAppApprovals,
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
        return answer.sources.mode == direct.mode && Set(answer.sources.sourceIds) == Set(direct.sourceIds) && filtersMatch
    }

    /// Whether a capability holds a filter for an account it shares.
    var hasFilters: Bool {
        !(answer.map { $0.filters.shared(by: $0.sources) } ?? []).isEmpty
            || !(direct.map { directFilters.shared(by: $0) } ?? []).isEmpty
    }

    /// Whether asking and reading filter the same accounts the same way, so one list can stand for both.
    var filtersMatch: Bool {
        guard answer != nil, direct != nil else { return true }
        return answer?.filters.matches(directFilters) == true
    }

    mutating func setAnswer(_ on: Bool, defaultPolicyFamilyId: String) {
        guard on != (answer != nil) else { return }
        answer = on ? Answer(
            sources: .none,
            reviewed: !defaultPolicyFamilyId.isEmpty,
            policyFamilyId: defaultPolicyFamilyId,
            watches: .off
        ) : nil
    }

    mutating func setDirect(_ on: Bool, levelId: String = "new", authoringEnabled: Bool = true) {
        guard on != (direct != nil) else { return }
        direct = on ? AccessSourceBoundary.none : nil
        directFilters = Filters()
        if on, authoringEnabled || answer?.filters.policies.isEmpty != false {
            copyAnswer(levelId: levelId)
        }
    }

    mutating func copyAnswer(levelId: String) {
        guard let answer, direct != nil else { return }
        direct = answer.sources
        directFilters.policies = answer.filters.policies.map { Filters.rebound($0, levelId: levelId, capability: "direct") }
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

    static let noCapabilityMessage = "Select at least one thing this assistant can do."
    static let watchesNeedAnswerMessage =
        "Watches need unfiltered answers from all current and future sources. Turn off watches to keep your source limits."

    /// Why these permissions can't be saved, or nil. `known` are the sources the library knows now.
    func problem(known: [String]) -> String? {
        if answer == nil, direct == nil, !notes { return Self.noCapabilityMessage }
        let boundaries: [(String, AccessSourceBoundary)] = if let answer, let direct, sharesSources {
            [("Asking and reading", answer.sources)]
        } else {
            [answer.map { ("Asking", $0.sources) }, direct.map { ("Reading", $0) }].compactMap { $0 }
        }
        for (scope, sources) in boundaries {
            if Set(sources.sourceIds).count > 256 { return "\(scope) can record at most 256 source selections." }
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

extension DesktopGrantDraft {
    /// Filter editing can be unavailable while an existing level still has enforced filters.
    /// Withdrawing a capability is safe, but a remaining capability must retain its filters.
    func preservesFilters(of saved: Self) -> Bool {
        if let answer, answer.filters.shared(by: answer.sources) != (saved.answer?.filters.policies ?? []) { return false }
        if let direct, directFilters.shared(by: direct) != saved.directFilters.policies { return false }
        return true
    }

    /// A copy made for a single assistant has its own level id and revisions. Bind every write to
    /// the target the gateway returned, including the revisions of capabilities removed entirely.
    func updateBody(levelId: String, revision: Int, saved: Self) throws -> [String: Any] {
        var edited = self
        var expected: [String: Int] = [:]
        if let answer = saved.answer { expected["answer"] = answer.filters.revision ?? 0 }
        if saved.direct != nil { expected["direct"] = saved.directFilters.revision ?? 0 }
        if let answer {
            edited.answer?.filters = Filters(
                revision: expected["answer"],
                policies: answer.filters.shared(by: answer.sources, levelId: levelId, capability: "answer")
            )
        }
        if let direct {
            edited.directFilters = Filters(
                revision: expected["direct"],
                policies: directFilters.shared(by: direct, levelId: levelId, capability: "direct")
            )
        }
        let data = try JSONEncoder().encode(edited.rules)
        guard var encoded = try JSONSerialization.jsonObject(with: data) as? [[String: Any]] else {
            throw DesktopAPIError.message("The access level could not be prepared. Review its permissions.")
        }
        if let previous = saved.answer, previous.watches != .off, answer?.watches == .off,
           let index = encoded.firstIndex(where: { $0["capability"] as? String == "answer" }) {
            encoded[index]["watches"] = "off"
        }
        var body: [String: Any] = ["expectedRevision": revision, "rules": encoded]
        if edited.hasFilters || expected.values.contains(where: { $0 > 0 }) {
            body["expectedFilterRevisions"] = expected
        }
        return body
    }
}
