// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// A grouped picker option is an explicit snapshot, never an implicit alias in a saved rule.
public func scopeOptionReferences(_ option: ScopeOption) -> [ScopeRef] {
    let related = option.ref.capability == "membership" ? (option.relatedRefs ?? []).filter {
        $0.capability == option.ref.capability && $0.field == option.ref.field && $0.device == option.ref.device
    } : []
    var seen = Set<ScopePickerItemIdentity>()
    return ([option.ref] + related).filter { seen.insert(.init($0)).inserted }
}

public enum ScopeGroupSelection: Equatable { case none, partial, all }

public func scopeGroupSelection(_ group: [ScopeRef], selected: [ScopeRef]) -> ScopeGroupSelection {
    let identities = Set(selected.map(ScopePickerItemIdentity.init))
    let count = group.filter { identities.contains(.init($0)) }.count
    return count == 0 ? .none : count == group.count ? .all : .partial
}

/// One state update adds every missing exact reference, or removes the whole group when all were selected.
public func scopeTogglingGroup(_ group: [ScopeRef], selected: [ScopeRef]) -> [ScopeRef] {
    let remove = scopeGroupSelection(group, selected: selected) == .all
    let identities = Set(group.map(ScopePickerItemIdentity.init))
    if remove { return selected.filter { !identities.contains(.init($0)) } }
    var next = selected
    var seen = Set(selected.map(ScopePickerItemIdentity.init))
    next.append(contentsOf: group.filter { seen.insert(.init($0)).inserted })
    return next
}

/// Read-only inspection returns opaque ids for navigation, with an explicit reason for each hidden record.
public struct ScopeUncheckedRecords: Decodable, Equatable, Sendable {
    public struct Item: Decodable, Equatable, Identifiable, Sendable {
        public let id: String
        public let title: String
        public let reason: String
        public var reasonLabel: String {
            reason == "older" ? String(localized: "Outdated filter details") : String(localized: "Missing filter details")
        }

        public init(id: String, title: String, reason: String) {
            self.id = id
            self.title = title
            self.reason = reason
        }
    }

    public let sourceId: String
    public let items: [Item]
    public let nextCursor: String?
    public init(sourceId: String, items: [Item], nextCursor: String? = nil) {
        self.sourceId = sourceId
        self.items = items
        self.nextCursor = nextCursor
    }
}

/// A separate path is useful only when the option's own label does not already include its parent.
public func scopeOptionPathHint(_ option: ScopeOption) -> String? {
    guard let path = option.path, path.count > 1 else { return nil }
    let parents = Array(path.dropLast())
    guard let parent = parents.last,
          !option.label.hasPrefix(parent + "/"), !option.label.hasPrefix(parent + "\\"),
          !option.label.hasPrefix(parents.joined(separator: "/") + "/"),
          !option.label.hasPrefix(parents.joined(separator: "\\") + "\\") else { return nil }
    return parents.joined(separator: " / ")
}

/// Reject a page from another account and retain one row per document across a changing list.
public func scopeAppendingUnchecked(_ page: ScopeUncheckedRecords, to previous: ScopeUncheckedRecords?) throws -> ScopeUncheckedRecords {
    guard let previous else { return page }
    guard previous.sourceId == page.sourceId else { throw GatewayClient.Error.invalidResponse }
    var seen = Set(previous.items.map(\.id))
    let items = previous.items + page.items.filter { seen.insert($0.id).inserted }
    return .init(sourceId: page.sourceId, items: items, nextCursor: page.nextCursor)
}

public func scopeUncheckedCountText(_ count: Int) -> String {
    count == 1 ? String(localized: "1 item cannot be checked and will be hidden.")
        : String(localized: "\(count.formatted()) items cannot be checked and will be hidden.")
}
