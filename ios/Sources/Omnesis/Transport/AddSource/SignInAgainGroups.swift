// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The fix a source knows for its own failure, for the device it runs on.
public struct SourceRemediation: Decodable, Equatable, Hashable, Sendable {
    public var summary: String
    public var steps: [String]
    /// The program on that device a permission has to be given to.
    public var executable: String?
    public var restartRequired: Bool

    public init(summary: String, steps: [String], executable: String? = nil, restartRequired: Bool = false) {
        self.summary = summary
        self.steps = steps
        self.executable = executable
        self.restartRequired = restartRequired
    }

    private enum CodingKeys: String, CodingKey { case summary, steps, executable, restartRequired }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        summary = try values.decode(String.self, forKey: .summary)
        steps = values.readableList(String.self, .steps)
        executable = values.readable(String.self, .executable)
        restartRequired = values.readable(Bool.self, .restartRequired) ?? false
    }
}

/// A sign-in on one computer that has lapsed or is about to, with every
/// source it feeds. Signing in once renews them all.
struct SignInAgainGroup: Equatable, Identifiable, Hashable {
    var providerType: String
    var accountId: String
    var deviceId: String
    var sourceIds: [String]
    /// The type whose sign-in is run; any of the group would do.
    var sourceType: String
    /// Set while the sign-in still works, with when it stops when known.
    var isExpiring = false
    var expiresAt: Date?

    var id: String {
        "\(providerType):\(accountId)@\(deviceId)\(isExpiring ? "~" : "")"
    }
}

/// A fix to carry out on one computer, with the sources waiting for it.
struct RemediationGroup: Equatable, Identifiable {
    var deviceId: String?
    var remediation: SourceRemediation
    var sourceIds: [String]

    var id: String {
        "\(deviceId ?? "") \(remediation.summary) \(remediation.executable ?? "")"
    }
}

/// A device that lost its access, with the sources that wait for it to be
/// paired again.
struct ReconnectGroup: Equatable, Identifiable {
    var device: DeviceRecord
    var sourceIds: [String]

    var id: String {
        "reconnect \(device.id)"
    }
}

/// Reads what needs the person's attention out of the sources' statuses.
struct SourceAttention: Equatable {
    /// Nothing else can be fixed on these devices first, so their sources are
    /// in no other group for them.
    var reconnects: [ReconnectGroup] = []
    var lapsed: [SignInAgainGroup] = []
    var expiring: [SignInAgainGroup] = []
    var remediations: [RemediationGroup] = []

    var isEmpty: Bool {
        reconnects.isEmpty && lapsed.isEmpty && expiring.isEmpty && remediations.isEmpty
    }

    /// Whether a sign-in `sourceId` runs on has lapsed or is about to.
    func needsSignIn(_ sourceId: String) -> Bool {
        (lapsed + expiring).contains { $0.sourceIds.contains(sourceId) }
    }

    /// The devices to pair again before `sourceId` is whole.
    func devicesToReconnect(for sourceId: String) -> [DeviceRecord] {
        reconnects.filter { $0.sourceIds.contains(sourceId) }.map(\.device)
    }

    /// `lostDevices` are the ones the gateway says to pair again.
    init(sources: [ListedSource] = [], statuses: [String: SourceSyncStatus] = [:], lostDevices: [DeviceRecord] = []) {
        let all = sources.flatMap { Entry.all(of: $0, status: statuses[$0.id]) }
        reconnects = Self.reconnects(all, lostDevices)
        let entries = Self.reachable(all, lostDevices)
        lapsed = Self.groups(entries, state: "needs-auth")
        let needed = Set(lapsed.map { "\($0.providerType):\($0.accountId)@\($0.deviceId)" })
        expiring = Self.groups(entries, state: "auth-expiring").filter {
            !needed.contains("\($0.providerType):\($0.accountId)@\($0.deviceId)")
        }
        remediations = Self.remediations(entries)
    }

    /// The sign-in behind `source` on one of its computers, whether or not it
    /// has lapsed; nil when the source does not run on one.
    static func signIn(
        behind source: ListedSource,
        sources: [ListedSource],
        statuses: [String: SourceSyncStatus],
        lostDevices: [DeviceRecord] = []
    )
        -> SignInAgainGroup? {
        let entries = reachable(sources.flatMap { Entry.all(of: $0, status: statuses[$0.id]) }, lostDevices)
        let own = entries.filter { $0.source.id == source.id && $0.provider != nil }
        let first = own.first { $0.status.state == "needs-auth" } ?? own.first { $0.status.state == "auth-expiring" }
            ?? own.first
        return first.flatMap { group(around: $0, in: entries) }
    }

    /// One computer's word on one source.
    private struct Entry {
        let source: ListedSource
        let status: SourceSyncStatus
        let deviceId: String?
        let provider: (type: String, account: String)?
        let consentExpiresAt: String?

