// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Looks again, by itself, for a computer that can collect a source, for as
/// long as the page that needs one is on screen.
enum ComputerWatch {
    static let interval: Duration = .seconds(5)

    /// Ends once `isWaiting` no longer holds, or the page's task is cancelled.
    @MainActor
    static func run(
        every interval: Duration = interval,
        while isWaiting: @MainActor () -> Bool,
        look: @MainActor () async -> Void
    ) async {
        while isWaiting() {
            do { try await Task.sleep(for: interval) } catch { return }
            guard isWaiting() else { return }
            await look()
        }
    }
}
