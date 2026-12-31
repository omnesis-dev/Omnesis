// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

public struct DesktopStorageSnapshot: Decodable, Sendable {
    public let pressure: Pressure
    /// What the library's files take on disk, once measured.
    public let physical: Physical?
    public let policy: Policy
    public let cleanupJobs: [CleanupJob]
    /// Older history being removed because of a source's own limit; an older library does not report it.
    public let trimJobs: [TrimJob]?
    public let retention: [Retention]
    /// What each source's documents take, once the library has measured them.
    public let logical: Logical?
    /// What each source takes in the search index, once measured.
    public let index: Index?

    public struct Physical: Decodable, Sendable {
        public let totalBytes: Int64
    }

    public struct Logical: Decodable, Sendable {
        public let sources: [Source]
        public struct Source: Decodable, Sendable {
            public let sourceId: String
            public let payloadBytes: Int64
            public let months: [Month]?
        }

        public struct Month: Decodable, Sendable {
            public let month: String?
            public let payloadBytes: Int64
            public let trimmableDocuments: Int?
        }
    }

    public struct Index: Decodable, Sendable {
        /// The keyword index's own pages, shared between sources by how much text each indexed.
        public let lexicalBytes: Int64?
        public let sources: [Source]
        public struct Source: Decodable, Sendable {
            public let sourceId: String
            public let month: String?
            public let textBytes: Int64
            public let embeddingBytes: Int64
        }
    }

    public struct Retention: Decodable, Sendable {
        public let sourceId: String
        public let maxAgeDays: Int?
    }

    public struct Pressure: Decodable, Sendable {
        public let state: String
        public let reasons: [String]?
        public let usageBytes: Int64?
        public let measuredAt: Double?
        public let volumes: [Volume]?
        public let policy: DiskPolicy?

        public struct Volume: Decodable, Sendable {
            public let totalBytes: Int64
            public let availableBytes: Int64
        }

        /// The disk rule the library keeps whatever its own limit: never fill the disk past a
        /// percentage, and always leave a minimum free.
        public struct DiskPolicy: Decodable, Sendable {
            public let maxDiskUsedPercent: Double
            public let minFreeBytes: Int64
        }

        /// A larger quota cannot lift the library computer’s free-space safeguard.
        public var nextStep: String {
            if reasons == ["quota"] { return "Raise the library limit or remove older history below." }
            if reasons?.contains("quota") == true { return "Free up disk space and check the library limit below." }
            if reasons?.contains("disk-used") == true || reasons?.contains("disk-reserve") == true {
                return "Free up space on the disk that holds your library."
            }
            return "Check free disk space and the library limit below."
        }

        public var message: String {
            switch state {
            case "blocked": "New information is paused to protect storage. Search remains available."
            case "warning": "Storage is running low. \(nextStep)"
            case "normal": "Storage has room for new information."
            default: "Storage has not been measured. Refresh before making changes."
            }
        }
    }

    public struct Policy: Decodable, Sendable {
        public let maxBytes: Int64?
    }

    public struct TrimJob: Decodable, Sendable {
        public let sourceId: String
        public let state: String
        public var active: Bool {
            state == "queued" || state == "running"
        }
    }

    /// Whether history of a source is being removed now.
    public func trims(sourceId: String) -> Bool {
        trimJobs?.contains { $0.sourceId == sourceId && $0.active } == true
    }

    /// Whether the next reading is likely to differ.
    public var moving: Bool {
        !["normal", "warning", "blocked"].contains(pressure.state) || logical == nil ||
            cleanupJobs.contains(where: \.active) || trimJobs?.contains(where: \.active) == true
    }

    public struct CleanupJob: Decodable, Sendable, Identifiable {
        public let id: String
        public let target: String
        public let state: String
        public let removed: Int
        public let protected: Int
        public let hasPendingRemoval: Bool
        public let error: String?
        public var active: Bool {
            state == "queued" || state == "running"
        }

        public var finished: Bool {
            state == "completed" && !hasPendingRemoval
        }

        /// What it removes, in the words of the choice that started it.
        public var title: String {
            switch target {
            case "backups": "Backups"
            case "conversations": "Conversations"
            case "brain-transcripts": "Background notes"
            default: "Older history"
            }
        }

