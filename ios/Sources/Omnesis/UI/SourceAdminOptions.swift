// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// What a source's screen offers about the devices that host it, and the words
// that say where a sync or a resync went. UIKit-free so the `swift test` lane
// covers it; the gateway decides what each source allows.

extension SerializedDescriptor {
    /// Whether paired browsers collect this type, set up through the browser
    /// extension.
    var collectedByBrowsers: Bool {
        setupGuide == "browser-extension"
    }
}

struct DeviceChoice: Identifiable, Equatable {
    let id: String
    let name: String
    /// Not connected right now; it takes a change once it is back.
    var offline = false
}

/// What a change does, in a sentence or two, and the rarer consequences behind it.
struct ConsequenceText: Equatable {
    let text: String
    var details: String?
}

/// A change to which devices host a source.
enum HostChange: String, Identifiable {
    case join, detach, move

    var id: String {
        rawValue
    }
}

/// What a source offers beyond pausing, resyncing and removing it.
struct SourceAdminOptions: Equatable {
    /// False when the source's data only arrives when another device sends it.
    var canSync = true
    var sharesHosts = false
    var members: [DeviceChoice] = []
    var join: [DeviceChoice] = []
    var move: [DeviceChoice] = []
    /// Whether a device that leaves takes the data it sent with it.
    var detachDeletes = false
    /// The modes a resync of one device offers; empty when only the whole
    /// source can be resynced.
    var memberModes: [SourceResyncMode] = []
    var historyImport: HistoryImportSpec?
    /// Paired browsers collect this source, under the gateway's page-capture
    /// policy.
    var capturesPages = false
    /// The changes to the source's devices it offers, in the order shown.
    var hostChanges: [HostChange] = []

    init(source: SourceRecord, descriptor: SerializedDescriptor?, devices: [DeviceRecord], thisDeviceId: String?) {
        let names = Dictionary(devices.map { ($0.id, $0.name) }, uniquingKeysWith: { first, _ in first })
        let offline = Set(devices.filter { $0.online == false }.map(\.id))
        func choice(_ id: String) -> DeviceChoice {
            DeviceChoice(id: id, name: deviceName(id, in: names), offline: offline.contains(id))
        }
        // A phone's own source is synced by this app, whatever sends it elsewhere.
        canSync = !source.pushBased || thisDeviceId.map(source.hosts) == true
        sharesHosts = source.sharesHosts
        members = source.hostDeviceIds.map(choice)
        join = source.devicesThatCanJoin(devices).map { choice($0.id) }
        move = source.devicesThatCanTakeOver(devices, descriptor: descriptor).map { choice($0.id) }
        detachDeletes = source.keepsPerDeviceData
        memberModes = source.memberResyncModes
        historyImport = source.archived ? nil : descriptor?.historyImport
        capturesPages = !source.archived && descriptor?.collectedByBrowsers == true
        // A source whose devices were all forgotten offers this only while
        // some device can take it.
        if sharesHosts, !source.archived || !join.isEmpty { hostChanges.append(.join) }
        if sharesHosts, !source.archived, members.count > 1 { hostChanges.append(.detach) }
        if !move.isEmpty { hostChanges.append(.move) }
    }

    func candidates(for change: HostChange) -> [DeviceChoice] {
        switch change {
        case .join: join
        case .detach: members
        case .move: move
        }
    }

    /// What adding, removing or changing to `device` does, once it is picked.
    func consequence(_ change: HostChange, device: DeviceChoice, sourceName: String) -> ConsequenceText {
        switch change {
        case .join:
            ConsequenceText(text: members.count > 1
                ? SourceAdminCopy.joinBodyMany(name: device.name, source: sourceName)
                : SourceAdminCopy.joinBodyOne(name: device.name, source: sourceName))
        case .detach:
            ConsequenceText(
                text: detachDeletes
                    ? SourceAdminCopy.detachPartitioned(device: device.name, source: sourceName)
                    : SourceAdminCopy.detachShared(device: device.name, source: sourceName),
                details: detachDeletes
                    ? SourceAdminCopy.detachDetails
                    : "\(SourceAdminCopy.detachSharedDetails) \(SourceAdminCopy.detachDetails)"
            )
        case .move:
            ConsequenceText(text: SourceAdminCopy.moveBody(
                toName: device.name, source: sourceName, fromName: members.first?.name ?? SourceAdminCopy.theDevice
            ))
        }
    }
}

/// A device's name, or a shortened id when it has none here.
private func deviceName(_ id: String, in names: [String: String]) -> String {
    if let name = names[id], !name.isEmpty { return name }
    return id.count > 12 ? "\(id.prefix(12))…" : id
}

/// What one device of a shared source is doing, most telling first.
enum SourceMemberState: Equatable {
    case needsReconnecting, syncing, needsSignIn, error, synced(String), offline, standby, idle

    init(source: SourceRecord, status: SourceSyncStatus?, device: DeviceRecord?, deviceId: String) {
        let own = status?.status(forDeviceId: deviceId)
        if device?.isToPairAgain == true {
            self = .needsReconnecting
            return
        }
        switch own?.state {
        case "syncing": self = .syncing
        case "needs-auth": self = .needsSignIn
        case "error": self = .error
        default:
            if let last = own?.lastSyncAt {
                self = .synced(last)
            } else if device?.online == false {
                self = .offline
            } else if source.multiDeviceMode == "handoff", let holder = source.leaseHolder, holder != deviceId {
                self = .standby
            } else {
                self = .idle
            }
        }
    }

