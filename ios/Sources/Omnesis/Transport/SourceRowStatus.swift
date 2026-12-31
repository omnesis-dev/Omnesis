// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The one line a source has in a list: what is wrong when something is, else how it is doing, and how much of it can be
/// searched while that is not all of it. The source's own page has the rest.
struct SourceRowStatus: Equatable {
    let text: String
    /// Set when the line is a notice; its severity gives the colour, and the state does otherwise.
    var noticeSeverity: SourceNotice.Severity?

    /// The states that say it all: what is wrong with the source, or that it is meant to stand still.
    private static let namedStates: Set<String> = [
        "error", "needs-auth", "auth-expiring", "stale", "rate-limited", "paused", "historical",
    ]

    /// `state` is the source's own ("paused" and "historical" included), and `ago` how long ago it last synced.
    /// `needsReconnecting` when a device that reads it has to be paired again, which is then the thing to say.
    init(state: String, ago: String?, notices: [SourceNotice], percentIndexed: Double?, needsReconnecting: Bool = false) {
        let line: String
        if needsReconnecting {
            line = AddSourceCopy.needsReconnecting
            noticeSeverity = .warning
        } else if Self.namedStates.contains(state) {
            line = SourceDetailCopy.state(state)
        } else if let worst = sortedBySeverity(notices).first, worst.severity >= .warning {
            line = worst.title
            noticeSeverity = worst.severity
        } else {
            line = SourceDetailCopy.status(state, ago: ago)
        }
        text = percentIndexed.flatMap { $0 < 100 ? "\(line) · \(SourceDetailCopy.searchable(Int($0)))" : nil } ?? line
    }
}