        /// How far it came, whether or not it goes on.
        public var counts: String {
            let counts = "\(removed.formatted()) removed, \(protected.formatted()) kept for safety"
            return hasPendingRemoval && !active ? counts + ". Some items still have to go." : counts
        }
    }

    /// What each source takes on disk: its documents, their vectors, its indexed text, and its share
    /// of the keyword index in proportion to that text. Nil until documents have been measured.
    public func sourceBytes() -> [String: Int64]? {
        guard let logical else { return nil }
        var bytes: [String: Int64] = [:]
        for source in logical.sources {
            bytes[source.sourceId, default: 0] += max(0, source.payloadBytes)
        }
        guard let index else { return bytes }
        let indexedText = index.sources.reduce(Int64(0)) { $0 + max(0, $1.textBytes) }
        let shared = index.lexicalBytes.map { max(0, $0) } ?? 0
        for source in index.sources {
            let text = max(0, source.textBytes)
            let share = indexedText > 0 ? Int64((Double(shared) * Double(text) / Double(indexedText)).rounded()) : 0
            bytes[source.sourceId, default: 0] += max(0, source.embeddingBytes) + text + share
        }
        return bytes
    }

    /// The disk rule as one sentence, or nil before the library has reported it.
    public var diskRule: String? {
        guard let policy = pressure.policy, policy.maxDiskUsedPercent.isFinite, policy.minFreeBytes >= 0 else { return nil }
        let percent = policy.maxDiskUsedPercent.formatted(.number.precision(.fractionLength(0 ... 1)))
        let free = Self.size(policy.minFreeBytes)
        return "Omnesis pauses collection before the disk is \(percent)% full or has less than \(free) free."
    }

    /// An amount in units of 1024, which the size limit is given in, so what is used and what is allowed compare.
    public static func size(_ bytes: Int64, locale: Locale = .current) -> String {
        let units = ["B", "KiB", "MiB", "GiB", "TiB"]
        var amount = Double(max(0, bytes)), unit = 0
        while amount >= 1024, unit < units.count - 1 {
            amount /= 1024
            unit += 1
        }
        let number = amount.formatted(.number.precision(.fractionLength(0 ... (unit == 0 ? 0 : 1))).locale(locale))
        return "\(number) \(units[unit])"
    }

    public static func quotaBytes(gibibytes value: String) -> Int64? {
        guard let amount = Double(value), amount.isFinite, amount > 0, amount <= 8_388_607 else { return nil }
        let bytes = Int64(amount * 1_073_741_824)
        return bytes > 0 ? bytes : nil
    }

    public static func retentionDays(_ value: String) -> Int? {
        guard let days = Int(value), (1 ... 36500).contains(days) else { return nil }
        return days
    }

    /// Everything before the day picked goes and nothing of that day itself, whatever time the picker holds.
    public static func cleanupCutoff(_ day: Date, calendar: Calendar = .current) -> String {
        cutoff(calendar.startOfDay(for: day))
    }

    public static func cutoff(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        return formatter.string(from: date)
    }
}

extension DesktopStorageSnapshot {
    /// What takes the library's space: the largest sources each, the others together, and the rest.
    public struct Usage: Equatable, Sendable {
        public enum Kind: Equatable, Sendable {
            case source(String), otherSources, everythingElse
            /// The rest, while the library has not measured its sources.
            case unmeasured
        }

        public struct Part: Equatable, Sendable {
            public let kind: Kind
            public let bytes: Int64
        }

        /// The sources that are named; more colours could not be told apart.
        static let namedSources = 6

        public let used: Int64
        /// What the whole bar stands for. Sizes measured at different moments can add up to more than the files take.
        public let total: Int64
        public let parts: [Part]
    }

