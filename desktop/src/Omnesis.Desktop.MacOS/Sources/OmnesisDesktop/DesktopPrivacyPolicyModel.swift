// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation

/// A message about the last thing done to the open policy.
struct DesktopPolicyNotice: Equatable {
    enum Kind: Equatable { case success, warning, failure }
    let kind: Kind
    let message: String
}

/// Unsaved policy edits, kept while the app runs so leaving a policy and coming back does not lose
/// them, the way the web portal keeps a draft for the browser tab.
@MainActor
enum DesktopPolicyDrafts {
    private static var saved: [String: DesktopPolicyDraft] = [:]

    static func draft(for familyId: String) -> DesktopPolicyDraft? { saved[familyId] }
    static func keep(_ draft: DesktopPolicyDraft?, for familyId: String) { saved[familyId] = draft }
}

/// One privacy policy open for reading and editing: its text and the draft being written, its
/// version history, and which access reviews under it.
@MainActor @Observable
final class DesktopPrivacyPolicyModel {
    private(set) var familyId: String
    private(set) var name: String
    private(set) var document: DesktopPolicyDocument?
    private(set) var draft = ""
    var notice: DesktopPolicyNotice?
    private(set) var failure: String?
    private(set) var family: DesktopPolicyFamily?
    private(set) var access: DesktopPolicyAccess?
    private(set) var accessFailed = false
    private(set) var versions: [DesktopPolicyVersion] = []
    private(set) var historyNext: Int?
    private(set) var historyFailure: String?
    private(set) var loaded = false

    init(familyId: String, name: String, document: DesktopPolicyDocument? = nil, family: DesktopPolicyFamily? = nil,
         access: DesktopPolicyAccess? = nil, versions: [DesktopPolicyVersion] = [], historyNext: Int? = nil) {
        self.familyId = familyId
        self.name = name
        self.document = document
        self.family = family
        self.access = access
        self.versions = versions
        self.historyNext = historyNext
        if let document {
            draft = document.policy
            loaded = true
        }
    }

    /// Compared byte for byte: `==` takes two spellings of an accented letter for the same text.
    var dirty: Bool { document.map { !draft.utf8.elementsEqual($0.policy.utf8) } ?? false }
    var canSave: Bool { dirty && DesktopPolicyLimits.validText(draft) }
    var currentVersion: Int? { document?.version ?? family?.currentVersion }
    var isDefault: Bool { access?.defaultPolicyFamilyId == familyId }

