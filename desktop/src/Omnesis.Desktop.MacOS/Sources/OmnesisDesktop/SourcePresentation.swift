// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Omnesis
import os

/// How many items each source holds and when it last brought something in, read from `GET /status`
/// and resolved the way the web portal's Sources page resolves them.
struct DesktopSourceCounts: Equatable {
    /// Every document in the library, whatever each source counts in.
    var documents: Int?
    var items: [String: Int] = [:]
    var latestActivity: [String: Date] = [:]
    /// How much of each source search can already find, 0–100. Absent while the library has nothing
    /// of that source to index, or does not index at all.
    var indexed: [String: Int] = [:]
    /// The pictures being read or described now, whichever source they are from.
    var pictures: PictureActivity?

    static let empty = DesktopSourceCounts()

    /// The portal's count priority: a descriptor's `primaryCount` wins; otherwise a unit count that
    /// differs from the document count, then analytics rows, then documents.
    static func resolve(documents: Int, units: Int?, analytics: Int?, primaryCount: String?) -> Int {
        if primaryCount == "documents" { return documents }
        if primaryCount == "analytics" { return analytics.flatMap { $0 >= 0 ? $0 : nil } ?? documents }
        if let units, units > 0, units != documents { return units }
        if let analytics, analytics > 0 { return analytics }
        return documents
    }
}

extension DesktopAPI {
    func sourceCounts(sources: [DesktopSource], descriptors: [DesktopDescriptor]) async throws -> DesktopSourceCounts {
        struct Status: Decodable {
            struct Documents: Decodable {
                let total: Int?
                let bySource: [String: Int]?
                let unitCountBySource: [String: Int?]?
            }

            struct Activity: Decodable { let latestActivityAt: String? }
            let documents: Documents?
            let analyticsCountByType: [String: Int]?
            let latestActivityBySource: [String: Activity]?
            let imageSearch: ImageSearchStatus?
            let imageCaptions: ImageCaptionsStatus?
        }
        struct IndexStats: Decodable {
            struct Source: Decodable {
                let gatewayDocs: Int?
                let percentIndexed: Double?
            }

            let enabled: Bool?
            let bySource: [String: Source]?
        }
        let status: Status = try await request("GET", "status")
        // Indexing is a detail of the table; a library that can't say leaves the column empty.
        let index: IndexStats? = try? await request("GET", "index/stats")
        var counts = DesktopSourceCounts(documents: status.documents?.total)
        counts.pictures = PictureActivity(imageSearch: status.imageSearch, imageCaptions: status.imageCaptions)
        for source in sources {
            let analytics = status.analyticsCountByType?[source.id] ?? status.analyticsCountByType?[source.type]
            counts.items[source.id] = DesktopSourceCounts.resolve(
                documents: status.documents?.bySource?[source.id] ?? 0,
                units: status.documents?.unitCountBySource?[source.id] ?? nil,
                analytics: analytics,
                primaryCount: descriptors.first(where: { $0.id == source.type })?.primaryCount
            )
            if let stamp = status.latestActivityBySource?[source.id]?.latestActivityAt,
               let date = DesktopSourceText.date(stamp) { counts.latestActivity[source.id] = date }
            if let index, index.enabled != false, let stats = index.bySource?[source.id],
               (stats.gatewayDocs ?? 0) > 0, let percent = stats.percentIndexed {
                counts.indexed[source.id] = Int(min(max(percent, 0), 100).rounded(.down))
            }
        }
        return counts
    }
}

/// What one source row says about its state: a badge and, when the person must act, the problem.
struct DesktopSourceStatus: Equatable {
    enum Problem: Equatable {
        /// The library no longer accepts what this device collects until it connects again.
        case reconnect(deviceId: String)
        /// macOS (or another computer) does not let Omnesis read this source.
        case access(deviceId: String?)
        /// The account must be signed in again on this computer.
        case signIn(deviceId: String)
        /// The sign-in on this computer runs out soon. Collection goes on until then.
        case expiring(deviceId: String)
        /// Collection stopped for another reason.
        case failed
    }

    let kind: DesktopStatusKind
    let label: String
    var problem: Problem?
    var progress: Double?

    var needsPerson: Bool {
        kind == .attention || kind == .failed
    }

    /// A missing report or a stale snapshot cannot promise the whole library is current.
    /// Neither can one whose pictures are still being read or described.
    static func summary(_ rows: [Self?], reachable: Bool, pictures: PictureActivity? = nil) -> Self {
        guard reachable else { return Self(kind: .off, label: "Last known status") }
        guard !rows.isEmpty else { return Self(kind: .working, label: "Removing sources") }
        let reported = rows.compactMap { $0 }
        let needing = reported.filter(\.needsPerson).count
        if needing > 0 {
            return Self(kind: .attention, label: needing == 1 ? "1 source needs you" : "\(needing) sources need you")
        }
        if let working = reported.first(where: { $0.kind == .working }) { return working }
        guard reported.count == rows.count else { return Self(kind: .off, label: "Waiting for updates") }
        if reported.allSatisfy({ $0.kind == .ready }) {
            return pictures.map { Self(kind: .working, label: $0.headline) } ?? Self(kind: .ready, label: "All up to date")
        }
        if let first = reported.first, reported.allSatisfy({ $0 == first }) { return first }
        return Self(kind: .off, label: "Some sources aren’t collecting")
    }

