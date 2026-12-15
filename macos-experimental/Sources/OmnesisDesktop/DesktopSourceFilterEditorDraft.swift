// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Omnesis

/// A sheet edits a private copy. Only Apply changes the enclosing access level.
struct DesktopSourceFilterDraft {
    let source: AccessSourceInstance
    let initial: ScopePolicy?
    let writable: Bool
    var mode: ScopeFilterMode
    private(set) var policy: ScopePolicy
    private(set) var editor: SourceFilterEditor?

    init(
        source: AccessSourceInstance,
        levelId: String,
        capability: String,
        initialPolicy: ScopePolicy?,
        authoringEnabled: Bool,
        editor: SourceFilterEditor? = nil
    ) {
        self.source = source
        var copy = initialPolicy ?? .empty(sourceId: source.id, levelId: levelId, capability: capability)
        copy.audience.accessLevel = levelId
        copy.audience.capability = capability
        initial = initialPolicy == nil ? nil : copy
        policy = copy
        mode = ScopeFilterMode(policy: copy, hasSavedPolicy: initialPolicy != nil)
        writable = authoringEnabled && copy.editable && copy.sourceId == source.id
        accept(editor)
    }

    var refs: [ScopeRef] { policy.rules.flatMap(\.match) }

    var dirty: Bool {
        writable && scopeFilterHasChanges(initial: initial, policy: policy, mode: mode)
    }

    /// Only remove saved entries if the account or a field it used is gone.
    var removalOnly: Bool {
        guard source.available, source.filterable != false else { return true }
        guard let editor else { return false }
        guard editor.connected else { return true }
        return initial?.rules.first?.match.contains { editor.field($0.editorField) == nil } == true
    }

    var ready: Bool { writable && !removalOnly && editor?.canChooseMatches == true }

    var commit: ScopeFilterCommit {
        guard writable else { return .blocked }
        if removalOnly {
            guard let initial else { return .blocked }
            return scopeDisconnectedFilterCommit(mode: mode, policy: policy, initial: initial)
        }
        guard mode == .all || ready else { return .blocked }
        return ScopeFilterCommitState(
            mode: mode,
            policy: mode.applying(to: policy),
            sourceId: source.id,
            authoringEnabled: writable
        ).decision
    }

    mutating func accept(_ value: SourceFilterEditor?) {
        guard let value, value.sourceId == source.id else { return }
        let wasRemovalOnly = removalOnly
        editor = value
        // A late disconnection cannot turn earlier additions into saved entries.
        guard !wasRemovalOnly, removalOnly || refs.contains(where: { value.field($0.editorField) == nil }) else { return }
        policy = initial ?? .empty(sourceId: source.id, levelId: policy.audience.accessLevel, capability: policy.audience.capability)
        mode = ScopeFilterMode(policy: policy, hasSavedPolicy: initial != nil)
    }

    mutating func toggle(_ group: [ScopeRef]) {
        guard ready, mode != .all else { return }
        policy.rules[0].match = scopeTogglingGroup(group, selected: refs)
    }

    mutating func remove(_ ref: ScopeRef) {
        guard writable, ready || removalOnly else { return }
        policy.rules[0].match.removeAll { scopeRefIdentityMatches($0, ref) }
    }

    /// Keep the selection when going back to change the mode, even when ultimately clearing the filter.
    var previewPolicy: ScopePolicy {
        policy.editable ? mode.applying(to: policy) : policy
    }
}