    /// Why the draft can't be saved as it stands, when it can't.
    var draftProblem: String? {
        guard dirty else { return nil }
        if draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return "A policy can’t be empty." }
        if draft.count > DesktopPolicyLimits.maxPolicyCharacters {
            return "A policy can be at most \(DesktopPolicyLimits.maxPolicyCharacters.formatted()) characters."
        }
        return nil
    }

    func affected(now: Date = Date()) -> DesktopPolicyAccess.Affected? {
        access?.affected(by: familyId, now: Int64(now.timeIntervalSince1970 * 1000))
    }

    /// Why this policy can't be deleted, or nil when it can.
    func deletionBlocked(now: Date = Date()) -> String? {
        guard let access, let family else { return "Omnesis couldn’t confirm that nothing uses this policy." }
        return access.deletionBlocked(family, now: Int64(now.timeIntervalSince1970 * 1000))
    }

    func edit(_ text: String) {
        draft = text
        if notice?.kind == .success { notice = nil }
        guard let document else { return }
        DesktopPolicyDrafts.keep(dirty ? DesktopPolicyDraft(text: text, baseRevision: document.revision) : nil, for: familyId)
    }

    func discard() {
        guard let document else { return }
        draft = document.policy
        notice = nil
        DesktopPolicyDrafts.keep(nil, for: familyId)
    }

    // MARK: Reading

    /// Reads whatever the page does not have yet: everything, or, for a policy opened with its
    /// text already in hand, its history and who uses it.
    func loadIfNeeded(context: DesktopAPIContext) async {
        if document == nil {
            await load(context: context)
        } else if access == nil, !accessFailed {
            await reloadHistory(context: context)
            await reloadUsage(context: context)
        }
    }

    func load(context: DesktopAPIContext) async {
        if failure != nil {
            failure = nil
            loaded = false
        }
        let client = DesktopPolicyClient(context: context)
        do {
            let current = try await client.document(familyId)
            document = current
            if let named = current.familyName, !named.isEmpty { name = named }
            let restored = DesktopPolicyDraft.restore(DesktopPolicyDrafts.draft(for: familyId), current: current)
            draft = restored.text
            if restored.stale {
                notice = DesktopPolicyNotice(kind: .warning, message: "Your unsaved draft was written against an older version. "
                    + "Review every change against the latest before saving, or discard it.")
            }
            failure = nil
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { return }
            failure = DesktopPolicyFailure.message(error, fallback: "This policy could not be opened.")
        }
        loaded = true
        guard failure == nil else { return }
        await reloadHistory(context: context)
        await reloadUsage(context: context)
    }

    /// Follows a policy that changed elsewhere while it is open. A draft is kept, to be compared with the text there is now.
    func refresh(context: DesktopAPIContext) async {
        guard let shown = document,
              let latest = try? await DesktopPolicyClient(context: context).document(familyId),
              context.isCurrent, document?.revision == shown.revision, latest.revision != shown.revision else { return }
        let kept = dirty && !draft.utf8.elementsEqual(latest.policy.utf8) ? draft : nil
        document = latest
        draft = kept ?? latest.policy
        DesktopPolicyDrafts.keep(kept.map { DesktopPolicyDraft(text: $0, baseRevision: latest.revision) }, for: familyId)
        if kept != nil {
            notice = DesktopPolicyNotice(kind: .warning, message: "The policy changed elsewhere since you began. Your changes are kept. "
                + "Compare them with the latest version before you save.")
        }
        await reloadHistory(context: context)
        await reloadUsage(context: context)
    }

    /// The catalogue entry and the access overview, read again; the review before saving reads them
    /// fresh so it names who the change reaches now.
    func reloadUsage(context: DesktopAPIContext) async {
        let client = DesktopPolicyClient(context: context)
        do {
            async let catalogue = client.families()
            async let overview = client.access()
            let (families, read) = try await (catalogue, overview)
            family = families.first { $0.id == familyId }
            access = read
            accessFailed = false
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { return }
            accessFailed = true
        }
    }

    func reloadHistory(context: DesktopAPIContext) async {
        do {
            let page = try await DesktopPolicyClient(context: context).history(familyId)
            versions = page.versions
            historyNext = page.nextBefore
            historyFailure = nil
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { return }
            historyFailure = DesktopPlainFailure.message(error, fallback: "The version history could not be read.")
        }
    }

    func loadOlderVersions(context: DesktopAPIContext) async throws {
        guard let before = historyNext else { return }
        do {
            let page = try await DesktopPolicyClient(context: context).history(familyId, before: before)
            let known = Set(versions.map(\.number))
            versions += page.versions.filter { !known.contains($0.number) }
            historyNext = page.nextBefore
        } catch {
            throw DesktopPolicyFailure.plain(error, fallback: "Older versions could not be read.")
        }
    }

    // MARK: Changing

    /// Saves the draft as the next version. When the policy changed elsewhere first, the latest
    /// version is loaded beside the draft, which is kept, and the error asks for another review.
    func save(context: DesktopAPIContext) async throws {
        guard let document, canSave, let base = document.version else { return }
        let client = DesktopPolicyClient(context: context)
        do {
            let next = try await client.save(familyId, text: draft, beforeVersion: base)
            await adopt(next, message: "Privacy policy saved.", context: context)
        } catch let error where DesktopPolicyFailure.isConflict(error) {
            let message = await catchUp(context: context, keepingDraft: true)
            throw DesktopAPIError.message(message)
        } catch {
            throw DesktopPolicyFailure.plain(error, fallback: "This policy could not be saved.")
        }
    }

    /// Copies `version` back as a new current version; newer history stays.
    func restore(_ version: DesktopPolicyVersion, context: DesktopAPIContext) async throws {
        guard let document else { return }
        do {
            let next = try await DesktopPolicyClient(context: context)
                .restore(familyId, version: version.number, expectedRevision: document.revision)
            await adopt(next, message: "Version \(version.number) restored as a new version.", context: context)
        } catch let error where DesktopPolicyFailure.isConflict(error) {
            _ = await catchUp(context: context, keepingDraft: dirty)
            throw DesktopAPIError.message("The policy changed before it could be restored. Look at the latest version and try again.")
        } catch {
            throw DesktopPolicyFailure.plain(error, fallback: "This version could not be restored.")
        }
    }

    func rename(to raw: String, context: DesktopAPIContext) async throws {
        guard let newName = DesktopPolicyLimits.validName(raw) else { return }
        do { try await DesktopPolicyClient(context: context).rename(familyId, to: newName) }
        catch { throw DesktopPolicyFailure.plain(error, fallback: "This policy could not be renamed.") }
        name = newName
        await reloadUsage(context: context)
    }

    /// Makes a copy of the current version under `raw` and opens the copy in place of this policy.
    func copy(as raw: String, context: DesktopAPIContext) async throws {
        guard let copyName = DesktopPolicyLimits.validName(raw) else { return }
        let created: DesktopPolicyDocument
        do { created = try await DesktopPolicyClient(context: context).fork(familyId, name: copyName) }
        catch { throw DesktopPolicyFailure.plain(error, fallback: "This policy could not be copied.") }
        guard let id = created.familyId else {
            throw DesktopAPIError.message("The copy was made but could not be opened. Find it in Privacy policies.")
        }
        open(id, name: created.familyName ?? copyName, document: created)
        notice = DesktopPolicyNotice(kind: .success, message: "This is your copy. Nothing uses it until you choose it for an assistant.")
        await reloadHistory(context: context)
        await reloadUsage(context: context)
    }

    func delete(context: DesktopAPIContext) async throws {
        do { try await DesktopPolicyClient(context: context).delete(familyId) }
        catch { throw DesktopPolicyFailure.plain(error, fallback: "This policy could not be deleted.") }
        DesktopPolicyDrafts.keep(nil, for: familyId)
    }

    private func open(_ id: String, name: String, document: DesktopPolicyDocument) {
        familyId = id
        self.name = name
        self.document = document
        draft = document.policy
        family = nil
        versions = []
        historyNext = nil
        historyFailure = nil
    }

    private func adopt(_ next: DesktopPolicyDocument, message: String, context: DesktopAPIContext) async {
        document = next
        draft = next.policy
        DesktopPolicyDrafts.keep(nil, for: familyId)
        notice = DesktopPolicyNotice(kind: .success, message: message)
        await reloadHistory(context: context)
        await reloadUsage(context: context)
    }

    /// Loads the policy as it now stands after a write was refused because it had moved, and says so.
    private func catchUp(context: DesktopAPIContext, keepingDraft: Bool) async -> String {
        let kept = draft
        do {
            let latest = try await DesktopPolicyClient(context: context).document(familyId)
            document = latest
            draft = keepingDraft ? kept : latest.policy
            if keepingDraft { DesktopPolicyDrafts.keep(DesktopPolicyDraft(text: kept, baseRevision: latest.revision), for: familyId) }
            await reloadHistory(context: context)
            let message = "The policy changed elsewhere. The latest version is loaded and your draft is still here; review the changes and save again."
            notice = DesktopPolicyNotice(kind: .warning, message: message)
            return message
        } catch {
            let message = "The policy changed elsewhere. Your draft is still here; open the policy again before saving it."
            notice = DesktopPolicyNotice(kind: .warning, message: message)
            return message
        }
    }
}