    /// `health` is nil until the first collection report arrives; the row then shows no badge yet.
    static func make(source: DesktopSource, health: DesktopSourceHealth?, devices: [DesktopDevice]) -> Self? {
        let policy = DesktopSourceActionPolicy(source: source, devices: devices)
        if policy.historical { return Self(kind: .off, label: "History only") }
        if !source.enabled { return Self(kind: .paused, label: "Paused") }
        guard let health else { return nil }
        let reports = health.collectionReports
        let lost = policy.disconnectedMembers
        if let device = reports.lazy.compactMap({ $0.deviceId ?? (policy.members.count == 1 ? policy.members.first : nil) })
            .first(where: lost.contains) {
            return Self(kind: .attention, label: "Needs reconnecting", problem: .reconnect(deviceId: device))
        }
        if let access = reports.first(where: \.needsAccessRecovery) {
            let device = access.deviceId ?? (policy.members.count == 1 ? policy.members.first : nil)
            return Self(kind: .attention, label: "Needs permission", problem: .access(deviceId: device))
        }
        /// A report without a computer is never attributed to the source's owner when several report.
        func signInDevice(_ asks: (DesktopSourceHealth) -> Bool) -> String? {
            reports.lazy.filter(asks).compactMap { policy.signInDevice($0, reportCount: reports.count) }.first
        }
        if reports.contains(where: \.needsSignIn) {
            return Self(kind: .attention, label: "Sign in again", problem: signInDevice(\.needsSignIn).map { .signIn(deviceId: $0) })
        }
        if reports.contains(where: \.failed) {
            return Self(kind: .failed, label: "Error", problem: .failed)
        }
        let expiring = signInDevice(\.signInExpires).map { Problem.expiring(deviceId: $0) }
        if reports.contains(where: \.waitingForConnection) {
            return Self(kind: .working, label: "Retrying soon", problem: expiring)
        }
        if let syncing = reports.first(where: { $0.state == "syncing" }) {
            return Self(
                kind: .working, label: "Collecting", problem: expiring, progress: reports.count == 1 ? syncing.progress?.fraction : nil
            )
        }
        if reports.contains(where: \.signInExpires) {
            return Self(kind: .attention, label: "Sign in soon", problem: expiring)
        }
        if health.isBehind { return Self(kind: .attention, label: "May be behind") }
        switch health.state {
        case "synced", "completed": return Self(kind: .ready, label: "Up to date")
        // A push source can stay idle between deliveries even after it has sent many items.
        case "idle" where source.pushBased == true: return Self(kind: .ready, label: "Automatic")
        case "idle": return Self(kind: .working, label: "Awaiting sync")
        case "rate-limited": return Self(kind: .working, label: "Retrying soon")
        case "paused": return Self(kind: .paused, label: "Paused")
        case "unavailable": return Self(kind: .off, label: "Computer offline")
        default: return reports.contains(where: { ["synced", "completed"].contains($0.state) })
            ? Self(kind: .ready, label: "Up to date") : nil
        }
    }
}

extension DesktopStore {
    func sourceAccount(_ source: DesktopSource) -> String? {
        let name = sourceIdentity(source.id, sourceType: source.type).name
        return DesktopSourceText.account(source, among: sources, sourceName: name)
    }

    /// Leads to connecting a device again: this Mac does it by itself, and another device needs a code, which `show` gives.
    func reconnect(_ deviceId: String, show: (DesktopDeviceRow) -> Void) {
        if state.mode == "joined", deviceId == api?.connection.collectorDeviceId { return openCollecting() }
        if let device = devices.first(where: { $0.id == deviceId }) { show(DesktopDeviceRow(device)) }
    }

    /// A source named inside a sentence, with whose it is: two of one kind can be meant.
    func sourceFullName(_ sourceId: String) -> String {
        let name = sourceIdentity(sourceId).name
        return sources.first { $0.id == sourceId }.flatMap { sourceAccount($0) }.map { "\(name) (\($0))" } ?? name
    }
}

/// Plain words for source pages: names, counts, times and computers, never internal identifiers.
enum DesktopSourceText {
    private static let logger = Logger(subsystem: "dev.omnesis.desktop", category: "sources")

