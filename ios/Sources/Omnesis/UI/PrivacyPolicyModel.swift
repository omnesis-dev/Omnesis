// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation

/// One policy open on screen: its current text, the owner's unsaved draft over it, and its versions.
///
/// Every write that changes the text names the revision on screen. When the gateway answers that the
/// policy changed in between, the newer text is loaded, the draft stays, and saving again means
/// reviewing the draft against that newer text.
@MainActor
@Observable
final class PrivacyPolicyModel {
    struct Notice: Equatable {
        let text: String
        let failed: Bool
    }

    enum SaveOutcome { case saved, conflict, failed }

    private(set) var familyId: String
    private(set) var name: String?
    private(set) var document: PrivacyPolicyDocument?
    private(set) var loading = true
    private(set) var loadError: Error?
    private(set) var draft: PrivacyPolicyDraft?
    private(set) var busy = false
    var notice: Notice?

    /// What the catalogue and the access overview say about this policy, while they could be read.
    private(set) var summary: PrivacyPolicyFamilySummary?
    private(set) var overview: AccessOverview?
    private(set) var loadingAccess = false

    private(set) var versions: [PrivacyPolicyVersion]?
    private(set) var olderVersionsBefore: Int?
    private(set) var loadingVersions = false
    private(set) var versionsError: Error?

    private let drafts: PrivacyPolicyDraftStore
    private var gateway: URL?
    private var generation = 0
    private var versionsGeneration = 0

    init(familyId: String, name: String?, drafts: PrivacyPolicyDraftStore = .shared) {
        self.familyId = familyId
        self.name = name
        self.drafts = drafts
    }

    // MARK: - Reading

    /// A `quiet` read that fails says nothing: the policy on screen was read a moment ago.
    func load(_ client: PrivacyClient?, quiet: Bool = false) async {
        if quiet, busy { return }
        generation += 1
        let current = generation
        guard let client else {
            loading = false
            if !quiet { loadError = URLError(.cannotConnectToHost) }
            return
        }
        gateway = client.baseURL
        loading = true
        defer { if current == generation { loading = false } }
        do {
            let fresh = try await client.getPolicyFamily(id: familyId)
            guard current == generation else { return }
            install(fresh)
            if draft == nil { draft = drafts[client.baseURL, familyId] }
            dropSettledDraft()
            loadError = nil
        } catch {
            if current == generation, !quiet { loadError = privacyRefreshFailure(previous: loadError, caught: error) }
        }
    }

    /// Reads who the policy governs and whether it can be deleted.
    func loadAccess(_ client: PrivacyClient?, access: AccessClient?) async {
        loadingAccess = true
        defer { loadingAccess = false }
        async let families = client?.listPolicyFamilies()
        async let fresh = access?.overview()
        summary = await (try? families)?.first { $0.id == familyId }
        overview = try? await fresh
    }

    // MARK: - The draft

    /// The text the editor shows.
    var editedText: String {
        draft?.text ?? document?.policy ?? ""
    }

    var isDirty: Bool {
        draft != nil
    }

    /// Whether the policy changed after the draft was started.
    var draftIsStale: Bool {
        guard let draft, let document else { return false }
        return draft.baseRevision != document.revision
    }

    var canSave: Bool {
        guard let draft, document != nil, !busy else { return false }
        return PrivacyPolicyLimits.acceptsText(draft.text)
    }

    func edit(_ text: String) {
        guard let document else { return }
        let next = PrivacyPolicyDraft(text: text, baseRevision: draft?.baseRevision ?? document.revision)
        setDraft(text.isIdentical(to: document.policy) ? nil : next)
    }

    func discardDraft() {
        setDraft(nil)
    }

    // MARK: - Writing

    func save(_ client: PrivacyClient?) async -> SaveOutcome {
        guard canSave, let client, let draft, let document else { return .failed }
        let outcome = await write(client) {
            try await client.savePolicyFamily(id: self.familyId, policy: draft.text, expectedRevision: document.revision)
        }
        // The newer text already says what the draft says: an earlier save landed and its answer was lost.
        if outcome == .conflict, !isDirty {
            notice = Notice(text: String(localized: "Privacy policy saved."), failed: false)
            return .saved
        }
        return outcome
    }

    func restore(_ version: Int, client: PrivacyClient?) async -> SaveOutcome {
        guard let client, let document, !busy else { return .failed }
        let outcome = await write(client) {
            try await client.restorePolicyVersion(id: self.familyId, version: version, expectedRevision: document.revision)
        }
        if outcome == .conflict {
            notice = Notice(
                text: String(localized: "The policy changed before it could be restored. Review it and try again."),
                failed: true
            )
        }
        if outcome == .saved {
            notice = Notice(text: String(localized: "Version \(version) restored as a new version."), failed: false)
        }
        return outcome
    }

