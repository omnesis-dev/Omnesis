// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation

struct DesktopSourceSettingsSnapshot: Decodable, Identifiable {
    let source: DesktopSource
    let revision: String?
    var id: String {
        source.id
    }

    func checkedRevision() throws -> String {
        guard let revision, revision.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              source.config != nil else {
            throw DesktopAPIError.message("Update Omnesis on the computer that keeps your library before editing these settings.")
        }
        return revision
    }
}

struct DesktopPendingSourceRemoval: Decodable, Identifiable {
    let id: String
    let type: String
    let accountId: String
    let state: String
}

extension DesktopAPI {
    struct SourcePage: Decodable {
        let items: [DesktopSource]
        let pendingRemovals: [DesktopPendingSourceRemoval]?
    }

    func sourcePage() async throws -> SourcePage {
        try await request("GET", "admin/sources")
    }

    func sourceSettings(_ id: String, member: String? = nil) async throws -> DesktopSourceSettingsSnapshot {
        let path = try "admin/sources/\(pathPart(id))" + (member.map { try "/members/\(pathPart($0))" } ?? "")
        return try await request("GET", path)
    }
}

@MainActor @Observable
final class DesktopSourceSettingsFlow {
    var isCurrentAPI: (() -> Bool)?
    /// The source type's description from the connected collectors; nil for a source none of them
    /// offers, such as one a phone pushes. Such a source has no collector settings to edit, but its
    /// state, collection and removal work the same.
    let descriptor: DesktopDescriptor?
    let sourceType: String
    let api: DesktopAPI
    private(set) var selectedDescriptor: DesktopDescriptor?
    private var descriptorDeviceId: String?
    private var descriptorReady = false
    let sourceId: String
    /// The Omnesis settings of the source, which the gateway's settings view carries.
    let omnesisSettings: DesktopSourceSettingsEditor
    var snapshot: DesktopSourceSettingsSnapshot?
    var memberSnapshot: DesktopSourceSettingsSnapshot?
    var memberIds: [String] = []
    var lifecycle: DesktopSource?
    var devices: [DesktopDevice] = []
    var policy: DesktopSourceActionPolicy? {
        lifecycle.map { DesktopSourceActionPolicy(source: $0, devices: devices) }
    }

    var canEditSelectedHost: Bool {
        descriptorReady && descriptorDeviceId == selectedDeviceId && policy?.canRepair(selectedDeviceId) == true
    }

    var canResume: Bool {
        policy?.canResume == true
    }

    var historical: Bool {
        policy?.historical == true
    }

    private var requiredDeviceId: String?
    /// The computer these settings were opened for has to connect to the library again before they open.
    private(set) var awaitsReconnection = false
    private(set) var selectedDeviceId: String
    var sharedValues: [String: String] = [:] {
        didSet { forgetProblems(oldValue, sharedValues) }
    }

    var localValues: [String: String] = [:] {
        didSet { forgetProblems(oldValue, localValues) }
    }

    /// What is wrong with the values that were not saved, by the name of the field, until they change.
    private(set) var fieldProblems: [String: String] = [:]
    var busy = false
    var error: String?
    var message: String?
    var removalRequested = false
    var removalComplete = false
    /// Why the removal's progress can't be shown right now, while Omnesis keeps checking.
    var removalStatus: String?
    /// The wait before the next removal read after that many failed in a row.
    @ObservationIgnored var pollBackoff: (Int) -> Duration = DesktopSourceText.backoff(after:)
    var disconnected = false
    private var generation = 0
    static let removalRetrying = "Omnesis can’t check on the removal right now. It keeps checking, and removal continues either way."
    static let fallback = "Omnesis couldn’t update this source. Check that the computer collecting it is on, then try again."

