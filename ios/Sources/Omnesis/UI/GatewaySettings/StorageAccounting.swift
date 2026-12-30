// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// What one source keeps in the library, by month.
struct StorageSourceTotal: Equatable, Identifiable, Sendable {
    struct Month: Equatable, Identifiable, Sendable {
        /// `yyyy-MM`.
        let month: String
        let bytes: Int64

        var id: String {
            month
        }
    }

    let id: String
    var bytes: Int64
    /// Dated months only, oldest first.
    var months: [Month]

    /// What the whole months before `cutoff` hold. The month the cutoff falls in has no daily
    /// breakdown, so it is not counted.
    func estimate(before cutoff: Date) -> Int64 {
        let month = String(StorageSnapshot.instant(cutoff).prefix(7))
        return months.filter { $0.month < month }.reduce(0) { $0 + $1.bytes }
    }
}

/// What the owner can do about paused growth.
enum StorageAdvice: Hashable, Sendable {
    /// The size limit is reached: raise it, or delete something.
    case limit
    /// A disk is too full. `disk` counts from one, and is nil when the gateway has one disk.
    case freeDisk(bytes: Int64, disk: Int?)
    /// Sync goes on by itself afterwards.
    case resumesItself
    /// A disk is too full, on a gateway that does not say by how much.
    case freeSpaceOrRaiseLimit
}

extension StorageSnapshot.Pressure {
    /// The advice for paused growth, in reading order; empty while the gateway takes new data.
    var advice: [StorageAdvice] {
        guard state == "blocked" else { return [] }
        let reasons = reasons ?? []
        let disks = volumes ?? []
        let full = disks.enumerated().compactMap { index, disk -> StorageAdvice? in
            guard let bytes = disk.bytesToFree, bytes > 0 else { return nil }
            return .freeDisk(bytes: bytes, disk: disks.count > 1 ? index + 1 : nil)
        }
        if full.isEmpty, reasons.contains("disk-used") || reasons.contains("disk-reserve") {
            return [.freeSpaceOrRaiseLimit]
        }
        return (reasons.contains("quota") ? [.limit] : []) + full + [.resumesItself]
    }
}

extension StorageSnapshot {
    /// Each source's documents, vectors, indexed text and share of the keyword index, largest first.
    /// A source with a retention setting or a trim keeps its row after its documents are gone.
    func sourceTotals() -> [StorageSourceTotal] {
        var months: [String: [String: Double]] = [:]
        var documents: [String: Double] = [:]
        for source in logical?.sources ?? [] {
            documents[source.sourceId, default: 0] += Double(source.payloadBytes)
            for month in source.months ?? [] {
                months[source.sourceId, default: [:]][month.month, default: 0] += Double(month.payloadBytes)
            }
        }
        let indexed = index?.sources ?? []
        let text = indexed.reduce(0.0) { $0 + Double($1.textBytes) }
        let shared = Double(max(0, index?.lexicalBytes ?? 0))
        var searchBytes: [String: Double] = [:]
        for row in indexed {
            let share = text > 0 ? shared * Double(row.textBytes) / text : 0
            let bytes = Double(row.embeddingBytes) + Double(row.textBytes) + share
            searchBytes[row.sourceId, default: 0] += bytes
            months[row.sourceId, default: [:]][row.month, default: 0] += bytes
        }
        let managed = (retention ?? []).map(\.sourceId) + (trimJobs ?? []).map(\.sourceId)
        let ids = Set(documents.keys).union(searchBytes.keys).union(managed)
        return ids.map { id in
            StorageSourceTotal(
                id: id,
                bytes: Int64((documents[id, default: 0] + searchBytes[id, default: 0]).rounded()),
                months: (months[id] ?? [:]).filter { Self.isMonth($0.key) }.sorted { $0.key < $1.key }
                    .map { .init(month: $0.key, bytes: Int64($0.value.rounded())) }
            )
        }
        .sorted { $0.bytes == $1.bytes ? $0.id < $1.id : $0.bytes > $1.bytes }
    }

    func retentionDays(_ sourceId: String) -> Int? {
        retention?.first { $0.sourceId == sourceId }?.maxAgeDays
    }

    /// The trims under way for a source, and the last one that ended.
    func visibleTrims(_ sourceId: String) -> [TrimJob] {
        let jobs = (trimJobs ?? []).filter { $0.sourceId == sourceId }
        let ended = jobs.filter { !$0.active }.max { ($0.updatedAt ?? 0) < ($1.updatedAt ?? 0) }
        return jobs.filter(\.active) + [ended].compactMap(\.self)
    }

    /// Clean-ups under way, and the last one that ended for each kind.
    func visibleCleanups() -> [CleanupJob] {
        let jobs = cleanupJobs ?? []
        return Dictionary(grouping: jobs, by: \.target).keys.sorted().flatMap { target in
            let own = jobs.filter { $0.target == target }
            let ended = own.filter { !$0.active }.max { ($0.updatedAt ?? 0) < ($1.updatedAt ?? 0) }
            return own.filter(\.active) + [ended].compactMap(\.self)
        }
    }

    /// What can be cleaned up: the kinds this gateway stores.
    var cleanupTargets: [StorageCleanupTarget] {
        let stored = Set((physical?.stores ?? []).map(\.id))
        let found = StorageCleanupTarget.allCases.filter {
            stored.contains($0 == .brainTranscripts ? "transcripts" : $0.rawValue)
        }
        return found.isEmpty ? [.backups, .conversations] : found
    }

    /// Something the gateway is still doing, which the screen follows closely.
    var pending: Bool {
        accounting?.refreshing == true || (trimJobs ?? []).contains { $0.active || $0.cleanupPending == true }
            || (cleanupJobs ?? []).contains(where: \.active)
    }

    private static func isMonth(_ value: String) -> Bool {
        value.wholeMatch(of: #/\d{4}-(0[1-9]|1[0-2])/#) != nil
    }

    static let gigabyte = 1e9

    /// The limit typed in gigabytes, in the reader's own number format; nil when it is not a positive size.
    static func limitBytes(_ text: String, locale: Locale = .current) -> Int64? {
        let trimmed = text.trimmingCharacters(in: .whitespaces)
        guard let value = try? Double(trimmed, format: .number.locale(locale)), value.isFinite, value > 0,
              value <= 8_388_607 else { return nil }
        let bytes = Int64((value * gigabyte).rounded())
        return bytes > 0 ? bytes : nil
    }

    static func limitText(_ bytes: Int64?, locale: Locale = .current) -> String {
        bytes.map {
            (Double($0) / gigabyte).formatted(.number.precision(.fractionLength(0 ... 2)).grouping(.never).locale(locale))
        } ?? ""
    }

    static let maxRetentionDays = 36500
}