    /// An account label is descriptive only. If it could identify a sibling, keep the stable account id.
    static func account(_ source: DesktopSource, among sources: [DesktopSource], sourceName: String? = nil) -> String? {
        if let label = declaredLabel(source), sourceName?.caseInsensitiveCompare(label) != .orderedSame {
            let duplicate = sources.contains { other in
                guard other.type == source.type, other.id != source.id else { return false }
                return other.accountId.caseInsensitiveCompare(label) == .orderedSame
                    || declaredLabel(other)?.caseInsensitiveCompare(label) == .orderedSame
            }
            if !duplicate { return label }
        }
        let value = source.accountId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty, value != "local", value != "default", value != source.type else { return nil }
        return value
    }

    private static func declaredLabel(_ source: DesktopSource) -> String? {
        guard let account = source.account, account.id == source.accountId,
              let label = account.label?.trimmingCharacters(in: .whitespacesAndNewlines),
              !label.isEmpty, label.rangeOfCharacter(from: .controlCharacters) == nil else { return nil }
        return label
    }

    /// What happens to what one computer collected once it stops, and to the others.
    static func stopping(_ source: DesktopSource) -> String {
        let others = (source.members?.count ?? 0) > 2 ? "The other computers keep" : "The other computer keeps"
        return source.multiDeviceMode == "partitioned"
            ? "What this computer contributed is deleted. \(others) collecting. Your originals are not touched."
            : "What it already collected stays in your library. \(others) collecting."
    }

    /// What stands for the name of a computer the library no longer lists.
    private static let unknownComputer = "Another computer"

    static func computer(_ id: String?, devices: [DesktopDevice], localId: String?, hosts: [DesktopDescriptor.Host] = []) -> String {
        guard let id, !id.isEmpty else { return unknownComputer }
        if id == localId { return "This Mac" }
        return devices.first(where: { $0.id == id })?.name ?? hosts.first(where: { $0.id == id })?.name ?? unknownComputer
    }

    /// A device's name as it reads inside a sentence.
    static func inSentence(_ name: String) -> String {
        switch name {
        case "This Mac": "this Mac"
        case unknownComputer: "another computer"
        default: name
        }
    }

    /// The name of the computer that collects a source, inside a sentence about that source.
    static func collectorInSentence(_ name: String) -> String {
        name == unknownComputer ? "the computer that collects it" : inSentence(name)
    }

    /// A device's name in a button, whose words start with capitals.
    static func inTitle(_ name: String) -> String {
        name == unknownComputer ? "Another Computer" : name
    }

    /// A field's label as it reads inside a sentence: "User name" is "user name", "API key" stays.
    static func fieldInSentence(_ label: String) -> String {
        guard label.dropFirst().first?.isLowercase == true else { return label }
        return label.prefix(1).lowercased() + label.dropFirst()
    }

    static func count(_ value: Int, unitName: String?) -> String {
        let formatter = NumberFormatter()
        formatter.numberStyle = .decimal
        let number = formatter.string(from: NSNumber(value: value)) ?? String(value)
        var unit = unitName?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
        if unit.isEmpty { unit = "items" }
        if value == 1, unit.hasSuffix("s"), !unit.hasSuffix("ss") { unit.removeLast() }
        return "\(number) \(unit)"
    }

    static func relative(_ date: Date, now: Date = Date()) -> String {
        if now.timeIntervalSince(date) < 60 { return "just now" }
        let formatter = RelativeDateTimeFormatter()
        formatter.unitsStyle = .full
        formatter.dateTimeStyle = .named
        return formatter.localizedString(for: date, relativeTo: now)
    }

    static func date(_ stamp: String) -> Date? {
        DesktopFriendlyDate.parse(stamp)
    }

    /// One plain sentence for a failed request. Messages Omnesis wrote for people pass through;
    /// anything from the server or the network is logged and replaced with `fallback`.
    static func plain(_ error: Error, fallback: String) -> String {
        switch error {
        case DesktopAPIError.message(let text):
            return text
        case DesktopAPIError.refusal(let status, let code, let message):
            logger.error("Source request refused (\(status), \(code ?? "no code", privacy: .public)): \(message, privacy: .private)")
            return fallback
        case let urlError as URLError:
            logger.error("Source request failed: \(urlError.code.rawValue)")
            return "Omnesis can’t reach your library right now. Check that this Mac is online, then try again."
        default:
            logger.error("Source request failed: \(String(describing: error), privacy: .private)")
            return fallback
        }
    }

    /// Whether a failed read is worth repeating: the network, a timeout, rate limiting or a server fault.
    /// A refusal the gateway meant, such as a missing flow or a rejected token, is final.
    static func isTransient(_ error: Error) -> Bool {
        switch error {
        case is URLError:
            true
        case DesktopAPIError.refusal(let status, _, _):
            status == 408 || status == 429 || status >= 500
        default:
            false
        }
    }

    /// The wait before the next read after `failures` failed in a row: 1, 2, 4 and 8 seconds, then 10.
    static func backoff(after failures: Int) -> Duration {
        .seconds(min(10, 1 << min(max(failures - 1, 0), 4)))
    }

    /// Logs a provider's own failure text without showing it.
    static func log(_ message: String) {
        logger.error("Source sign-in failed: \(message, privacy: .private)")
    }
}
