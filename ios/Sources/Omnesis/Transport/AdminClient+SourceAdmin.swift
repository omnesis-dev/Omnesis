// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// Managing a source that already exists: what a sync and a resync answer, how
// far its data is known to reach, and which devices can join, leave, take over
// or resync it on their own. The gateway decides; the rules here only read what
// it advertises.

/// What `POST /admin/sources/:id/sync` answers. `results` carries one row per
/// device of a shared source; a single-host source names `deviceId`.
public struct SourceSyncOutcome: Decodable, Equatable, Sendable {
    public struct Counts: Decodable, Equatable, Sendable {
        public var triggered: Int?
        public var disabled: Int?
    }

    public struct Member: Decodable, Equatable, Sendable {
        public let deviceId: String
        public let ok: Bool
        public var triggered: Int?
        public var error: String?
    }

    public var deviceId: String?
    public var result: Counts?
    public var results: [Member]?
}

/// Where the sync of a resync went, by each device's answer, and what was
/// deleted first.
public struct SourceResyncOutcome: Decodable, Equatable, Sendable {
    public var mode: String?
    /// `stream` when one device's contribution was deleted first, `cursor`
    /// when nothing was its own.
    public var scope: String?
    public var deviceIds: [String]?
    public var restarting: [String]?
    public var skipped: [String]?
    public var disabled: [String]?
    /// The one kind of content fetched again, when the resync was limited to
    /// it, and whether the source could fetch it alone.
    public var content: String?
    public var narrow: Bool?
}

/// What a source's sync or resync answered, for the line that says where it
/// went.
public enum SourceActionAnswer: Equatable, Sendable {
    case sync(SourceSyncOutcome)
    case resync(SourceResyncOutcome)

    /// Whether a device that was asked refused, even when others took it.
    var failedSomewhere: Bool {
        guard case .sync(let outcome) = self else { return false }
        return outcome.results?.contains { !$0.ok } ?? false
    }
}

/// How far a source's data is known to reach, from `GET /admin/watermarks`.
/// Times are ISO-8601.
public struct SourceWatermark: Decodable, Equatable, Sendable {
    public let sourceId: String
    /// `change-cut`, `snapshot`, `best-effort-scan` or `observation`.
    public let guarantee: String
    public var semanticTimeThrough: String?
    public var observedAt: String?
    public var detail: String?
    public var committedAt: String?
}

extension SourceRecord {
    /// Whether several devices can host the source at once.
    var sharesHosts: Bool {
        guard let multiDeviceMode else { return false }
        return multiDeviceMode != SourceMultiDeviceMode.exclusive.rawValue
    }

    /// Whether each device sends its own part of the source, which leaves
    /// with it.
    var keepsPerDeviceData: Bool {
        multiDeviceMode == SourceMultiDeviceMode.partitioned.rawValue
    }

    /// The devices that can join now, one that is offline left out. The
    /// gateway names them in `joinCandidates`; one that predates the field
    /// leaves the paired devices that could run the type. A source whose
    /// devices were all forgotten takes a new one the same way.
    func devicesThatCanJoin(_ devices: [DeviceRecord]) -> [DeviceRecord] {
        guard sharesHosts else { return [] }
        return devices.filter { device in
            guard !device.isRevoked, device.online != false, !hosts(device.id) else { return false }
            if let joinCandidates { return joinCandidates.contains(device.id) }
            if ["cli", "portal", "agent"].contains(device.kind) { return false }
            return device.capabilities?.hostableSourceTypes?.contains(type) ?? true
        }
    }

    /// The devices one of which can take over a source only one may host.
    func devicesThatCanTakeOver(_ devices: [DeviceRecord], descriptor: SerializedDescriptor?) -> [DeviceRecord] {
        guard !archived, !pushBased, multiDeviceMode == SourceMultiDeviceMode.exclusive.rawValue else { return [] }
        let able = Set((descriptor?.devices ?? []).map(\.id))
        return devices.filter { !$0.isRevoked && $0.id != deviceId && able.contains($0.id) }
    }

    /// The modes a resync of one of the source's devices offers. Empty when
    /// there is no such choice: one host, hosts that share one position, or a
    /// gateway that reads no mode and would delete.
    var memberResyncModes: [SourceResyncMode] {
        guard resyncModes?.isEmpty == false, members.count > 1 else { return [] }
        switch multiDeviceMode {
        case SourceMultiDeviceMode.partitioned.rawValue: return SourceResyncMode.allCases
        // Its records are shared with the other devices, so it has nothing
        // of its own to delete.
        case SourceMultiDeviceMode.replicated.rawValue: return [.inPlace]
        default: return []
        }
    }
}

extension AdminClient {
    /// POST `/admin/sources/:id/devices/:deviceId/waiting`: whether to go on
    /// waiting for a device that stopped reporting.
    public func decideWaiting(sourceId: String, deviceId: String, decision: SourceWaitingDecision) async throws {
        struct Body: Encodable { let decision: String }
        _ = try await dispatch(
            method: "POST",
            path: "/admin/sources/\(percentEncode(sourceId))/devices/\(percentEncode(deviceId))/waiting",
            body: encoder.encode(Body(decision: decision.rawValue))
        )
    }

    /// POST `/admin/sources/:id/resync` for one device of a shared source. An
    /// older gateway ignores the mode and deletes, so the source is read again
    /// first and an unconfirmed mode is not sent.
    public func resyncSourceMember(
        sourceId: String,
        deviceId: String,
        mode: SourceResyncMode
    ) async throws
        -> SourceResyncOutcome {
        let source = try await listSources(fresh: true).first { $0.id == sourceId }
        guard let source, source.hosts(deviceId), source.memberResyncModes.contains(mode) else {
            throw SourceResyncError.notOffered
        }
        try Task.checkCancellation()
        struct Body: Encodable { let mode: String
            let deviceId: String
        }
        let (data, _) = try await dispatch(
            method: "POST",
            path: "/admin/sources/\(percentEncode(sourceId))/resync",
            body: encoder.encode(Body(mode: mode.rawValue, deviceId: deviceId))
        )
        return (try? decodeOrThrow(SourceResyncOutcome.self, from: data)) ?? SourceResyncOutcome(mode: mode.rawValue)
    }

    /// GET `/admin/watermarks` — the source's coverage, or nil before a sync
    /// recorded any.
    public func sourceWatermark(sourceId: String) async throws -> SourceWatermark? {
        struct Envelope: Decodable { let items: [SourceWatermark] }
        let (data, _) = try await dispatch(
            method: "GET", path: "/admin/watermarks?sourceId=\(percentEncode(sourceId))", body: nil
        )
        return try decodeOrThrow(Envelope.self, from: data).items.first
    }
}
