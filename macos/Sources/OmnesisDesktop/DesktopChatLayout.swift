// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Budgets columns inside the existing detail viewport rather than enlarging its window.
struct DesktopChatLayout: Equatable {
    static let historyWidth: CGFloat = 190
    static let separatorWidth: CGFloat = 1
    static let minimumReadingWidth: CGFloat = 320
    static let preferredReadingWidth: CGFloat = 400
    static let minimumSourcesWidth: CGFloat = 260
    static let maximumSourcesWidth: CGFloat = 320
    /// The width from which cited sources dock beside the conversation by themselves, as the portal's do: its
    /// 1100-pixel breakpoint less its 260-pixel sidebar.
    static let dockingWidth: CGFloat = 840
    static let minimumDockedSourcesWidth: CGFloat = 360
    static let maximumDockedSourcesWidth: CGFloat = 440

    let readingWidth: CGFloat
    let sourcesWidth: CGFloat
    let showsHistory: Bool
    /// Whether the sources stand beside the conversation because it cites something and there is room, rather
    /// than because the person opened them. Docked sources have no close button, as on the portal.
    let docked: Bool
    var showsSources: Bool {
        sourcesWidth > 0
    }

    var showsReading: Bool {
        readingWidth > 0
    }

    init(width: CGFloat, historyRequested: Bool, sourcesRequested: Bool, cited: Bool = false) {
        let available = width.isFinite ? max(0, width) : 0
        let historyBudget = Self.historyWidth + Self.separatorWidth
        // Conversation history the person asked for keeps its place; sources dock only in the room left beside it.
        let dockingRoom = available - (historyRequested ? historyBudget : 0)
        if cited, dockingRoom >= Self.dockingWidth {
            docked = true
            showsHistory = historyRequested
            let remaining = dockingRoom - Self.separatorWidth
            sourcesWidth = min(
                Self.maximumDockedSourcesWidth,
                max(Self.minimumDockedSourcesWidth, remaining - Self.preferredReadingWidth)
            )
            readingWidth = remaining - sourcesWidth
            return
        }
        docked = false
        if sourcesRequested {
            let minimum = Self.minimumReadingWidth + Self.minimumSourcesWidth + Self.separatorWidth
            guard available >= minimum else {
                // Keep the conversation mounted but inaccessible until sources close.
                readingWidth = 0
                sourcesWidth = available
                showsHistory = false
                return
            }
            showsHistory = historyRequested && available >= historyBudget + Self.preferredReadingWidth + Self.minimumSourcesWidth + Self
                .separatorWidth
            let remaining = available - (showsHistory ? historyBudget : 0) - Self.separatorWidth
            sourcesWidth = min(Self.maximumSourcesWidth, max(Self.minimumSourcesWidth, remaining - Self.preferredReadingWidth))
            readingWidth = remaining - sourcesWidth
        } else {
            sourcesWidth = 0
            showsHistory = historyRequested && available >= Self.historyWidth + Self.separatorWidth + Self.minimumReadingWidth
            readingWidth = available - (showsHistory ? Self.historyWidth + Self.separatorWidth : 0)
        }
    }
}
