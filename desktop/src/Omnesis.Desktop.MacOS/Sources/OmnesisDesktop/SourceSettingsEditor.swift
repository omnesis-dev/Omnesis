// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation
import Omnesis

/// The settings of one source, its own and the ones Omnesis manages for it, such as "Sync every" and the
/// age limit, read from and saved to the gateway's settings view (`/admin/sources/:id/settings`).
///
/// The gateway offers only the settings that act on the source, and describes an offline collector's
/// source from that collector's last report, so this editor shows exactly the fields it is given. The
/// rules — groups, drafts, the checks before a save, the requests a save sends and how their answers
/// read — are the shared `SourceSettingsEditing` ones the iPhone app uses. The fields its setup asked for
/// stay with `DesktopSourceSettingsFlow`, which edits them on the computer that collects the source.
@MainActor @Observable
final class DesktopSourceSettingsEditor {
    enum Banner: Equatable {
        /// A finished save, with a neutral notice when a resync asked for did not start now.
        case info(String, notice: String?)
        case error(String)
    }

    /// The fields the page edits beside this editor, which leaves them out.
    var askedElsewhere: Set<String> = []
    /// The gateway's whole settings view.
    private(set) var settings: SourceSettings?
    /// The gateway predates the settings view, so there is nothing to show.
    private(set) var unsupported = false
    private(set) var loadError: String?
    private(set) var drafts: SettingDrafts = [:]
    var showAdvanced = false
    private(set) var saving = false
    private(set) var banner: Banner?
    /// The gateway's reasons for refusing values, by scope then setting name.
    private(set) var refused: [SettingScope: [String: String]] = [:]
    /// Whether the source can be read again; one whose data is only pushed is not offered Save and resync.
    var canResync: Bool

    @ObservationIgnored private let read: () async throws -> SourceSettings
    @ObservationIgnored private let patch: (SourceSettingsChange) async throws -> SourceSettingsChangeResult

    /// The device this Mac collects as.
    let localDeviceId: String?

    init(
        canResync: Bool,
        localDeviceId: String? = nil,
        read: @escaping () async throws -> SourceSettings,
        patch: @escaping (SourceSettingsChange) async throws -> SourceSettingsChangeResult
    ) {
        self.canResync = canResync
        self.localDeviceId = localDeviceId
        self.read = read
        self.patch = patch
    }

    convenience init(source: DesktopSource, api: DesktopAPI) {
        let admin = api.admin, id = source.id
        self.init(
            canResync: Self.canResync(source),
            localDeviceId: api.connection.collectorDeviceId,
            read: { try await admin.sourceSettings(sourceId: id) },
            patch: { try await admin.changeSourceSettings(sourceId: id, change: $0) }
        )
    }

    /// Whether Save and resync can be offered: a source whose listing offers no resync at all cannot be
    /// read again. A gateway that predates resync modes leaves it offered.
    static func canResync(_ source: DesktopSource) -> Bool {
        source.resyncModes?.isEmpty != true
    }

    /// The section's hint. A source is offered only the Omnesis settings that act on it, so not every source has each one.
    static let sectionHint = "Settings Omnesis manages for this source. A value set here applies to this source only."
    static let memberHint = "Each computer that collects this source keeps its own."
    static let legacyNote =
        "The computer that collects it runs an older Omnesis, so only some settings show. Update it to see them all."
    static let undescribedNote =
        "No computer has described this source yet. Its settings can be changed once one that collects it connects."
    static let offlineNote =
        "The computer that collects this source is offline. These settings are shown as it last described them, and can be changed now."

    /// The view without what the page edits elsewhere.
    var view: SourceSettings? {
        settings.map { settings in
            SourceSettings(
                sourceId: settings.sourceId,
                type: settings.type,
                accountId: settings.accountId,
                revision: settings.revision,
                providerSettings: settings.providerSettings,
                fields: settings.fields.filter { !askedElsewhere.contains($0.name) },
                shared: settings.shared,
                members: settings.members
            )
        }
    }

