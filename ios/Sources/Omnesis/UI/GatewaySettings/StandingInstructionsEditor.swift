// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation

/// The standing instructions being written, kept while the app runs so that leaving the screen,
/// or losing a save to a change made elsewhere, never loses the text.
@MainActor
@Observable
final class StandingInstructionsEditor {
    private(set) var latest: StandingInstructions?
    var text = ""
    private(set) var loadError: Error?
    private(set) var failure: Error?
    private(set) var working = false
    /// The file changed elsewhere since this edit began; the next save replaces that version.
    private(set) var conflicted = false
    private(set) var saved = false
    /// No file yet: the editor opens once the owner chooses to write one.
    private(set) var writing = false
    private var original = ""
    let frozen: Bool

    /// The first lines of a new file.
    static let template = """
    # OMNESIS.md

    Standing instructions for my Omnesis agent.

    ## About me


    ## How I want answers


    ## Conventions

    """

    private static var kept: (gateway: String, editor: StandingInstructionsEditor)?

    /// The editor for the gateway this phone is paired with. Pairing with another starts afresh.
    static func shared(gateway: String) -> StandingInstructionsEditor {
        if let kept, kept.gateway == gateway { return kept.editor }
        let editor = StandingInstructionsEditor()
        kept = (gateway, editor)
        return editor
    }

    init(latest: StandingInstructions? = nil, draft: String? = nil, conflicted: Bool = false, frozen: Bool = false) {
        self.frozen = frozen
        self.conflicted = conflicted
        if let latest { adopt(latest) }
        if let draft {
            text = draft
            writing = true
        }
    }

    var dirty: Bool {
        text != original
    }

    /// A file whose content is not served can only be deleted.
    var editable: Bool {
        guard let latest else { return false }
        return latest.problem == nil && (latest.exists || writing)
    }

    var bytes: Int {
        text.utf8.count
    }

    var overLimit: Bool {
        latest?.maxBytes.map { bytes > $0 } ?? false
    }

    var canSave: Bool {
        editable && dirty && !working && !overLimit
    }

    func beginWriting() {
        writing = true
        text = Self.template
    }

    func discard() {
        text = original
        conflicted = false
        failure = nil
        if latest?.exists != true { writing = false }
    }

    /// Reads the file. A draft stays as it is, and is saved over the version it started from.
    func load(_ admin: AdminClient?) async {
        guard !frozen, !working, let admin else { return }
        do {
            let next = try await admin.standingInstructions()
            loadError = nil
            guard !working else { return }
            // A file that already says what the draft says is no conflict.
            if dirty, next.content != text {
                if next.updatedAt != latest?.updatedAt { conflicted = true }
                latest = next
            } else {
                adopt(next)
            }
        } catch {
            if !Task.isCancelled { loadError = error }
        }
    }

    func save(_ admin: AdminClient?) async {
        guard canSave, let admin else { return }
        let sent = text
        await change(admin) {
            let next = try await admin.saveStandingInstructions(sent, expectedUpdatedAt: self.latest?.updatedAt)
            // Words typed while the save was under way stay, and count as unsaved.
            let typed = self.text
            self.adopt(next)
            self.original = sent
            self.text = typed
            self.saved = true
        }
    }

    func delete(_ admin: AdminClient?) async {
        guard !working, let admin else { return }
        await change(admin) {
            try await self.adopt(admin.deleteStandingInstructions(expectedUpdatedAt: self.latest?.updatedAt))
            self.saved = false
        }
    }

    private func change(_ admin: AdminClient, _ action: () async throws -> Void) async {
        working = true
        failure = nil
        saved = false
        defer { working = false }
        do {
            try await action()
            conflicted = false
        } catch GatewayClient.Error.serverError(status: 409, _) {
            // Take the current version as the one the next save replaces, and say so. The draft stays.
            conflicted = true
            if let current = try? await admin.standingInstructions() {
                let kept = text
                adopt(current)
                text = kept
                writing = true
            }
        } catch {
            failure = error
        }
    }

    private func adopt(_ next: StandingInstructions) {
        latest = next
        original = next.content ?? ""
        text = original
        writing = false
    }
}
