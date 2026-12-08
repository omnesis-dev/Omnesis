// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// A change an agent asked for to what its watch does when it fires, opened
/// by the app over whatever the owner was doing.
///
/// It is the watch's own page, which opens on the change: deciding it there
/// keeps one place where a change is read and decided, whichever way the owner
/// reached it. Its own stack and Close button, like the other decisions the
/// app opens on its own.
@available(iOS 17.0, *)
struct WatchInstructionChangeSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    let watchId: String
    @State private var watch: WatchRecord?

    var body: some View {
        NavigationStack {
            WatchDetailView(
                watchId: watchId,
                name: watch.map(watchDisplayTitle) ?? String(localized: "Watch"),
                watch: watch,
                firingSeq: nil
            )
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { dismiss() }
                }
            }
        }
        .task {
            watch = try? await store.watches?.listWatches().first { $0.id == watchId }
        }
    }
}
#endif
