// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit

/// The hosted test bundle's principal class: XCTest creates it on the main thread before the first test runs.
///
/// Every SwiftUI confirmation dialog and alert is an `NSAlert`, and `NSAlert`'s nib loads its image view's
/// picture with `NSImage(named: NSImage.applicationIconName)`. When no image is registered under that name,
/// AppKit asks IconServices to render the app bundle's icon over a synchronous XPC call on the main thread.
/// Where the system cannot render icons (the hosted Intel runner's display) that call does not return for
/// minutes, so the first dialog in each test process stalls until XCTest's allowance kills the process.
///
/// Registering the icon decoded from the bundle's own file under that name makes AppKit find it in its
/// named-image table before it consults the system. The picture is the same either way; only where it is
/// read from differs. Setting `NSApp.applicationIconImage` alone does not register the name.
@objc(DesktopTestHostSetup)
final class DesktopTestHostSetup: NSObject {
    /// The image registered as the application icon, or nil when the bundle has no icon file or the name was
    /// already taken. The test bundle checks it so a setup that stops working fails by name, not by a stall.
    @MainActor private(set) static var registeredApplicationIcon: NSImage?

    override init() {
        super.init()
        MainActor.assumeIsolated {
            guard let url = Bundle.main.url(forResource: "AppIcon", withExtension: "icns"),
                  let icon = NSImage(contentsOf: url) else { return }
            if icon.setName(NSImage.applicationIconName) { Self.registeredApplicationIcon = icon }
            NSApp.applicationIconImage = icon
        }
    }
}
