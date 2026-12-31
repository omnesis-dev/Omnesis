// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
@testable import OmnesisDesktop
import SwiftUI
import XCTest

@MainActor
final class DesktopTransparencyTests: XCTestCase {
    func testAWindowFollowsTheMacsReduceTransparencySettingUnlessAPictureChoosesIt() {
        let system = NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency
        XCTAssertEqual(reduced { TransparencyProbe(read: $0) }, system)
        for chosen in [true, false] {
            XCTAssertEqual(reduced { TransparencyProbe(read: $0).environment(\.desktopReduceTransparency, chosen) }, chosen)
        }
    }

    /// What a view in a window reads.
    private func reduced(_ view: (@escaping (Bool) -> Void) -> some View) -> Bool? {
        var value: Bool?
        let hosting = NSHostingView(rootView: view { value = $0 })
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 40, height: 40), styleMask: .borderless, backing: .buffered, defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = hosting
        hosting.layoutSubtreeIfNeeded()
        window.close()
        return value
    }
}

private struct TransparencyProbe: View {
    let read: (Bool) -> Void
    @Environment(\.desktopReduceTransparency) private var reduceTransparency

    var body: some View {
        let _ = read(reduceTransparency)
        Color.clear
    }
}
