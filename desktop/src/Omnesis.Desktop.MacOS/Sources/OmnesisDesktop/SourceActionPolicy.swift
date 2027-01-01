// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Historical origins never confer membership or authority to collect again.
struct DesktopSourceActionPolicy {
    let source: DesktopSource
    let devices: [DesktopDevice]

    var members: [String] {
        let archived = Set((source.archivedDevices ?? []).map(\.deviceId))
        return Array(Set(source.members ?? (source.archived == true ? [] : [source.deviceId])))
            .filter { !archived.contains($0) }.sorted()
    }

    var historical: Bool {
        source.archived == true || (members.isEmpty && !(source.archivedDevices ?? []).isEmpty)
    }

    var eligibleMembers: [String] {
        guard !historical else { return [] }
        return members.filter { id in
            !(source.dormantHosts ?? []).contains(id) &&
                devices.contains { $0.id == id && $0.revokedAt == nil && $0.needsPairing != true }
        }
    }

    /// The devices that collect it and have to connect to the library again before they can go on.
    var disconnectedMembers: [String] {
        historical ? [] : members.filter { id in devices.contains { $0.id == id && $0.needsPairing == true } }
    }

    var canResume: Bool {
        !eligibleMembers.isEmpty
    }

    var canSync: Bool {
        source.enabled && canResume
    }

    /// A legacy report can omit its device only when the roster leaves no choice.
    func signInDevice(_ report: DesktopSourceHealth, reportCount: Int) -> String? {
        guard source.enabled, report.sourceId == source.id,
              let device = report.deviceId ?? (reportCount == 1 && members.count == 1 ? members.first : nil),
              canRepair(device) else { return nil }
        return device
    }

    func canRepair(_ id: String) -> Bool {
        eligibleMembers.contains(id)
    }

    /// Why nothing can be collected while none of its computers can go on.
    func noComputer(localId: String?) -> String {
        guard let id = disconnectedMembers.first ?? members.first else { return "Choose a computer to collect it before trying again." }
        let computer = DesktopSourceText.collectorInSentence(DesktopSourceText.computer(id, devices: devices, localId: localId))
        return "Reconnect \(computer) before collecting from this source."
    }

    /// Why the settings of one computer can't open.
    var settingsUnavailable: String {
        canResume
            ? "That computer no longer collects this source."
            : "No computer that collects it is connected. Its own settings can change once one connects."
    }
}

extension DesktopAPI {
    /// Fresh source and roster snapshots authorize only this exact repair target.
    func requireSourceRepair(_ sourceId: String, deviceId: String) async throws {
        let page = try await sourcePage()
        let roster = try await devices()
        guard let source = page.items.first(where: { $0.id == sourceId }),
              DesktopSourceActionPolicy(source: source, devices: roster).canRepair(deviceId) else {
            throw DesktopAPIError
                .message("This computer can no longer sign in for this source. Open the source to see which computer collects it.")
        }
        try Task.checkCancellation()
    }
}

extension DesktopAPIContext {
    func mutateSourceCollection(_ sourceId: String, sync: Bool, enabled: Bool = false, repairDeviceId: String? = nil) async throws {
        let page = try await perform { try await $0.sourcePage() }
        let roster = try await perform { try await $0.devices() }
        guard let source = page.items.first(where: { $0.id == sourceId }) else {
            throw DesktopAPIError.message("This source changed in the meantime. Try again.")
        }
        let policy = DesktopSourceActionPolicy(source: source, devices: roster)
        if let repairDeviceId, !policy.canRepair(repairDeviceId) {
            throw DesktopAPIError.message("This computer no longer collects this source.")
        }
        guard sync ? policy.canSync : (!enabled || policy.canResume) else {
            throw DesktopAPIError.message(policy.noComputer(localId: api.connection.collectorDeviceId))
        }
        try check()
        if sync { try await mutate("POST", "admin/sources/\(pathPart(sourceId))/sync") }
        else { try await mutate("PATCH", "admin/sources/\(pathPart(sourceId))", body: ["enabled": enabled]) }
    }
}