    init(source: DesktopSource, descriptor: DesktopDescriptor?, api: DesktopAPI, focusDeviceId: String? = nil) {
        sourceId = source.id
        sourceType = source.type
        self.descriptor = descriptor
        self.api = api
        requiredDeviceId = focusDeviceId
        omnesisSettings = DesktopSourceSettingsEditor(source: source, api: api)
        let members = Set(DesktopSourceActionPolicy(source: source, devices: []).members)
        selectedDeviceId = focusDeviceId ?? api.connection.collectorDeviceId.flatMap { members.contains($0) ? $0 : nil } ?? members.sorted()
            .first ?? ""
    }

    private func forgetProblems(_ old: [String: String], _ new: [String: String]) {
        guard !fieldProblems.isEmpty, old != new else { return }
        fieldProblems = fieldProblems.filter { old[$0.key] == new[$0.key] }
    }

    var memberParamNames: Set<String> {
        Set(selectedDescriptor?.memberScopedParamNames ?? [])
            .union((selectedDescriptor?.params ?? []).filter { $0.scope == "member" }.map(\.name))
    }

    var sharedParams: [DesktopDescriptor.Param] {
        (selectedDescriptor?.params ?? []).filter { !memberParamNames.contains($0.name) }
    }

    var localParams: [DesktopDescriptor.Param] {
        (selectedDescriptor?.params ?? []).filter { memberParamNames.contains($0.name) }
    }

    func load() async {
        guard !busy, !removalRequested else { return }
        busy = true
        descriptorReady = false
        error = nil
        let current = generation
        defer { if current == generation { busy = false } }
        do { try await refresh(current) }
        catch { if current == generation { self.error = DesktopSourceText.plain(error, fallback: Self.fallback) } }
    }

    /// Reads the source again after its Omnesis settings were saved, so the next save of its own
    /// settings names the current revision. Values typed into its own settings are kept.
    func reloadKeepingEdits() async {
        let shared = sharedValues, local = localValues
        await load()
        guard error == nil else { return }
        sharedValues.merge(shared.filter { sharedValues.keys.contains($0.key) }) { _, typed in typed }
        localValues.merge(local.filter { localValues.keys.contains($0.key) }) { _, typed in typed }
    }

    func selectDevice(_ id: String) async {
        guard !busy, memberIds.contains(id) else { return }
        requiredDeviceId = nil // Changing computers here is an explicit user choice.
        let previous = selectedDeviceId
        selectedDeviceId = id
        await load()
        if error != nil { selectedDeviceId = previous }
    }

