// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import SwiftUI

/// The iPhone and Mac hosts both bundle the same template atlas. Start at the
/// dots for each new wait so short waits never jump straight into the curl.
public struct AgentSwing: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @State private var start = Date()
    private let size: CGFloat
    private let color: Color

    public init(size: CGFloat, color: Color) {
        self.size = size
        self.color = color
    }

    public var body: some View {
        if reduceMotion || scenePhase != .active {
            sprite(96)
        } else {
            TimelineView(.periodic(from: start, by: 1 / 25)) { tick in
                sprite(Self.frameIndex(elapsed: tick.date.timeIntervalSince(start)))
            }
        }
    }

    static func frameIndex(elapsed: TimeInterval) -> Int {
        Int((max(0, elapsed) * 25).rounded()) % 125
    }

    /// Center the requested tile in a fixed square, independent of text direction.
    /// Never interpolate across neighboring tiles when a parent animates.
    func sprite(_ index: Int) -> some View {
        Image(decorative: "omnesis-swing", bundle: .main)
            .renderingMode(.template)
            .resizable()
            .foregroundStyle(color)
            .frame(width: size * 10, height: size * 13)
            .offset(x: (4.5 - CGFloat(index % 10)) * size, y: (6 - CGFloat(index / 10)) * size)
            .frame(width: size, height: size)
            .clipped()
            .transaction { $0.animation = nil }
    }
}

#if DEBUG && canImport(UIKit)
#Preview("Swing — light") {
    AgentSwing(size: 24, color: Theme.brandLogo)
        .padding()
        .background(Theme.bgPrimary)
        .preferredColorScheme(.light)
}

#Preview("Swing — dark, static") {
    AgentSwing(size: 24, color: Theme.brandLogo)
        .sprite(96)
        .padding()
        .background(Theme.bgPrimary)
        .preferredColorScheme(.dark)
}
#endif