    /// Nil until the library has measured itself.
    public var usage: Usage? {
        guard let used = pressure.usageBytes ?? physical?.totalBytes else { return nil }
        let sizes = sourceBytes()
        let known = (sizes ?? [:]).filter { $0.value > 0 }.sorted { ($1.value, $0.key) < ($0.value, $1.key) }
        let measured = known.reduce(Int64(0)) { $0 + $1.value }
        let others = known.dropFirst(Usage.namedSources).reduce(Int64(0)) { $0 + $1.value }
        var parts = known.prefix(Usage.namedSources).map { Usage.Part(kind: .source($0.key), bytes: $0.value) }
        if others > 0 { parts.append(.init(kind: .otherSources, bytes: others)) }
        if used > measured { parts.append(.init(kind: sizes == nil ? .unmeasured : .everythingElse, bytes: used - measured)) }
        return Usage(used: used, total: max(used, measured), parts: parts)
    }
}

extension DesktopStorageSnapshot {
    public struct RetentionPreview: Sendable {
        public struct Point: Sendable {
            public enum Outcome: Sendable { case kept, removable, uncertain }
            public let month: String
            public let bytes: Int64
            public let outcome: Outcome
        }

        public let cutoff: Date?
        public let kept: Int64
        public let removable: Int64
        public let uncertain: Int64
        public let partialIndex: Bool
        public let points: [Point]
    }

    /// A rolling window uses elapsed days. Measurement buckets, including the month intersecting
    /// the cutoff, are UTC calendar months. No assumption about the distribution within a month.
    public func retentionPreview(sourceId: String, days: Int?, now: Date) -> RetentionPreview? {
        guard let logical else { return nil }
        if let days, !(1 ... 36500).contains(days) { return nil }
        let cutoff = days.map { now.addingTimeInterval(-Double($0) * 86400) }
        let cutoffMonth = cutoff.map { String(Self.cutoff($0).prefix(7)) }
        let today = String(Self.cutoff(now).prefix(7))
        var monthly: [String: Double] = [:]
        var protected = Set<String>()
        var uncertain = 0.0
        let documents = logical.sources.filter { $0.sourceId == sourceId }
        guard !documents.isEmpty else { return nil }
        for source in documents {
            guard let months = source.months, !months.isEmpty || source.payloadBytes == 0 else { return nil }
            var measured = 0.0
            for bucket in months {
                guard bucket.payloadBytes >= 0 else { return nil }
                let key = bucket.month ?? ""
                measured += Double(bucket.payloadBytes)
                monthly[key, default: 0] += Double(bucket.payloadBytes)
                if bucket.trimmableDocuments == 0 { protected.insert(key) }
            }
            guard measured == Double(source.payloadBytes) else { return nil }
        }
        // Allocate shared keyword-index pages across the entire library as the portal does.
        let indexed = index?.sources ?? []
        let text = indexed.reduce(0.0) { $0 + Double(max(0, $1.textBytes)) }
        let lexical = index?.lexicalBytes ?? -1
        for row in indexed where row.sourceId == sourceId {
            let bytes = Double(max(0, row.textBytes))
            let share = text > 0 ? Double(max(0, lexical)) * bytes / text : 0
            monthly[row.month ?? "", default: 0] += bytes + Double(max(0, row.embeddingBytes)) + share
        }

        var kept = 0.0, removable = 0.0
        var points: [RetentionPreview.Point] = []
        guard monthly.values.reduce(0, +) < Double(Int64.max) else { return nil }
        for month in monthly.keys.sorted() {
            let amount = monthly[month] ?? 0
            let dated = month <= today && month.range(of: #"^[0-9]{4}-(0[1-9]|1[0-2])$"#, options: .regularExpression) != nil
            let outcome: RetentionPreview.Point.Outcome
            if let cutoffMonth, !protected.contains(month), !dated || month == cutoffMonth {
                uncertain += amount
                outcome = .uncertain
            } else if let cutoffMonth, !protected.contains(month), month < cutoffMonth {
                removable += amount
                outcome = .removable
            } else {
                kept += amount
                outcome = .kept
            }
            if dated { points.append(.init(month: month, bytes: Int64(amount.rounded()), outcome: outcome)) }
        }
        return RetentionPreview(
            cutoff: cutoff, kept: Int64(kept.rounded()), removable: Int64(removable.rounded()),
            uncertain: Int64(uncertain.rounded()), partialIndex: lexical < 0, points: points
        )
    }
}