    func rename(_ newName: String, client: PrivacyClient?) async {
        let trimmed = newName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let client, !busy, PrivacyPolicyLimits.acceptsName(trimmed), trimmed != name else { return }
        await attempt {
            let renamed = try await client.renamePolicyFamily(id: self.familyId, name: trimmed)
            self.name = renamed.familyName ?? trimmed
        }
    }

    /// Copies the policy as it is saved, and returns the copy.
    func duplicate(named newName: String, client: PrivacyClient?) async -> PrivacyPolicyDocument? {
        let trimmed = newName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let client, !busy, PrivacyPolicyLimits.acceptsName(trimmed) else { return nil }
        var copy: PrivacyPolicyDocument?
        await attempt { copy = try await client.duplicatePolicyFamily(id: self.familyId, name: trimmed) }
        return copy
    }

    /// Whether the policy is gone from the library.
    func delete(_ client: PrivacyClient?) async -> Bool {
        guard let client, !busy else { return false }
        var gone = false
        await attempt {
            do {
                try await client.deletePolicyFamily(id: self.familyId)
            } catch GatewayClient.Error.notFound {
                // Someone else deleted it first: the owner has what they asked for.
            }
            self.setDraft(nil)
            gone = true
        }
        return gone
    }

    // MARK: - Versions

    func loadVersions(_ client: PrivacyClient?, older: Bool = false) async {
        if older, olderVersionsBefore == nil || loadingVersions { return }
        guard let client else {
            versionsError = URLError(.cannotConnectToHost)
            return
        }
        versionsGeneration += 1
        let current = versionsGeneration
        loadingVersions = true
        defer { if current == versionsGeneration { loadingVersions = false } }
        do {
            let page = try await client.policyHistory(id: familyId, beforeVersion: older ? olderVersionsBefore : nil)
            guard current == versionsGeneration else { return }
            versions = older ? (versions ?? []) + page.versions : page.versions
            olderVersionsBefore = page.nextBeforeVersion
            versionsError = nil
        } catch {
            if current == versionsGeneration { versionsError = privacyRefreshFailure(previous: versionsError, caught: error) }
        }
    }

    // MARK: - Private

    private func write(_ client: PrivacyClient, _ request: () async throws -> PrivacyPolicyDocument) async -> SaveOutcome {
        busy = true
        notice = nil
        defer { busy = false }
        // A read already on its way must not put the older text back over what this writes.
        generation += 1
        loading = false
        do {
            try await install(request())
            setDraft(nil)
            versions = nil
            notice = Notice(text: String(localized: "Privacy policy saved."), failed: false)
            return .saved
        } catch where isPrivacyPolicyConflict(error) {
            return await reload(after: client)
        } catch {
            notice = Notice(text: privacyPolicyFailureMessage(error), failed: true)
            return .failed
        }
    }

    /// Loads the version that got there first, keeping the draft unless it says the same thing.
    private func reload(after client: PrivacyClient) async -> SaveOutcome {
        guard let latest = try? await client.getPolicyFamily(id: familyId) else {
            notice = Notice(
                text: String(localized: "The policy changed elsewhere. Your draft is still here; refresh before saving it."),
                failed: true
            )
            return .failed
        }
        install(latest)
        versions = nil
        dropSettledDraft()
        return .conflict
    }

    private func attempt(_ work: () async throws -> Void) async {
        busy = true
        notice = nil
        defer { busy = false }
        do {
            try await work()
        } catch {
            notice = Notice(text: privacyPolicyFailureMessage(error), failed: true)
        }
    }

    private func install(_ fresh: PrivacyPolicyDocument) {
        document = fresh
        if let familyName = fresh.familyName { name = familyName }
    }

    private func dropSettledDraft() {
        if let document, draft?.text.isIdentical(to: document.policy) == true { setDraft(nil) }
    }

    private func setDraft(_ next: PrivacyPolicyDraft?) {
        draft = next
        if let gateway { drafts[gateway, familyId] = next }
    }

    #if DEBUG
    /// A policy already on screen, for previews.
    static func preview(
        name: String? = "Work safe",
        document: PrivacyPolicyDocument?,
        draft: PrivacyPolicyDraft? = nil,
        overview: AccessOverview? = nil,
        versions: [PrivacyPolicyVersion]? = nil,
        olderVersionsBefore: Int? = nil,
        loadError: Error? = nil,
        notice: Notice? = nil
    )
        -> PrivacyPolicyModel {
        let model = PrivacyPolicyModel(familyId: "policy-work-safe", name: name, drafts: PrivacyPolicyDraftStore())
        model.document = document
        model.draft = draft
        model.overview = overview
        model.versions = versions
        model.olderVersionsBefore = olderVersionsBefore
        model.loadError = loadError
        model.loading = document == nil && loadError == nil
        model.notice = notice
        return model
    }
    #endif
}
