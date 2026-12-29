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

    func testALibraryIsLeftOnlyWhileItsDiskIsGone() throws {
        let fm = FileManager.default
        let temporary = try DesktopCanonicalPath.resolve(fm.temporaryDirectory.path)
        let home = URL(fileURLWithPath: temporary, isDirectory: true).appendingPathComponent(UUID().uuidString)
        try fm.createDirectory(at: home, withIntermediateDirectories: false)
        defer { try? fm.removeItem(at: home) }
        XCTAssertNil(DesktopLibraryLocation.missing(home: home))
        try DesktopLibraryLocation.select(parent: home, home: home)
        let wrapper = home.appendingPathComponent("Omnesis Library")
        let detached = home.appendingPathComponent("Detached")
        XCTAssertNil(DesktopLibraryLocation.missing(home: home))
        XCTAssertThrowsError(try DesktopLibraryLocation.leaveMissing(home: home)) {
            XCTAssertEqual($0.localizedDescription, "Omnesis can reach your library again, so nothing was changed.")
        }
        try fm.moveItem(at: wrapper, to: detached)
        XCTAssertEqual(DesktopLibraryLocation.missing(home: home)?.path, wrapper.path)
        try DesktopLibraryLocation.leaveMissing(home: home)
        XCTAssertNil(DesktopLibraryLocation.missing(home: home))
        XCTAssertNil(try DesktopLibraryLocation.selectedParent(home: home))
        XCTAssertTrue(DesktopLibraryLocation.canSelect(home: home))
        XCTAssertTrue(fm.fileExists(atPath: detached.appendingPathComponent("identity.json").path))
        let kept = try fm.contentsOfDirectory(atPath: home.appendingPathComponent("Library/Application Support").path)
        XCTAssertEqual(kept.count, 1)
        XCTAssertTrue(kept[0].hasPrefix("Omnesis Desktop.missing-"))
    }

    func testALibraryThatIsAwayIsWaitedForUntilItsDiskIsBack() async throws {
        let fm = FileManager.default
        let temporary = try DesktopCanonicalPath.resolve(fm.temporaryDirectory.path)
        let home = URL(fileURLWithPath: temporary, isDirectory: true).appendingPathComponent(UUID().uuidString)
        try fm.createDirectory(at: home, withIntermediateDirectories: false)
        defer { try? fm.removeItem(at: home) }
        try await DesktopLibraryLocation.waitWhileMissing(home: home)
        try DesktopLibraryLocation.select(parent: home, home: home)
        let wrapper = home.appendingPathComponent("Omnesis Library")
        let detached = home.appendingPathComponent("Detached")
        try fm.moveItem(at: wrapper, to: detached)

        let stopped = Task { try await DesktopLibraryLocation.waitWhileMissing(home: home, checking: .milliseconds(5)) }
        stopped.cancel()
        do {
            try await stopped.value
            XCTFail("The wait ended while the library was away")
        } catch { XCTAssertTrue(error is CancellationError) }

        let waiting = Task {
            try await DesktopLibraryLocation.waitWhileMissing(home: home, checking: .milliseconds(5))
            return try DesktopLibraryLocation.selectedParent(home: home)
        }
        try fm.moveItem(at: detached, to: wrapper)
        let found = try await waiting.value
        XCTAssertEqual(found?.path, home.path)
    }

    func testAFolderReachedThroughALinkIsTheOneItLeadsTo() throws {
        let fm = FileManager.default
        let temporary = try DesktopCanonicalPath.resolve(fm.temporaryDirectory.path)
        let home = URL(fileURLWithPath: temporary, isDirectory: true).appendingPathComponent(UUID().uuidString)
        let folder = home.appendingPathComponent("Folder", isDirectory: true)
        try fm.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: home) }
        let link = home.appendingPathComponent("Link")
        try fm.createSymbolicLink(at: link, withDestinationURL: folder)
        let resolved = try DesktopLibraryLocation.resolveParent(link)
        XCTAssertEqual(resolved.path, folder.path)
        XCTAssertEqual(try DesktopLibraryLocation.resolveParent(folder).path, folder.path)
        try DesktopLibraryLocation.select(parent: resolved, home: home)
        XCTAssertEqual(try DesktopLibraryLocation.selectedParent(home: home)?.path, folder.path)
        try fm.removeItem(at: link)
        XCTAssertThrowsError(try DesktopLibraryLocation.resolveParent(link))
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