    private func refresh(_ current: Int) async throws {
        let global = try await api.sourceSettings(sourceId)
        _ = try global.checkedRevision()
        try check(current)
        let page = try await api.sourcePage()
        try check(current)
        guard let row = page.items.first(where: { $0.id == sourceId }) else {
            throw DesktopAPIError.message("This source has been removed.")
        }
        let roster = try await api.devices()
        try check(current)
        let policy = DesktopSourceActionPolicy(source: row, devices: roster)
        let members = policy.members
        awaitsReconnection = requiredDeviceId.map(policy.disconnectedMembers.contains) ?? false
        if let requiredDeviceId, !policy.canRepair(requiredDeviceId) {
            throw DesktopAPIError
                .message(
                    "The computer selected for access recovery is no longer connected to this source. Review its device connection before changing folders. Your existing information is kept."
                )
        }
        let selected = selectedDeviceId
        // Publish lifecycle authority even when this member cannot supply editable metadata.
        // Draft values remain intact until the complete selected-member load succeeds.
        lifecycle = row
        omnesisSettings.canResync = DesktopSourceSettingsEditor.canResync(row)
        devices = roster
        memberIds = members
        // Collector settings come from the selected collector's own description of the source type; a
        // type no collector describes has none, and its state and lifecycle still load.
        // A companion app can have a catalog entry without running a collector. Asking a
        // browser or phone for a collector descriptor would turn a healthy source into an error.
        let collector = roster.contains { $0.id == selected && $0.collects }
        if !policy.canRepair(selected) || descriptor == nil || !collector {
            selectedDescriptor = nil
            omnesisSettings.askedElsewhere = []
            descriptorDeviceId = nil
            snapshot = global
            selectedDeviceId = selected
            descriptorReady = false
            memberSnapshot = nil
            return
        }
        var decodingFields = false
        do {
            let scoped = try await api.descriptor(id: sourceType, deviceId: selected)
            try check(current)
            let local = try await api.sourceSettings(sourceId, member: selected)
            _ = try local.checkedRevision()
            try check(current)
            guard global.source.id == sourceId, local.source.id == sourceId,
                  global.source.type == scoped.id, local.source.type == scoped.id,
                  global.source.accountId == local.source.accountId else {
                throw DesktopAPIError.message("This source moved to another computer or account. Open it again to edit its settings.")
            }
            try await api.requireSourceRepair(sourceId, deviceId: selected)
            try check(current)
            let names = Set(scoped.memberScopedParamNames ?? [])
                .union((scoped.params ?? []).filter { $0.scope == "member" }.map(\.name))
            decodingFields = true
            let shared = try parameterValues(global.source.config, fields: (scoped.params ?? []).filter { !names.contains($0.name) })
            let localValues = try parameterValues(local.source.config, fields: (scoped.params ?? []).filter { names.contains($0.name) })
            snapshot = global
            memberSnapshot = local
            selectedDescriptor = scoped
            omnesisSettings.askedElsewhere = Set((scoped.params ?? []).map(\.name))
            descriptorDeviceId = selected
            selectedDeviceId = selected
            sharedValues = shared
            self.localValues = localValues
            fieldProblems = [:]
            descriptorReady = true
        } catch {
            try check(current)
            descriptorReady = false
            // Lifecycle and removal remain available without substituting fleet metadata.
            if snapshot == nil, !decodingFields { snapshot = global }
            throw error
        }
    }

    private func parameterValues(_ config: [String: SourceJSONValue]?, fields: [DesktopDescriptor.Param]) throws -> [String: String] {
        let params = try parameters(config)
        var values: [String: String] = [:]
        for field in fields {
            guard values.updateValue(params[field.name]?.text ?? "", forKey: field.name) == nil else {
                throw DesktopAPIError.message("This source repeated a setting. Update Omnesis before editing it.")
            }
        }
        return values
    }

    private func parameters(_ config: [String: SourceJSONValue]?) throws -> [String: SourceJSONValue] {
        guard let config else { throw DesktopAPIError.message("This source’s settings aren’t available yet. Omnesis keeps trying.") }
        guard let value = config["params"] else { return [:] }
        guard let params = value.objectValue else { throw DesktopAPIError.message("These source settings need repair on their computer.") }
        return params
    }

    func saveShared() async {
        await save(local: false)
    }

    func saveLocal() async {
        await save(local: true)
    }

