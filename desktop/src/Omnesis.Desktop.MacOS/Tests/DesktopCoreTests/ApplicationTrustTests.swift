// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import DesktopCore
import XCTest

final class ApplicationTrustTests: XCTestCase {
    func testIncompleteApplicationReportsActionableRefusalBeforeCacheOrTrustWork() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("omnesis-incomplete-app-\(UUID().uuidString)")
        XCTAssertThrowsError(try DesktopRuntimeBootstrap.prepare(appBundle: root, environment: [:])) { error in
            XCTAssertTrue(error.localizedDescription.contains("missing its background service"))
        }
    }

    func testPublicTrustMethodNeverAdmitsUnsignedApplicationIncludingDebugBuilds() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("omnesis-untrusted-app-\(UUID().uuidString)")
        let app = root.appendingPathComponent("Omnesis.app")
        let contents = app.appendingPathComponent("Contents")
        try FileManager.default.createDirectory(at: contents, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let info: [String: String] = ["CFBundleIdentifier": "dev.omnesis.desktop", "CFBundleExecutable": "missing"]
        try PropertyListSerialization.data(fromPropertyList: info, format: .xml, options: 0)
            .write(to: contents.appendingPathComponent("Info.plist"))
        XCTAssertThrowsError(try DesktopRuntimeBootstrap.validateApplication(app))
    }

    func testInstallerContainerTrustRejectsUnsignedBytesAndNonImagePaths() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("omnesis-untrusted-image-\(UUID().uuidString)")
            .resolvingSymlinksInPath()
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let image = root.appendingPathComponent("unsigned.dmg")
        try Data("inert unsigned fixture".utf8).write(to: image)
        XCTAssertThrowsError(try DesktopRuntimeBootstrap.validateInstallerContainer(image))
        XCTAssertThrowsError(try DesktopRuntimeBootstrap.validateInstallerContainer(root.appendingPathComponent("other.app")))
    }

    func testValidationMemoKeyChangesWhenAnySealingFileIsRewrittenOrReplaced() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("omnesis-memo-app-\(UUID().uuidString)")
            .resolvingSymlinksInPath()
        let app = root.appendingPathComponent("Omnesis.app")
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let sealed = [
            "Contents/_CodeSignature/CodeResources", "Contents/MacOS/Omnesis", "Contents/Info.plist",
            "Contents/Resources/runtime/desktop-runtime.json",
        ]
        for relative in sealed {
            let file = app.appendingPathComponent(relative)
            try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data("fixture".utf8).write(to: file)
        }
        let original = try XCTUnwrap(ValidatedApplications.fingerprint(app))
        XCTAssertEqual(ValidatedApplications.fingerprint(app), original)
        for relative in sealed {
            let file = app.appendingPathComponent(relative)
            let before = try XCTUnwrap(ValidatedApplications.fingerprint(app))
            // Same size, same bytes, restored modification time: only the change time can tell.
            let modified = try FileManager.default.attributesOfItem(atPath: file.path)[.modificationDate]
            let handle = try FileHandle(forWritingTo: file)
            try handle.write(contentsOf: Data("fixture".utf8))
            try handle.close()
            try FileManager.default.setAttributes([.modificationDate: modified as Any], ofItemAtPath: file.path)
            XCTAssertNotEqual(ValidatedApplications.fingerprint(app), before, relative)
        }
        try FileManager.default.removeItem(at: app.appendingPathComponent("Contents/Info.plist"))
        XCTAssertNil(ValidatedApplications.fingerprint(app))
    }
}