        static func all(of source: ListedSource, status: SourceSyncStatus?) -> [Self] {
            guard let status else { return [] }
            guard let members = status.members, !members.isEmpty else {
                return [Self(source, status, parent: status, deviceId: status.deviceId ?? source.deviceId)]
            }
            return members.map { Self(source, $0, parent: status, deviceId: $0.deviceId) }
        }

        private init(_ source: ListedSource, _ status: SourceSyncStatus, parent: SourceSyncStatus, deviceId: String?) {
            self.source = source
            self.status = status
            self.deviceId = deviceId?.isEmpty == false ? deviceId : nil
            consentExpiresAt = status.consentExpiresAt ?? parent.consentExpiresAt
            let parts = (status.providerId ?? parent.providerId)?.split(separator: ":", maxSplits: 1) ?? []
            provider = parts.count == 2 ? (String(parts[0]), String(parts[1])) : nil
        }
    }

    private static func reachable(_ entries: [Entry], _ lostDevices: [DeviceRecord]) -> [Entry] {
        let lost = Set(lostDevices.map(\.id))
        return entries.filter { entry in entry.deviceId.map { !lost.contains($0) } ?? true }
    }

    private static func reconnects(_ entries: [Entry], _ lostDevices: [DeviceRecord]) -> [ReconnectGroup] {
        lostDevices.compactMap { device in
            let waiting = entries.filter {
                $0.deviceId == device.id && ["error", "needs-auth", "auth-expiring"].contains($0.status.state)
            }
            guard !waiting.isEmpty else { return nil }
            return ReconnectGroup(device: device, sourceIds: Set(waiting.map(\.source.id)).sorted())
        }
        .sorted { ($0.device.name, $0.device.id) < ($1.device.name, $1.device.id) }
    }

    private static func groups(_ entries: [Entry], state: String) -> [SignInAgainGroup] {
        var groups: [String: SignInAgainGroup] = [:]
        for entry in entries where entry.status.state == state {
            guard let found = group(around: entry, in: entries) else { continue }
            let known = groups[found.id]?.expiresAt
            groups[found.id] = found
            groups[found.id]?.expiresAt = [known, found.expiresAt].compactMap { $0 }.min()
        }
        return groups.values.sorted { $0.id < $1.id }
    }

    /// Every source that shares `entry`'s provider account on its computer.
    private static func group(around entry: Entry, in entries: [Entry]) -> SignInAgainGroup? {
        guard let provider = entry.provider, let deviceId = entry.deviceId else { return nil }
        let siblings = entries.filter {
            $0.provider?.type == provider.type && $0.provider?.account == provider.account && $0.deviceId == deviceId
        }
        let isExpiring = entry.status.state == "auth-expiring"
        return SignInAgainGroup(
            providerType: provider.type,
            accountId: provider.account,
            deviceId: deviceId,
            sourceIds: Set(siblings.map(\.source.id)).sorted(),
            sourceType: siblings.map(\.source.type).min() ?? entry.source.type,
            isExpiring: isExpiring,
            expiresAt: isExpiring ? entry.consentExpiresAt.flatMap(SourceMoment.date) : nil
        )
    }

    private static func remediations(_ entries: [Entry]) -> [RemediationGroup] {
        var groups: [String: RemediationGroup] = [:]
        for entry in entries where entry.status.state == "error" {
            guard let remediation = entry.status.remediation else { continue }
            let group = RemediationGroup(deviceId: entry.deviceId, remediation: remediation, sourceIds: [])
            groups[group.id, default: group].sourceIds.append(entry.source.id)
        }
        return groups.values.sorted { $0.id < $1.id }.map { group in
            var group = group
            group.sourceIds = Set(group.sourceIds).sorted()
            return group
        }
    }
}

/// Moments as the gateway writes them.
enum SourceMoment {
    /// Reads a full timestamp, or a bare day as the day it is here.
    static func date(_ text: String) -> Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = formatter.date(from: text) { return date }
        formatter.formatOptions = [.withInternetDateTime]
        if let date = formatter.date(from: text) { return date }
        formatter.formatOptions = [.withFullDate]
        formatter.timeZone = .current
        return formatter.date(from: text)
    }

    static func day(_ date: Date) -> String {
        date.formatted(date: .long, time: .omitted)
    }

    /// How long to wait, in round units; nil when there is nothing to wait for.
    static func wait(milliseconds: Double?) -> String? {
        guard let milliseconds, milliseconds.isFinite, milliseconds > 0 else { return nil }
        let minutes = Int((min(milliseconds, 1e12) / 60000).rounded(.up))
        if minutes <= 1 { return AddSourceCopy.waitMinute }
        if minutes < 60 { return AddSourceCopy.waitMinutes(String(minutes)) }
        let hours = Int((Double(minutes) / 60).rounded())
        return hours <= 1 ? AddSourceCopy.waitHour : AddSourceCopy.waitHours(String(hours))
    }
}
