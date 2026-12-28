// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import DesktopCore
import Foundation
import XCTest

final class LibraryLocationTests: XCTestCase {
    func testErasedDefaultProfileStaysPinnedToItsGeneration() throws {
        let fm = FileManager.default
        let temporary = try DesktopCanonicalPath.resolve(fm.temporaryDirectory.path)
        let home = URL(fileURLWithPath: temporary, isDirectory: true).appendingPathComponent(UUID().uuidString)
        try fm.createDirectory(at: home, withIntermediateDirectories: false)
        defer { try? fm.removeItem(at: home) }
        XCTAssertTrue(DesktopLibraryLocation.canSelect(home: home))
        let profile = try DesktopBackgroundManagedProfile.current(home: home)
        let control = URL(fileURLWithPath: profile.configDir + ".bootstrap")
        try fm.createDirectory(at: control, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let receipt = control.appendingPathComponent("retirement.json")
        func write(_ phase: String, instance: String) throws {
            let data = try JSONSerialization.data(withJSONObject: [
                "version": 1, "owner": "omnesis-desktop", "instance": instance, "secretService": profile.secretService,
                "mode": "erase-data", "phase": phase,
            ])
            try data.write(to: receipt)
            try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: receipt.path)
        }
        try write("keyCleanupPending", instance: profile.instance)
        XCTAssertFalse(try profile.completedErase())
        try write("complete", instance: "other")
        XCTAssertFalse(try profile.completedErase())
        try write("complete", instance: profile.instance)
        XCTAssertTrue(try profile.completedErase())
        try Data("{}".utf8).write(to: control.appendingPathComponent("generation.json"))
        XCTAssertFalse(DesktopLibraryLocation.canSelect(home: home))
        XCTAssertThrowsError(try DesktopLibraryLocation.select(parent: home, home: home))
        try fm.createDirectory(at: URL(fileURLWithPath: profile.configDir), withIntermediateDirectories: false)
        XCTAssertFalse(try profile.completedErase())
    }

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
