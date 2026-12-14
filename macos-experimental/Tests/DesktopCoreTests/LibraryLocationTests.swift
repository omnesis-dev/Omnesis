// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import DesktopCore
import Foundation
import XCTest

final class LibraryLocationTests: XCTestCase {
    func testSelectionPersistsAndFailsClosedOnReplacement() throws {
        let fm = FileManager.default
        let temporary = try DesktopCanonicalPath.resolve(fm.temporaryDirectory.path)
        let home = URL(fileURLWithPath: temporary, isDirectory: true).appendingPathComponent(UUID().uuidString)
        try fm.createDirectory(at: home, withIntermediateDirectories: false)
        defer { try? fm.removeItem(at: home) }
        let original = try DesktopBackgroundManagedProfile.current(home: home)
        XCTAssertNil(try DesktopLibraryLocation.selectedParent(home: home))
        try DesktopLibraryLocation.select(parent: home, home: home)
        let selected = try DesktopBackgroundManagedProfile.current(home: home)
        let wrapper = home.appendingPathComponent("Omnesis Library")
        XCTAssertEqual(selected.configDir, wrapper.appendingPathComponent("Data").path)
        XCTAssertNotEqual(original.instance, selected.instance)
        XCTAssertThrowsError(try DesktopLibraryLocation.select(parent: home, home: home))
        try fm.moveItem(at: wrapper, to: home.appendingPathComponent("Detached"))
        XCTAssertThrowsError(try DesktopBackgroundManagedProfile.current(home: home))
        try fm.createDirectory(at: wrapper, withIntermediateDirectories: false)
        XCTAssertThrowsError(try DesktopBackgroundManagedProfile.current(home: home))
        XCTAssertFalse(fm.fileExists(atPath: selected.configDir))
    }
}