    private func save(local: Bool) async {
        guard !busy, canEditSelectedHost, let snapshot, let memberSnapshot else { return }
        busy = true
        error = nil
        message = nil
        let current = generation
        defer { if current == generation { busy = false } }
        do {
            let freshDescriptor = try await api.descriptor(id: sourceType, deviceId: selectedDeviceId)
            try check(current)
            guard freshDescriptor == selectedDescriptor else {
                throw DesktopAPIError.message("These settings changed on the computer while you were editing. Review them, then save again.")
            }
            try await api.requireSourceRepair(sourceId, deviceId: selectedDeviceId)
            try check(current)
            let fields = local ? localParams : sharedParams
            let values = local ? localValues : sharedValues
            // Nothing is saved until every value is right, so the form stays open for them.
            do {
                fieldProblems = try await problems(fields, values: values, current: current)
                guard fieldProblems.isEmpty else { return }
            } catch where current == generation {
                self.error = DesktopSourceText.plain(error, fallback: Self.fallback)
                return
            }
            try await checkIdentity(fields, values: values, member: memberSnapshot, current: current)
            try await api.requireSourceRepair(sourceId, deviceId: selectedDeviceId)
            try check(current)
            if local {
                var params = try parameters(memberSnapshot.source.config)
                    .filter { memberParamNames.contains($0.key) }.mapValues(\.jsonValue)
                for field in fields {
                    params[field.name] = values[field.name] ?? ""
                }
                try await api.mutate("PATCH", "admin/sources/\(pathPart(sourceId))/members/\(pathPart(selectedDeviceId))", body: [
                    "expectedRevision": memberSnapshot.checkedRevision(), "configOverride": ["params": params],
                ])
            } else {
                var config = (snapshot.source.config ?? [:]).mapValues(\.jsonValue)
                var params = try parameters(snapshot.source.config).mapValues(\.jsonValue)
                for field in fields {
                    params[field.name] = values[field.name] ?? ""
                }
                config["params"] = params
                try await api.mutate("PATCH", "admin/sources/\(pathPart(sourceId))", body: [
                    "expectedRevision": snapshot.checkedRevision(), "config": config,
                ])
            }
            try check(current)
            try await refresh(current)
            message = self.snapshot?.source.enabled == false ? "Settings saved. The source remains paused." : "Settings saved."
        } catch {
            if current == generation {
                self.error = DesktopSourceText.plain(error, fallback: Self.fallback)
                // A refusal or lost reply may follow a committed write. Reload
                // actual state without presenting stale settings as current.
                let sharedDraft = sharedValues, localDraft = localValues
                try? await refresh(current)
                if current == generation {
                    sharedValues = sharedDraft
                    localValues = localDraft
                    descriptorReady = false
                }
            }
        }
    }

    /// What the collecting computer does not accept, by the name of the field.
    private func problems(
        _ fields: [DesktopDescriptor.Param], values: [String: String], current: Int
    ) async throws
        -> [String: String] {
        guard let descriptor = selectedDescriptor, descriptorReady, descriptorDeviceId == selectedDeviceId else {
            throw DesktopAPIError.message("This computer’s settings for the source aren’t loaded yet. Omnesis keeps trying.")
        }
        guard fields.allSatisfy({ ["string", "path", "select", "secret"].contains($0.type) }) else {
            throw DesktopAPIError.message("Update Omnesis before editing this source's new setting type.")
        }
        return try await api.problems(in: values, for: fields, descriptorId: descriptor.id, deviceId: selectedDeviceId) {
            try check(current)
        }
    }

    /// The values must still mean the account this source already collects.
    private func checkIdentity(
        _ fields: [DesktopDescriptor.Param],
        values: [String: String],
        member: DesktopSourceSettingsSnapshot,
        current: Int
    ) async throws {
        guard let descriptor = selectedDescriptor, descriptor.hasResolveAccountId == true else { return }
        var params = try parameters(member.source.config).mapValues(\.text)
        for field in fields {
            params[field.name] = values[field.name] ?? ""
        }
        struct Resolved: Decodable { let accountId: String }
        let resolved: Resolved = try await api.request("POST", "admin/sources/resolve-account", body: [
            "descriptorId": descriptor.id, "deviceId": selectedDeviceId, "params": params,
        ])
        try check(current)
        guard resolved.accountId == member.source.accountId else {
            throw DesktopAPIError
                .message("Those settings identify a different account. Add it separately to keep this source's information intact.")
        }
    }

    func setEnabled(_ enabled: Bool) async {
        guard !busy, let snapshot, !enabled || canResume else { return }
        busy = true
        error = nil
        let current = generation
        defer { if current == generation { busy = false } }
        do {
            try check(current)
            if enabled {
                let page = try await api.sourcePage()
                let roster = try await api.devices()
                guard let row = page.items.first(where: { $0.id == sourceId }),
                      DesktopSourceActionPolicy(source: row, devices: roster).canResume else {
                    throw DesktopAPIError.message("Attach or repair a computer before resuming this source.")
                }
                try check(current)
            }
            try await api.mutate("PATCH", "admin/sources/\(pathPart(sourceId))", body: [
                "expectedRevision": snapshot.checkedRevision(), "enabled": enabled,
            ])
            try check(current)
            try await refresh(current)
            message = enabled ? "The source is enabled." : "The source is paused. Indexed information stays in your library."
        } catch { if current == generation { self.error = DesktopSourceText.plain(error, fallback: Self.fallback)
            try? await refresh(current)
        } }
    }

