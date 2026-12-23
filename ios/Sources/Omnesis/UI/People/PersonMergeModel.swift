// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation

/// The gateway calls behind merging one person with another.
struct PersonMergeGateway: Sendable {
    var person: @Sendable (String) async throws -> PersonDetail
    var rules: @Sendable (String) async throws -> [MergeRule]
    var search: @Sendable (String) async throws -> [PersonSummary]
    var create: @Sendable (NewMergeRule) async throws -> Void
    var deleteRule: @Sendable (String) async throws -> Void
}

extension PersonMergeGateway {
    private static let maxRulePages = 5

    init(client: SearchClient) {
        self.init(
            person: { try await client.getPerson(id: $0) },
            rules: { personId in
                var rules: [MergeRule] = []
                var cursor: String?
                for _ in 0 ..< Self.maxRulePages {
                    let page = try await client.personMergeRules(id: personId, cursor: cursor)
                    rules += page.rules
                    cursor = page.pageInfo?.nextCursor
                    if cursor == nil { break }
                }
                return rules
            },
            search: { try await client.listPeoplePage(query: $0, limit: 20).items },
            create: { try await client.createMergeRule($0) },
            deleteRule: { try await client.deleteMergeRule(id: $0) }
        )
    }
}

private let mergeAliasOrder = ["email", "phone", "lid", "name"]

/// The alias a merge rule is keyed on for a person: the strongest identifier
/// they have. A person with none falls back to the canonical name, which
/// matches more loosely.
func bestMergeAlias(_ person: PersonDetail) -> MergeRuleSide? {
    for type in mergeAliasOrder {
        if let alias = person.aliases.first(where: { $0.aliasType == type && $0.alias.nilIfBlank != nil }) {
            return MergeRuleSide(aliasType: type, alias: alias.alias)
        }
    }
    return person.canonicalName.nilIfBlank.map { MergeRuleSide(aliasType: "name", alias: $0) }
}

/// Whether `side` is the canonical name standing in for a person who has no
/// alias of their own.
func isFallbackAlias(_ person: PersonDetail, _ side: MergeRuleSide) -> Bool {
    side.aliasType == "name"
        && !person.aliases.contains { mergeAliasOrder.contains($0.aliasType) && $0.alias.nilIfBlank != nil }
}

/// The merges a person is currently part of; empty when none are.
private func mergeSignature(_ person: PersonDetail) -> [String] {
    [person.mergedInto.map { "into:\($0)" }].compactMap(\.self) + (person.mergedFrom ?? []).map(\.id).sorted()
}

/// Merging this person with another, and removing the rules that merged them.
@available(iOS 17.0, macOS 14.0, *)
@MainActor
@Observable
final class PersonMergeModel {
    /// What choosing the other person of a merge has reached.
    struct Picker {
        var query = ""
        var results: [PersonSummary] = []
        var searching = false
        var selected: PersonSummary?
        /// `selected` with its aliases, once they have loaded.
        var target: PersonDetail?
        /// Whether `target` survives rather than the person whose page this is.
        var keepTarget = false
        var reason = ""
        var creating = false
        var error: Error?
    }

    enum Progress { case applying, updating }

    enum Notice {
        /// The gateway recorded the merge and has not joined the identities yet.
        case stillApplying
        case deleteFailed(Error)
    }

    private static let searchDebounce = Duration.milliseconds(250)
    private static let createPolls = 15
    private static let deletePolls = 8

    /// Active rules that touch this person. Empty until loaded, and where the
    /// gateway cannot list them.
    private(set) var rules: [MergeRule] = []
    var picker: Picker?
    private(set) var progress: Progress?
    private(set) var notice: Notice?
    /// Goes up each time the people graph changed under this page, which then reloads.
    private(set) var revision = 0

    private let personId: String
    private let sleep: @Sendable (Duration) async throws -> Void
    private var searchTask: Task<Void, Never>?
    private var resolveTask: Task<Void, Never>?

    init(
        personId: String,
        rules: [MergeRule] = [],
        picker: Picker? = nil,
        progress: Progress? = nil,
        notice: Notice? = nil,
        sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
    ) {
        self.personId = personId
        self.rules = rules
        self.picker = picker
        self.progress = progress
        self.notice = notice
        self.sleep = sleep
    }

