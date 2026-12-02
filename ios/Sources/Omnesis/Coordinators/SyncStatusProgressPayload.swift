// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The `progress` object of a `sync.status` event, derived from the lifecycle
/// event the phone is publishing.
///
/// Two things share the object. `phase`, `processed` and `total` say how far
/// the cycle got (`SourceProgress`); a live sync reports them as it goes,
/// `phase` and `total` only when the source knows them. `coverage` plus
/// `detail` is the claim a cycle makes about the history behind it, and only
/// a cycle with something to say carries one — a source that kept everything
/// it captured sends neither key, because a coverage line on a healthy source
/// reads as a warning about nothing.
///
/// The object is omitted entirely when neither applies, which is what a
/// `started` or `error` event sends.
///
/// Lives apart from `AdminCoordinator` because that type is compiled only
/// where UIKit is, and the mapping from a lifecycle event to the bytes the
/// gateway reads is worth checking without a simulator.
func syncStatusProgressPayload(
    for event: CollectorCore.Lifecycle,
    progress: SourceProgress?
)
    -> [String: JSONValue]? {
    var payload: [String: JSONValue] = [:]
    if let progress {
        payload["processed"] = .int(Int64(progress.processed))
        if let total = progress.total { payload["total"] = .int(Int64(total)) }
        if let phase = progress.phase { payload["phase"] = .string(phase) }
    }
    if case .completed(_, _, _, _, let claim) = event, let claim {
        payload["coverage"] = .string(claim.coverage.rawValue)
        payload["detail"] = .string(claim.detail)
    }
    return payload.isEmpty ? nil : payload
}

/// The progress a lifecycle event reports: the pass's own while it runs, the
/// items it queued once it completes, none for any other event.
func syncStatusProgress(of event: CollectorCore.Lifecycle) -> SourceProgress? {
    switch event {
    case .progress(_, _, let progress): progress
    case .completed(_, _, let records, _, _): SourceProgress(phase: nil, processed: records)
    case .started, .error, .idle, .sourceRejected: nil
    }
}