    /// The groups shown and how many advanced settings they leave out. An unsaved advanced edit keeps them in view.
    var grouped: (groups: [SettingGroup], hidden: Int) {
        guard let view else { return ([], 0) }
        let advanced = showAdvanced || SourceSettingsEditing.advancedDrafted(drafts, settings: view)
        return SourceSettingsEditing.groups(view, showAdvanced: advanced)
    }

    func title(of group: SettingGroup) -> String {
        if let id = group.scope.deviceId {
            return id == localDeviceId ? "On this Mac" : group.title
        }
        guard group.fields.first?.owner == "source" else { return group.title }
        return askedElsewhere.isEmpty ? "What to collect" : "More settings"
    }

    func hint(for group: SettingGroup) -> String? {
        if group.scope.deviceId != nil { return (settings?.members.count ?? 0) > 1 ? Self.memberHint : nil }
        return group.fields.first?.owner == "omnesis" ? Self.sectionHint : nil
    }

    /// The note above the settings: an older collector describes only some, none has ever been described, or
    /// they are as an offline collector last described them.
    var note: String? {
        guard let view else { return nil }
        if view.providerSettings == "legacy" { return Self.legacyNote }
        guard view.providerSettings == "unavailable" else { return nil }
        return view.fields.contains { $0.readOnly == "unavailable" } ? Self.undescribedNote : Self.offlineNote
    }

    var hasDrafts: Bool {
        drafts.values.contains { !$0.isEmpty }
    }

    var changes: [ScopedSettingsChange] {
        view.map { SourceSettingsEditing.changes(drafts, settings: $0) } ?? []
    }

    /// The settings a draft changes that only reach items already collected through a resync.
    var resyncLabels: [String] {
        guard canResync, let view else { return [] }
        return SourceSettingsEditing.resyncLabels(drafts, settings: view)
    }

    /// What is wrong with each drafted value: the shared checks, else the gateway's reason from the last save.
    var problems: [SettingScope: [String: String]] {
        guard let view else { return refused }
        return refused.merging(SourceSettingsEditing.problems(drafts, settings: view)) { gateway, local in
            gateway.merging(local) { _, own in own }
        }
    }

    var canSave: Bool {
        !saving && !changes.isEmpty && (view.map { SourceSettingsEditing.problems(drafts, settings: $0).isEmpty } ?? false)
    }

    func load() async {
        do {
            settings = try await read()
            loadError = nil
            unsupported = false
        } catch let error as GatewayClient.Error where error == .notFound {
            unsupported = true
        } catch is CancellationError {
            return
        } catch {
            loadError = SourceSettingsEditing.message(for: error)
        }
    }

    /// A field that loses the focus writes the text it already holds once more. That is no edit, and leaves
    /// what the last save said in place.
    func edit(_ scope: SettingScope, _ name: String, _ draft: SettingDraft?) {
        guard drafts[scope]?[name] != draft else { return }
        banner = nil
        refused[scope]?[name] = nil
        var entries = drafts[scope] ?? [:]
        entries[name] = draft
        drafts[scope] = entries.isEmpty ? nil : entries
    }

    func discard() {
        drafts = [:]
        refused = [:]
        banner = nil
    }

    /// Saves the drafts, and with `resync` asks for the source to be read again. A resync the gateway
    /// refuses or defers is a notice beside the saved values, not a failed save. Returns whether anything
    /// was saved, so the page can read the source again.
    @discardableResult func save(resync: Bool) async -> Bool {
        guard canSave, let settings else { return false }
        saving = true
        banner = nil
        refused = [:]
        defer { saving = false }
        let report = await SourceSettingsEditing.save(changes, from: settings, resync: resync && canResync, patch: patch)
        for scope in report.savedScopes {
            drafts[scope] = nil
        }
        self.settings = report.settings
        switch report.outcome {
        case .saved(let message, let notice):
            banner = .info(message, notice: notice)
        case .changedElsewhere:
            await load()
            banner = .error(SourceSettingsCopy.changedElsewhere)
        case .invalid(let scope, let problems):
            refused = [scope: problems]
        case .failed(let message):
            banner = .error(message)
        }
        return !report.savedScopes.isEmpty
    }
}