    func loadRules(_ gateway: PersonMergeGateway) async {
        if let loaded = try? await gateway.rules(personId) { rules = loaded }
    }

    // MARK: Choosing the other person

    func openPicker() {
        picker = Picker()
        notice = nil
    }

    func closePicker() {
        guard picker?.creating != true else { return }
        searchTask?.cancel()
        resolveTask?.cancel()
        picker = nil
    }

    func dismissNotice() {
        notice = nil
    }

    @discardableResult
    func search(_ query: String, gateway: PersonMergeGateway) -> Task<Void, Never>? {
        searchTask?.cancel()
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        picker?.query = query
        picker?.error = nil
        picker?.searching = !term.isEmpty
        guard !term.isEmpty else {
            picker?.results = []
            return nil
        }
        let task = Task {
            do {
                try await sleep(Self.searchDebounce)
                let found = try await gateway.search(term)
                guard !Task.isCancelled else { return }
                picker?.results = found.filter { $0.id != personId }
            } catch {
                guard !Task.isCancelled else { return }
                picker?.results = []
                picker?.error = error
            }
            picker?.searching = false
        }
        searchTask = task
        return task
    }

    @discardableResult
    func select(_ person: PersonSummary, gateway: PersonMergeGateway) -> Task<Void, Never> {
        searchTask?.cancel()
        resolveTask?.cancel()
        picker?.selected = person
        picker?.target = nil
        picker?.keepTarget = false
        picker?.searching = false
        picker?.error = nil
        let task = Task {
            do {
                let detail = try await gateway.person(person.id)
                guard !Task.isCancelled else { return }
                picker?.target = detail
            } catch {
                guard !Task.isCancelled else { return }
                picker?.selected = nil
                picker?.error = error
            }
        }
        resolveTask = task
        return task
    }

    /// Back from the chosen person to the search results.
    func clearSelection() {
        guard picker?.creating != true else { return }
        resolveTask?.cancel()
        picker?.selected = nil
        picker?.target = nil
        picker?.error = nil
    }

    // MARK: Changing the graph

    /// Record the rule between `person`, whose page this is, and the chosen
    /// target, then wait for it to show.
    func create(from person: PersonDetail, gateway: PersonMergeGateway) async {
        guard let current = picker, !current.creating, let target = current.target,
              let sideA = bestMergeAlias(person), let sideB = bestMergeAlias(target) else { return }
        picker?.creating = true
        picker?.error = nil
        do {
            try await gateway.create(NewMergeRule(
                sideA: sideA,
                sideB: sideB,
                winnerSide: current.keepTarget ? "b" : "a",
                reason: current.reason.trimmingCharacters(in: .whitespacesAndNewlines).nilIfBlank
            ))
        } catch {
            picker?.creating = false
            picker?.error = error
            return
        }
        picker = nil
        progress = .applying
        let personId = personId
        let applied = await poll(Self.createPolls) {
            if try await gateway.person(personId).mergedInto != nil { return true }
            return try await gateway.person(target.id).mergedInto != nil
        }
        await finish(applied ? nil : .stillApplying, gateway: gateway)
    }

    /// Remove one rule touching `person`, then wait for the identities it joined to split.
    func deleteRule(_ ruleId: String, person: PersonDetail, gateway: PersonMergeGateway) async {
        guard progress == nil else { return }
        progress = .updating
        notice = nil
        do {
            try await gateway.deleteRule(ruleId)
        } catch {
            progress = nil
            notice = .deleteFailed(error)
            return
        }
        let before = mergeSignature(person)
        if !before.isEmpty {
            let personId = personId
            _ = await poll(Self.deletePolls) {
                try await mergeSignature(gateway.person(personId)) != before
            }
        }
        await finish(nil, gateway: gateway)
    }

    private func finish(_ outcome: Notice?, gateway: PersonMergeGateway) async {
        await loadRules(gateway)
        progress = nil
        notice = outcome
        revision += 1
    }

    /// Asks `done` once a second. A failed ask counts as "not yet": the change
    /// itself is already recorded.
    private func poll(_ times: Int, _ done: @Sendable () async throws -> Bool) async -> Bool {
        for _ in 0 ..< times {
            guard await (try? sleep(.seconds(1))) != nil else { return false }
            if await (try? done()) == true { return true }
        }
        return false
    }
}
