// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

public struct DesktopStorageSnapshot: Decodable, Sendable {
    public let pressure: Pressure
    public let policy: Policy
    public let cleanupJobs: [CleanupJob]
    public let retention: [Retention]
    /// What each source's documents take, once the library has measured them.
    public let logical: Logical?
    /// What each source takes in the search index, once measured.
    public let index: Index?

    public struct Logical: Decodable, Sendable {
        public let sources: [Source]
        public struct Source: Decodable, Sendable {
            public let sourceId: String
            public let payloadBytes: Int64
        }
    }

    public struct Index: Decodable, Sendable {
        /// The keyword index's own pages, shared between sources by how much text each indexed.
        public let lexicalBytes: Int64?
        public let sources: [Source]
        public struct Source: Decodable, Sendable {
            public let sourceId: String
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

        public var outcome: String {
            if active { return "Removing history… \(removed) removed, \(protected) kept for safety." }
            if hasPendingRemoval { return "Cleanup needs attention. Some removal work remains. \(removed) removed so far." }
            switch state {
            case "completed": return "Cleanup complete. \(removed) removed, \(protected) kept for safety."
            case "cancelled": return "Cleanup cancelled. \(removed) already removed; these cannot be restored."
            default: return "Cleanup failed. \(removed) removed before it stopped."
            }
        }
    }

    /// What each source takes on disk: its documents, their vectors, its indexed text, and its share
    /// of the keyword index in proportion to that text. Nil until documents have been measured.
    public func sourceBytes() -> [String: Int64]? {
        guard let logical else { return nil }
        var bytes: [String: Int64] = [:]
        for source in logical.sources { bytes[source.sourceId, default: 0] += max(0, source.payloadBytes) }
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
        let free = ByteCountFormatter.string(fromByteCount: policy.minFreeBytes, countStyle: .file)
        return "Omnesis pauses collection before the disk is \(percent)% full or has less than \(free) free."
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

    public static func cutoff(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        return formatter.string(from: date)
    }
}
