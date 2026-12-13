// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Whether the background helper admits new daemon launches and control requests.
///
/// A shutdown freezes admission while it drains the owners it stops. When that shutdown cannot be
/// confirmed in time and termination is refused, the helper keeps running, so admission reopens
/// once every owner the shutdown stopped has physically exited; otherwise every later request
/// would be refused for the rest of the helper's life. Retirement and handing ownership to another
/// helper freeze admission for good: that helper only ever leaves.
@MainActor
public final class DesktopBackgroundAdmission {
    public enum Freeze: Equatable, Sendable {
        /// Reopens after a refused shutdown.
        case shutdown
        /// Never reopens.
        case permanent
    }

    public private(set) var isOpen = true
    /// Changes on every freeze, so a reopen planned before a later freeze never undoes it.
    public private(set) var generation = 0
    private var permanent = false

    public init() {}

    public func freeze(_ kind: Freeze) {
        isOpen = false
        if kind == .permanent { permanent = true }
        generation += 1
    }

    /// Waits for `settled`, the physical exit of every drained owner, then reopens admission unless
    /// a permanent freeze or another freeze happened since `generation` was read.
    public func reopen(after generation: Int, settled: () async -> Void) async -> Bool {
        guard canReopen(generation) else { return false }
        await settled()
        guard canReopen(generation) else { return false }
        isOpen = true
        return true
    }

    private func canReopen(_ expected: Int) -> Bool {
        !isOpen && !permanent && expected == generation
    }
}
