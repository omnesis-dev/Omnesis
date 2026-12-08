// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit

/// The hosted test bundle's principal class: XCTest creates it on the main thread before the first test runs.
///
/// It gives the host app the icon compiled into its own bundle, decoded from the file. Without one, AppKit asks
/// the system to draw the app's icon the first time a sheet or alert shows it, and where the system cannot render
/// icons (the hosted Intel runner's display) that request stalls the main thread for minutes. The picture is the
/// same either way; only where it is read from differs.
@objc(DesktopTestHostSetup)
final class DesktopTestHostSetup: NSObject {
    override init() {
        super.init()
        MainActor.assumeIsolated {
            guard let url = Bundle.main.url(forResource: "AppIcon", withExtension: "icns"),
                  let icon = NSImage(contentsOf: url) else { return }
            NSApp.applicationIconImage = icon
        }
    }
}