    /// `ago` turns the last sync's time into words.
    func label(ago: (String) -> String?) -> String {
        switch self {
        case .needsReconnecting: SourceAdminCopy.memberNeedsReconnecting
        case .syncing: SourceAdminCopy.memberSyncing
        case .needsSignIn: SourceAdminCopy.memberNeedsSignIn
        case .error: SourceAdminCopy.memberError
        case .synced(let last): SourceAdminCopy.memberSynced(ago(last) ?? last)
        case .offline: SourceAdminCopy.memberOffline
        case .standby: SourceAdminCopy.memberStandby
        case .idle: SourceAdminCopy.memberIdle
        }
    }

    var needsAttention: Bool {
        self == .needsReconnecting || self == .needsSignIn || self == .error
    }
}

/// The line that says where a sync or a resync went, naming its devices by
/// `names`.
func sourceActionNote(_ answer: SourceActionAnswer, names: [String: String]) -> String {
    switch answer {
    case .sync(let outcome): syncNote(outcome, names: names)
    case .resync(let outcome): resyncNote(outcome, names: names)
    }
}

private func syncNote(_ outcome: SourceSyncOutcome, names: [String: String]) -> String {
    func list(_ rows: [SourceSyncOutcome.Member]) -> String {
        rows.map { deviceName($0.deviceId, in: names) }.joined(separator: ", ")
    }
    guard let results = outcome.results else {
        let target = outcome.deviceId.map { deviceName($0, in: names) }
        if outcome.result?.triggered == 0 {
            let device = target ?? SourceAdminCopy.theDevice
            return (outcome.result?.disabled ?? 0) > 0
                ? SourceAdminCopy.syncSkippedPaused(device)
                : SourceAdminCopy.syncSkippedSyncing(device)
        }
        return target.map(SourceAdminCopy.syncSentTo) ?? SourceAdminCopy.syncSent
    }
    // A device that took the command but started nothing was already syncing,
    // or is paused.
    let skipped = results.filter { $0.ok && $0.triggered == 0 }
    let sent = results.filter { $0.ok && $0.triggered != 0 }
    let refusals = results.filter { !$0.ok }.map { row in
        deviceName(row.deviceId, in: names) + (row.error.map { " (\($0))" } ?? "")
    }
    let failures = refusals.joined(separator: ", ")
    if sent.isEmpty {
        if !failures.isEmpty { return SourceAdminCopy.syncAllFailed(failures) }
        return skipped.isEmpty ? SourceAdminCopy.syncSent : SourceAdminCopy.syncAllSkipped(list(skipped))
    }
    var parts = [SourceAdminCopy.syncSentTo(list(sent))]
    if !skipped.isEmpty { parts.append(SourceAdminCopy.syncSkippedNames(list(skipped))) }
    if !failures.isEmpty { parts.append(SourceAdminCopy.syncFailedNames(failures)) }
    return parts.joined(separator: "; ")
}

private func resyncNote(_ outcome: SourceResyncOutcome, names: [String: String]) -> String {
    func verdict(_ ids: [String]?, _ one: (String) -> String, _ many: ((String) -> String)? = nil) -> String? {
        guard let ids, !ids.isEmpty else { return nil }
        let list = ids.map { deviceName($0, in: names) }.joined(separator: ", ")
        if ids.count > 1, let many { return many(list) }
        return one(list)
    }
    let sent = verdict(outcome.deviceIds, SourceAdminCopy.resyncSentTo)
    let restarting = verdict(outcome.restarting, SourceAdminCopy.resyncRestarting)
    // One kind of content read on its own runs once the sync in progress ends.
    let follows = outcome.content != nil && outcome.narrow == true
    let skipped = follows
        ? verdict(outcome.skipped, SourceAdminCopy.resyncAfterSync)
        : verdict(outcome.skipped, SourceAdminCopy.resyncAlreadyOne, SourceAdminCopy.resyncAlreadyMany)
    let paused = verdict(outcome.disabled, SourceAdminCopy.resyncPaused)
    let verdicts = [sent, restarting, skipped, paused].compactMap { $0 }.joined(separator: "; ")
    // No device in any list means none was online to take the command; the
    // sync waits for one.
    if verdicts.isEmpty { return SourceAdminCopy.resyncQueuedOffline }
    let head = if sent != nil || restarting != nil {
        SourceAdminCopy.resyncStarted(verdicts)
    } else if skipped != nil, !follows {
        SourceAdminCopy.resyncSkipped(verdicts)
    } else {
        SourceAdminCopy.resyncQueued(verdicts)
    }
    if outcome.mode == SourceResyncMode.inPlace.rawValue || outcome.scope == "cursor" {
        return SourceAdminCopy.resyncNothingDeleted(head)
    }
    return outcome.scope == "stream" ? SourceAdminCopy.resyncContributionRemoved(head) : head
}

extension SourceWatermark {
    /// The guarantee behind the coverage, in words; nil for one this build
    /// does not know.
    var guaranteeText: String? {
        switch guarantee {
        case "change-cut": SourceAdminCopy.coverageChangeCut
        case "snapshot": SourceAdminCopy.coverageSnapshot
        case "best-effort-scan": SourceAdminCopy.coverageBestEffort
        case "observation": SourceAdminCopy.coverageObservation
        default: nil
        }
    }
}
