// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// What one pass learnt about how current it leaves its source.
struct SourceFrontierPass: Equatable {
    /// When the pass asked the source for its first page; nil when it never did.
    private(set) var readStartedAt: Date?
    /// The source answered its last page and had nothing left to read.
    private(set) var readToEnd = false
    private(set) var unread = false
    private(set) var gaps: [String] = []

    mutating func beginReading(at date: Date) {
        if readStartedAt == nil { readStartedAt = date }
    }

    mutating func finishPage(_ result: SyncResult) {
        switch result.reading {
        case .whole: break
        case .partial(let gap): if !gaps.contains(gap) { gaps.append(gap) }
        case .unread: unread = true
        }
        readToEnd = !result.hasMore
    }
}

/// Tells the gateway, after a pass has delivered what it read, how current
/// this phone leaves a source. Nothing depends on the answer: a report that
/// fails is dropped, and the next pass sends a fresh one.
actor SourceFrontierReporter {
    /// iOS decides when a source gets to run. A day without a pass is normal.
    static let normalDelayMs = 24 * 60 * 60 * 1000
    /// The longest a pass waits for a report to be taken.
    static let timeout: TimeInterval = 10
    private static let maxGapLength = 200
    /// The gap left by data the phone stopped sending because the gateway kept refusing it.
    static let undeliveredGap = "Data this phone could not deliver"

    private let gateway: GatewayClient
    /// Set once the gateway answers that it takes no reports.
    private var unsupported = false

    init(gateway: GatewayClient) {
        self.gateway = gateway
    }

    /// `queued` is what still waits on the phone for this source. With
    /// anything queued the report only says so; otherwise it moves the
    /// source's date, which takes a pass that read to the end. What was set
    /// aside is named as a gap until the owner discards it or it expires.
    func report(
        _ pass: SourceFrontierPass,
        sourceId: String,
        queued: OfflineBuffer.SourceBacklog,
        budget: SyncBudget
    ) async {
        guard !unsupported, let readStartedAt = pass.readStartedAt, !pass.unread else { return }
        guard !queued.isEmpty || pass.readToEnd else { return }
        guard budget.allows(1) else { return }
        let gaps = pass.gaps + (queued.hasSetAside ? [Self.undeliveredGap] : [])
        let report = SourceFrontierReport(
            readStartedAt: Self.timestamp(readStartedAt),
            sentAt: Self.timestamp(Date()),
            gaps: gaps.isEmpty ? nil : gaps.map { String($0.prefix(Self.maxGapLength)) },
            normalDelayMs: Self.normalDelayMs,
            queued: queued.isEmpty ? nil : .init(count: queued.count, oldestAt: queued.oldestAt.map(Self.timestamp))
        )
        let timeout = min(Self.timeout, budget.remaining() - SyncBudget.safetyMargin)
        guard let taken = try? await gateway.reportFrontier(report, sourceId: sourceId, timeout: timeout) else { return }
        unsupported = !taken
    }

    private static func timestamp(_ date: Date) -> String {
        date.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true, timeZone: .gmt))
    }
}
