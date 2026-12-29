// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import UniformTypeIdentifiers
import XCTest
@testable import OmnesisDesktop

@MainActor
final class DesktopSystemIconsTests: XCTestCase {
    /// Asking for an icon returns at once, before the system has drawn it, wherever the system can or cannot.
    func testAskingForAnIconNeverWaitsForTheSystem() throws {
        let icons = DesktopSystemIcons()
        let type = try XCTUnwrap(UTType(filenameExtension: "csv"))
        let started = ContinuousClock.now
        XCTAssertNil(icons.image(.fileType(type)))
        XCTAssertNil(icons.png(.fileType(type)))
        XCTAssertLessThan(started.duration(to: .now), .milliseconds(250))
    }

    /// The icon arrives later at its declared size, and every later read is the same rendered image.
    ///
    /// Skipped only where the CI job declares the display unable to render system icons (the hosted Intel runner),
    /// where a request stalls for minutes and then fails; the test above still runs there.
    func testTheRenderedIconArrivesAtItsDeclaredSize() async throws {
        try XCTSkipIf(
            ProcessInfo.processInfo.environment["OMNESIS_SYSTEM_ICONS"] == "unavailable",
            "This runner's display cannot render system icons"
        )
        let icons = DesktopSystemIcons()
        let subject = DesktopSystemIcons.Subject.fileType(.pdf)
        XCTAssertNil(icons.image(subject))
        let deadline = ContinuousClock.now + .seconds(30)
        while icons.image(subject) == nil, ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(25))
        }
        let image = try XCTUnwrap(icons.image(subject), "The system did not draw the PDF icon within 30 seconds")
        XCTAssertEqual(image.size, NSSize(width: DesktopSystemIcons.points, height: DesktopSystemIcons.points))
        XCTAssertTrue(icons.image(subject) === image)
        let png = try XCTUnwrap(icons.png(subject))
        let bitmap = try XCTUnwrap(NSBitmapImageRep(data: png))
        XCTAssertEqual(bitmap.pixelsWide, Int(DesktopSystemIcons.points * 2))
        XCTAssertEqual(bitmap.pixelsHigh, Int(DesktopSystemIcons.points * 2))
        for (x, y) in [(0.35, 0.25), (0.65, 0.25), (0.35, 0.75), (0.65, 0.75)] {
            let color = try XCTUnwrap(bitmap.colorAt(x: Int(x * Double(bitmap.pixelsWide)), y: Int(y * Double(bitmap.pixelsHigh))))
            XCTAssertGreaterThan(color.alphaComponent, 0.5, "The page fills the picture, so \(x), \(y) is part of it")
        }
    }
}
