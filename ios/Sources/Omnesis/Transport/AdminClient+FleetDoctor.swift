// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// The gateway's health reports: the report itself, shared by every screen
// that shows one, and the per-device checks a paired gateway runs for the
// owner.

/// How one check came out. A status this build does not know decodes to
/// `unknown` rather than costing the whole report.
public enum DoctorCheckStatus: String, Decodable, Equatable, Hashable, Sendable {
    case pass, warn, fail
    case notApplicable = "not-applicable"
    case unknown

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = DoctorCheckStatus(rawValue: raw) ?? .unknown
    }
}

/// One line of a health report.
public struct DoctorCheck: Decodable, Equatable, Hashable, Sendable, Identifiable {
    /// Stable machine id, such as `gateway.reachable`.
    public let id: String
    /// Heading the check is listed under.
    public let section: String
    public let status: DoctorCheckStatus
    public let message: String
    /// What to do about a warning or a failure.
    public let hint: String?

    public init(id: String, section: String, status: DoctorCheckStatus, message: String, hint: String? = nil) {
        self.id = id
        self.section = section
        self.status = status
        self.message = message
        self.hint = hint
    }
}

/// The report `omnesis doctor` prints, for a gateway or for one device.
public struct DoctorReport: Decodable, Equatable, Hashable, Sendable {
    public struct Summary: Decodable, Equatable, Hashable, Sendable {
        public let errors: Int
        public let warnings: Int

        public init(errors: Int, warnings: Int) {
            self.errors = errors
            self.warnings = warnings
        }
    }

    public let ok: Bool
    public let summary: Summary
    public let checks: [DoctorCheck]

    public init(ok: Bool, summary: Summary, checks: [DoctorCheck]) {
        self.ok = ok
        self.summary = summary
        self.checks = checks
    }

    /// The checks under their headings, in the order the report lists them.
    public var sections: [(section: String, checks: [DoctorCheck])] {
        var order: [String] = []
        var bySection: [String: [DoctorCheck]] = [:]
        for check in checks {
            if bySection[check.section] == nil { order.append(check.section) }
            bySection[check.section, default: []].append(check)
        }
        return order.map { ($0, bySection[$0] ?? []) }
    }
}

/// Where the latest health check of one device stands.
public enum DeviceDoctorState: String, Decodable, Equatable, Hashable, Sendable {
    case notRun = "not-run"
    /// Asked for, and waiting for the device to connect.
    case pending
    case running
    case complete
    case failed
    /// The device cannot run one; `detail` says why.
    case notApplicable = "not-applicable"
    case unknown

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = DeviceDoctorState(rawValue: raw) ?? .unknown
    }
}

/// One device's row of `/admin/fleet/doctor`.
public struct DeviceDoctorEntry: Decodable, Equatable, Hashable, Sendable, Identifiable {
    public let deviceId: String
    public let name: String?
    public let online: Bool?
    public let state: DeviceDoctorState
    /// ISO-8601 time the last check finished.
    public let completedAt: String?
    /// Why the check is waiting, failed, or cannot run here.
    public let detail: String?
    public let report: DoctorReport?

    public var id: String {
        deviceId
    }

    public init(
        deviceId: String,
        name: String? = nil,
        online: Bool? = nil,
        state: DeviceDoctorState,
        completedAt: String? = nil,
        detail: String? = nil,
        report: DoctorReport? = nil
    ) {
        self.deviceId = deviceId
        self.name = name
        self.online = online
        self.state = state
        self.completedAt = completedAt
        self.detail = detail
        self.report = report
    }
}

extension AdminClient {
    private struct FleetDoctorEnvelope: Decodable { let devices: [DeviceDoctorEntry] }

    /// GET `/admin/fleet/doctor` — the latest health check of every device.
    public func fleetDoctor() async throws -> [DeviceDoctorEntry] {
        let (data, _) = try await dispatch(method: "GET", path: "/admin/fleet/doctor", body: nil, fresh: true)
        return try decodeOrThrow(FleetDoctorEnvelope.self, from: data).devices
    }

    /// POST `/admin/fleet/doctor` — ask devices for a new health check, or
    /// every device that can run one when `deviceIds` is nil. The answer is
    /// the state right after asking; `fleetDoctor()` reads the result.
    @discardableResult
    public func runFleetDoctor(deviceIds: [String]? = nil) async throws -> [DeviceDoctorEntry] {
        struct Body: Encodable { let deviceIds: [String]? }
        let (data, _) = try await dispatch(
            method: "POST",
            path: "/admin/fleet/doctor",
            body: encoder.encode(Body(deviceIds: deviceIds))
        )
        return try decodeOrThrow(FleetDoctorEnvelope.self, from: data).devices
    }
}
