// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// One recorded merge to undo, and the group it was recorded in.
struct MergeUndoTarget: Hashable {
    let ruleId: String
    let groupId: String?
}

/// Undo every rule in `targets`: a cluster merge as the one group it was
/// recorded as, the rest rule by rule. A gateway without the group route has
/// its rules removed one at a time.
func undoMerges(
    _ targets: [MergeUndoTarget],
    deleteGroup: (String) async throws -> Void,
    deleteRule: (String) async throws -> Void
) async throws {
    var groups: [String] = []
    var rulesByGroup: [String: [String]] = [:]
    var seen = Set<MergeUndoTarget>()
    for target in targets where seen.insert(target).inserted {
        guard let group = target.groupId else {
            try await deleteRule(target.ruleId)
            continue
        }
        if rulesByGroup[group] == nil { groups.append(group) }
        rulesByGroup[group, default: []].append(target.ruleId)
    }
    for group in groups {
        do {
            try await deleteGroup(group)
        } catch GatewayClient.Error.notFound {
            for ruleId in rulesByGroup[group] ?? [] {
                try await deleteRule(ruleId)
            }
        }
    }
}