    func detachSelectedDevice() async {
        guard !busy, memberIds.count > 1 else { return }
        busy = true
        error = nil
        let current = generation
        defer { if current == generation { busy = false } }
        do {
            try check(current)
            try await api.mutate("DELETE", "admin/sources/\(pathPart(sourceId))/members/\(pathPart(selectedDeviceId))")
            try check(current)
            disconnected = true
            message = "This device is disconnected from the source."
            try await refresh(current)
        } catch { if current == generation { self.error = DesktopSourceText.plain(error, fallback: Self.fallback)
            try? await refresh(current)
        } }
    }

    func removeSource() async {
        guard !busy, !removalRequested, let snapshot else { return }
        busy = true
        error = nil
        let current = generation
        defer { if current == generation { busy = false } }
        do {
            try check(current)
            struct Removal: Decodable { let ok: Bool
                let state: String
            }
            let response: Removal = try await api.request(
                "DELETE",
                "admin/sources/\(pathPart(sourceId))",
                expectedRevision: snapshot.checkedRevision()
            )
            try check(current)
            guard response.ok,
                  response.state == "removing" else { throw DesktopAPIError.message("Omnesis couldn’t confirm the removal. Try again.") }
            removalRequested = true
            busy = false
            await observeRemoval()
        } catch {
            guard current == generation else { return }
            self.error = DesktopSourceText.plain(error, fallback: Self.fallback)
            // A lost acknowledgement must not invite a second destructive
            // request. Observe the gateway's durable removal state instead.
            if let page = try? await api.sourcePage(), current == generation,
               let pending = page.pendingRemovals,
               !page.items.contains(where: { $0.id == sourceId }) {
                removalRequested = true
                removalComplete = !pending.contains(where: { $0.id == sourceId })
                self.error = nil
                busy = false
                if !removalComplete { await observeRemoval() }
            }
        }
    }

    /// Follows the gateway's removal until it finishes. A read that fails for a passing reason is
    /// shown in `removalStatus` and repeated with a growing wait; only a gateway that can't report
    /// removals ends the watch.
    func observeRemoval() async {
        let current = generation
        error = nil
        removalStatus = nil
        var failures = 0
        do {
            while removalRequested, !removalComplete {
                do {
                    let page = try await api.sourcePage()
                    try check(current)
                    failures = 0
                    removalStatus = nil
                    guard let pending = page.pendingRemovals
                    else {
                        throw DesktopAPIError.message("Removal started. Its progress appears on the Sources page.")
                    }
                    if !pending.contains(where: { $0.id == sourceId }), !page.items.contains(where: { $0.id == sourceId }) {
                        removalComplete = true
                        return
                    }
                    try await Task.sleep(for: .seconds(1))
                } catch let error where DesktopSourceText.isTransient(error) {
                    try check(current)
                    failures += 1
                    _ = DesktopSourceText.plain(error, fallback: Self.fallback) // logs the cause
                    removalStatus = Self.removalRetrying
                    try await Task.sleep(for: pollBackoff(failures))
                }
            }
        } catch is CancellationError { return }
        catch { if current == generation { removalStatus = DesktopSourceText.plain(error, fallback: Self.fallback) } }
    }

    func cancelPresentation() {
        generation += 1
        descriptorReady = false
        busy = false
    }

    private func check(_ current: Int) throws {
        try Task.checkCancellation()
        if current != generation || isCurrentAPI?() == false { throw CancellationError() }
    }
}
