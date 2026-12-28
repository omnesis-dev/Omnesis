// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import DesktopCore
import XCTest

final class ApplicationArchiveTests: XCTestCase {
    private func fixture() throws -> (app: URL, root: URL, publication: URL, epoch: String) {
        let temporary = FileManager.default.temporaryDirectory.appendingPathComponent("omnesis-app-archive-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: temporary, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let directory = try URL(fileURLWithPath: DesktopCanonicalPath.resolve(temporary.path), isDirectory: true)
        let app = directory.appendingPathComponent("source/Omnesis.app")
        let resources = app.appendingPathComponent("Contents/Resources/runtime")
        let binary = app.appendingPathComponent("Contents/MacOS/Omnesis")
        try FileManager.default.createDirectory(at: resources, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: binary.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("fictional native executable".utf8).write(to: binary)
        try Data(#"{"fixture":"public code manifest"}"#.utf8).write(to: resources.appendingPathComponent("desktop-runtime.json"))
        addTeardownBlock { try? FileManager.default.removeItem(at: directory) }
        return try (
            app,
            directory.appendingPathComponent("code/applications"),
            directory.appendingPathComponent("code/runtime"),
            DesktopApplicationArchive.runtimeEpoch(app)
        )
    }

    private func validateFixture(_ app: URL) throws {
        let bytes = try Data(contentsOf: app.appendingPathComponent("Contents/MacOS/Omnesis"))
        guard bytes == Data("fictional native executable".utf8) else { throw CocoaError(.fileReadCorruptFile) }
    }

    func testRetainsFullApplicationBeforeOriginalIsReplaced() throws {
        let f = try fixture()
        let saved = try DesktopApplicationArchive.retain(
            application: f.app,
            epoch: f.epoch,
            root: f.root,
            publicationRoot: f.publication,
            availableCapacity: ampleSpace,
            validate: validateFixture
        )
        try FileManager.default.removeItem(at: f.app)
        XCTAssertEqual(saved, f.root.appendingPathComponent(f.epoch).appendingPathComponent("Omnesis.app"))
        XCTAssertEqual(try DesktopApplicationArchive.runtimeEpoch(saved), f.epoch)
        try validateFixture(saved)
    }

    func testReusesOnlyExistingValidatedCopy() throws {
        let f = try fixture()
        let first = try DesktopApplicationArchive.retain(
            application: f.app,
            epoch: f.epoch,
            root: f.root,
            publicationRoot: f.publication,
            availableCapacity: ampleSpace,
            validate: validateFixture
        )
        XCTAssertEqual(
            try DesktopApplicationArchive
                .retain(
                    application: f.app,
                    epoch: f.epoch,
                    root: f.root,
                    publicationRoot: f.publication,
                    availableCapacity: ampleSpace,
                    validate: validateFixture
                ),
            first
        )
        try Data("tampered".utf8).write(to: first.appendingPathComponent("Contents/MacOS/Omnesis"))
        XCTAssertThrowsError(try DesktopApplicationArchive.retain(
            application: f.app,
            epoch: f.epoch,
            root: f.root,
            publicationRoot: f.publication,
            availableCapacity: ampleSpace,
            validate: validateFixture
        ))
        XCTAssertEqual(try String(contentsOf: first.appendingPathComponent("Contents/MacOS/Omnesis"), encoding: .utf8), "tampered")
    }

    func testRefusesToCopyWithoutHeadroomOnTheArchiveVolume() throws {
        let f = try fixture()
        let required = try DesktopApplicationArchive.applicationBytes(f.app) + 512 * 1024 * 1024
        for reported in [nil, 0, required - 1] as [Int64?] {
            XCTAssertThrowsError(try DesktopApplicationArchive.retain(
                application: f.app,
                epoch: f.epoch,
                root: f.root,
                publicationRoot: f.publication,
                availableCapacity: { _ in reported },
                validate: validateFixture
            )) { XCTAssertEqual($0 as? DesktopRuntimeCache.Failure, .insufficientSpace) }
            XCTAssertFalse(FileManager.default.fileExists(atPath: f.root.appendingPathComponent(f.epoch).path))
        }
        let measured = LockedURL()
        _ = try DesktopApplicationArchive.retain(
            application: f.app,
            epoch: f.epoch,
            root: f.root,
            publicationRoot: f.publication,
            availableCapacity: { measured.value = $0
                return required
            },
            validate: validateFixture
        )
        XCTAssertEqual(measured.value, f.root, "Free space is read on the volume that receives the copy")
    }

    func testDifferentRuntimeEpochCannotBorrowArchiveIdentity() throws {
        let f = try fixture()
        XCTAssertThrowsError(try DesktopApplicationArchive.retain(
            application: f.app,
            epoch: String(repeating: "b", count: 64),
            root: f.root,
            publicationRoot: f.publication,
            availableCapacity: ampleSpace,
            validate: validateFixture
        ))
        XCTAssertFalse(FileManager.default.fileExists(atPath: f.root.appendingPathComponent(String(repeating: "b", count: 64)).path))
    }

    func testSymbolicLinkCacheRootIsNeverFollowed() throws {
        let f = try fixture()
        let outside = f.root.deletingLastPathComponent().appendingPathComponent("outside")
        try FileManager.default.createDirectory(at: outside, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: f.root.deletingLastPathComponent(), withIntermediateDirectories: true)
        try FileManager.default.createSymbolicLink(at: f.root, withDestinationURL: outside)
        XCTAssertThrowsError(try DesktopApplicationArchive.retain(
            application: f.app,
            epoch: f.epoch,
            root: f.root,
            publicationRoot: f.publication,
            availableCapacity: ampleSpace,
            validate: validateFixture
        ))
        XCTAssertTrue(try FileManager.default.contentsOfDirectory(atPath: outside.path).isEmpty)
    }
}

private final class LockedURL: @unchecked Sendable {
    private let lock = NSLock()
    private var stored: URL?
    var value: URL? {
        get { lock.withLock { stored } }
        set { lock.withLock { stored = newValue } }
    }
}
