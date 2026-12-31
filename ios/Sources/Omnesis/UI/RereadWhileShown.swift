// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Reads what a page shows again while it stays on screen, so a decision made in another of the
/// owner's apps is seen here. The page's own first read is not this one's business.
@available(iOS 17.0, *)
private struct RereadWhileShown: ViewModifier {
    let pause: Duration
    let enabled: Bool
    let read: @MainActor () async -> Void

    @Environment(\.scenePhase) private var scenePhase
    /// The app went to the background since the last read.
    @State private var wasAway = false

    func body(content: Content) -> some View {
        content.task(id: enabled && scenePhase == .active) {
            if scenePhase == .background { wasAway = true }
            guard enabled, scenePhase == .active else { return }
            if wasAway {
                wasAway = false
                await read()
            }
            while !Task.isCancelled {
                try? await Task.sleep(for: pause)
                if !Task.isCancelled { await read() }
            }
        }
    }
}

@available(iOS 17.0, *)
extension View {
    /// Runs `read` every `pause` while this view is shown, the app is active and `enabled` holds.
    func rereadsWhileShown(
        every pause: Duration = .seconds(10),
        enabled: Bool = true,
        _ read: @escaping @MainActor () async -> Void
    )
        -> some View {
        modifier(RereadWhileShown(pause: pause, enabled: enabled, read: read))
    }
}
#endif
