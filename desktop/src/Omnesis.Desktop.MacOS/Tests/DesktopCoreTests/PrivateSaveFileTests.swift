// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import DesktopCore
import XCTest

final class PrivateSaveFileTests: XCTestCase {
    private func directory() throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("omnesis-save-fixture-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: url) }
        return url
    }

    func testSuccessfulSaveIsOwnerReadableAndPersistsAfterRelease() throws {
        let url = try directory().appendingPathComponent("fixture.tar")
        let file = try PrivateSaveFile(url: url)
        try file.append(Data("fictional archive".utf8))
        try file.finish()
        file.discard()
        XCTAssertEqual(try Data(contentsOf: url), Data("fictional archive".utf8))
        let mode = try XCTUnwrap(FileManager.default.attributesOfItem(atPath: url.path)[.posixPermissions] as? NSNumber)
        XCTAssertEqual(mode.intValue & 0o777, 0o600)
    }

    func testFailureRemovesOwnPartialButNeverExistingDestination() throws {
        let url = try directory().appendingPathComponent("fixture.tar")
        let file = try PrivateSaveFile(url: url)
        try file.append(Data("partial".utf8))
        XCTAssertThrowsError(try PrivateSaveFile(url: url))
        file.discard()
        XCTAssertFalse(FileManager.default.fileExists(atPath: url.path))
    }

    func testAFailedSaveSaysWhatStoppedIt() throws {
        func shown(_ url: URL) -> String {
            do {
                let file = try PrivateSaveFile(url: url)
                file.discard()
                return "saved"
            } catch { return DesktopSaveProblem.sentence(error) }
        }
        let root = try directory()
        let gone = root.appendingPathComponent("removed-disk/fixture.tar")
        XCTAssertEqual(shown(gone), "The copy wasn’t saved. That place isn’t there any more. Its disk may have been disconnected.")
        let taken = root.appendingPathComponent("taken.tar")
        try Data("keep".utf8).write(to: taken)
        XCTAssertEqual(shown(taken), "The copy wasn’t saved. A file with that name is already there. Choose another name.")
        let locked = root.appendingPathComponent("locked")
        try FileManager.default.createDirectory(at: locked, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o500])
        XCTAssertEqual(
            shown(locked.appendingPathComponent("fixture.tar")), "The copy wasn’t saved. Omnesis isn’t allowed to write to that place."
        )

        let full = "The copy wasn’t saved. There isn’t enough free space there."
        XCTAssertEqual(DesktopSaveProblem.sentence(POSIXError(.ENOSPC)), full)
        XCTAssertEqual(DesktopSaveProblem.sentence(CocoaError(.fileWriteOutOfSpace)), full)
        let wrapped = CocoaError(.fileWriteUnknown, userInfo: [NSUnderlyingErrorKey: POSIXError(.ENOSPC) as NSError])
        XCTAssertEqual(DesktopSaveProblem.sentence(wrapped), full)
        let lost = URLError(.networkConnectionLost, userInfo: [NSUnderlyingErrorKey: POSIXError(.ENOENT) as NSError])
        XCTAssertEqual(DesktopSaveProblem.sentence(lost), "The copy wasn’t saved. Try again.")
    }

    func testReplacingPartialDoesNotAuthorizeDeletingReplacement() throws {
        let url = try directory().appendingPathComponent("fixture.tar")
        let file = try PrivateSaveFile(url: url)
        try file.append(Data("partial".utf8))
        try FileManager.default.removeItem(at: url)
        try Data("replacement".utf8).write(to: url)
        file.discard()
        XCTAssertEqual(try Data(contentsOf: url), Data("replacement".utf8))
    }

    func testRemovedDestinationCannotFinishAsASuccessfulSave() throws {
        let url = try directory().appendingPathComponent("fixture.tar")
        let file = try PrivateSaveFile(url: url)
        try file.append(Data("fictional archive".utf8))
        try FileManager.default.removeItem(at: url)
        XCTAssertThrowsError(try file.finish())
        file.discard()
        XCTAssertFalse(FileManager.default.fileExists(atPath: url.path))
    }

    func testReplacedDestinationCannotFinishOrRemoveTheReplacement() throws {
        let url = try directory().appendingPathComponent("fixture.tar")
        let file = try PrivateSaveFile(url: url)
        try file.append(Data("fictional archive".utf8))
        try FileManager.default.removeItem(at: url)
        let replacement = Data("keep this replacement".utf8)
        try replacement.write(to: url)
        XCTAssertThrowsError(try file.finish())
        file.discard()
        XCTAssertEqual(try Data(contentsOf: url), replacement)
    }

    func testSymlinkReplacementCannotFinishOrChangeTheTarget() throws {
        let root = try directory()
        let url = root.appendingPathComponent("fixture.tar")
        let target = root.appendingPathComponent("keep.txt")
        let original = Data("keep this target".utf8)
        try original.write(to: target)
        let file = try PrivateSaveFile(url: url)
        try file.append(Data("fictional archive".utf8))
        try FileManager.default.removeItem(at: url)
        try FileManager.default.createSymbolicLink(at: url, withDestinationURL: target)
        XCTAssertThrowsError(try file.finish())
        file.discard()
        XCTAssertEqual(try FileManager.default.destinationOfSymbolicLink(atPath: url.path), target.path)
        XCTAssertEqual(try Data(contentsOf: target), original)
    }

    func testSymlinkDestinationIsRefusedWithoutChangingTarget() throws {
        let root = try directory()
        let target = root.appendingPathComponent("existing.txt")
        let link = root.appendingPathComponent("fixture.tar")
        try Data("keep".utf8).write(to: target)
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: target)
        XCTAssertThrowsError(try PrivateSaveFile(url: link))
        XCTAssertEqual(try Data(contentsOf: target), Data("keep".utf8))
    }
}
