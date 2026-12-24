// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation

/// The configuration editor: the gateway's own description of its settings, and the owner's edits.
@MainActor
@Observable
final class ConfigurationModel {
    private(set) var schema: ConfigNode?
    var draft: ConfigDraft?
    private(set) var loadError: Error?
    private(set) var failure: Error?
    private(set) var problems: [ConfigDraft.Path: String] = [:]
    private(set) var saving = false
    private(set) var savedCount: Int?
    /// The configuration changed elsewhere while there were unsaved edits.
    private(set) var changedElsewhere = false
    /// Counts the times the fields must take their text from the draft again.
    private(set) var generation = 0
    let frozen: Bool

    init(schema: ConfigNode? = nil, draft: ConfigDraft? = nil, problems: [ConfigDraft.Path: String] = [:], frozen: Bool = false) {
        self.schema = schema
        self.draft = draft
        self.problems = problems
        self.frozen = frozen
    }

    func load(_ admin: AdminClient?) async {
        guard !frozen, !saving, let admin else { return }
        do {
            async let description = admin.configurationSchema()
            async let current = admin.gatewayConfiguration()
            let (node, configuration) = try await (description, current)
            guard !saving else { return }
            schema = node
            adopt(configuration)
            loadError = nil
        } catch {
            if !Task.isCancelled { loadError = error }
        }
    }

    /// Reads the configuration again before the review, so what is reviewed is what will change.
    /// False when it could not be read, or nothing is left to save.
    func prepareReview(_ admin: AdminClient?) async -> Bool {
        guard !frozen, !saving, draft?.canSave == true, let admin else { return false }
        failure = nil
        do {
            try await adopt(admin.gatewayConfiguration())
            return draft?.canSave == true
        } catch {
            failure = error
            return false
        }
    }

    func save(_ admin: AdminClient?) async {
        guard !frozen, !saving, let draft, draft.canSave, let admin else { return }
        saving = true
        failure = nil
        problems = [:]
        savedCount = nil
        defer { saving = false }
        do {
            // A change made elsewhere since the review is shown before anything is written.
            let current = try await admin.gatewayConfiguration()
            if current.version != draft.version {
                adopt(current)
                changedElsewhere = true
                return
            }
            let count = draft.changes.count
            let next = try await admin.patchConfiguration(draft.patch)
            self.draft?.discard()
            changedElsewhere = false
            savedCount = count
            // An answer without the configuration is read again rather than guessed.
            try await adopt(next.config == nil ? admin.gatewayConfiguration() : next)
        } catch {
            problems = ConfigDraft.problems(error)
            failure = error
        }
    }

    func discard() {
        draft?.discard()
        problems = [:]
        failure = nil
        changedElsewhere = false
        generation += 1
    }

    /// Why the gateway refused what is set at `path`, or something inside it.
    func problem(at path: ConfigDraft.Path) -> String? {
        problems.first { $0.key.starts(with: path) && !path.isEmpty }?.value
    }

    private func adopt(_ configuration: GatewayConfiguration) {
        if var draft, draft.dirty {
            if draft.version != configuration.version { changedElsewhere = true }
            draft.rebase(on: configuration)
            self.draft = draft
        } else {
            draft = ConfigDraft(configuration)
            generation += 1
        }
    }
}
