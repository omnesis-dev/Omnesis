// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// How far a source's pass has gone through the list it is working on.
///
/// Every item the pass goes through counts — one it skips because it was
/// already sent as much as one it reads, analyses or sends — so a pass that
/// walks thousands of delivered items still moves. `total` is set when the
/// source can know cheaply how long the list is; without it the count is a
/// running one. `phase` is the source's own plain description of what it is
/// doing ("Checking your library"), shown verbatim by every client, so no
/// shared surface needs to know which source it is describing.
///
/// On the wire this is the `progress` object of a `sync.status` event:
/// `{phase, processed, total}`.
public struct SourceProgress: Equatable, Sendable {
    public let phase: String?
    public let processed: Int
    public let total: Int?

    /// A count above `total` (a library that grew while it was walked) widens
    /// the total rather than reporting more than all of it.
    public init(phase: String?, processed: Int, total: Int? = nil) {
        let processed = max(0, processed)
        self.phase = phase
        self.processed = processed
        self.total = total.map { max($0, processed) }
    }

    /// The share done, 0…1, when the total is known and not zero.
    public var fraction: Double? {
        guard let total, total > 0 else { return nil }
        return Double(processed) / Double(total)
    }

    /// True once every item of a known total has been gone through.
    var isPhaseComplete: Bool {
        total.map { processed >= $0 } ?? false
    }
}

/// Where a source reports its progress during `sync(cursor:progress:)`.
///
/// Report as often as is natural — per item is fine. The collector decides
/// what reaches the screen and the gateway, and never lets a report arrive
/// after the pass has ended.
public struct SourceProgressReporter: Sendable {
    private let sink: @Sendable (SourceProgress) async -> Void

    public init(_ sink: @escaping @Sendable (SourceProgress) async -> Void) {
        self.sink = sink
    }

    /// A reporter that keeps nothing, for a call outside a collector pass.
    public static let ignored = SourceProgressReporter { _ in }

    public func report(_ progress: SourceProgress) async {
        await sink(progress)
    }

    public func report(phase: String, processed: Int, total: Int?) async {
        await sink(SourceProgress(phase: phase, processed: processed, total: total))
    }
}

/// Decides which of a pass's progress reports are published, so a source
/// that reports per item costs at most one status event per `interval`.
///
/// A report is published at once when it starts a new phase or finishes the
/// current one, because those are the moments a reader would notice missing.
/// Anything else waits for `interval` since the last publication; the latest
/// held report is published by `flush` at the end of each page.
struct SourceProgressGate {
    let interval: TimeInterval
    private(set) var latest: SourceProgress?
    private(set) var published: SourceProgress?
    private var publishedAt: Date?

    init(interval: TimeInterval) {
        self.interval = interval
    }

    /// Record `progress`; true when it should be published now.
    mutating func admit(_ progress: SourceProgress, at now: Date) -> Bool {
        latest = progress
        guard progress != published else { return false }
        let due = published?.phase != progress.phase
            || progress.isPhaseComplete
            || publishedAt.map { now.timeIntervalSince($0) >= interval } ?? true
        guard due else { return false }
        published = progress
        publishedAt = now
        return true
    }

    /// The held report not yet published, marking it published.
    mutating func flush(at now: Date) -> SourceProgress? {
        guard let latest, latest != published else { return nil }
        published = latest
        publishedAt = now
        return latest
    }
}
