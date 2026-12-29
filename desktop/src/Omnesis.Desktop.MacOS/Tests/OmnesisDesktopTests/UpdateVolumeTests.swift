// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Darwin
import DesktopCore
@testable import OmnesisDesktop
import XCTest

final class UpdateVolumeTests: XCTestCase {
    func testRealInstallerVolumeCanBeMountedAndRetriedWithRestrictions() async throws {
        let files = FileManager.default
        // Disk Arbitration reports /private/var even when Foundation returns /var.
        let path = try DesktopCanonicalPath.resolve(files.temporaryDirectory.path)
        let home = URL(fileURLWithPath: path).appendingPathComponent(UUID().uuidString)
        let source = home.appendingPathComponent("Installer payload")
        let image = home.appendingPathComponent("Installer.dmg")
        try files.createDirectory(at: source, withIntermediateDirectories: true)
        defer { try? files.removeItem(at: home) }
        let marker = Data("test".utf8)
        try marker.write(to: source.appendingPathComponent("marker"))
        try DesktopUpdatePlatformCommand.run(
            "/usr/bin/hdiutil",
            ["create", "-volname", "Test Installer", "-srcfolder", source.path, "-format", "UDZO", image.path],
            home: home
        )
        for attempt in 0 ..< 2 {
            let point = home.appendingPathComponent(UUID().uuidString, isDirectory: true)
            try files.createDirectory(at: point, withIntermediateDirectories: false)
            let device = try DesktopUpdateVolume.attach(artifact: image, point: point, home: home)
            let file = point.appendingPathComponent("marker")
            XCTAssertEqual(try Data(contentsOf: file), marker)
            var info = statfs()
            XCTAssertEqual(statfs(point.path, &info), 0)
            for flag in [MNT_RDONLY, MNT_NODEV, MNT_NOSUID, MNT_NOEXEC] {
                XCTAssertNotEqual(info.f_flags & UInt32(flag), 0)
            }
            XCTAssertThrowsError(try DesktopUpdateVolume.detach(device, artifact: image, point: source, home: home))
            if attempt == 0 {
                try DesktopUpdateVolume.detach(device, artifact: image, point: point, home: home)
            } else {
                try await Task {
                    withUnsafeCurrentTask { $0?.cancel() }
                    XCTAssertTrue(Task.isCancelled)
                    try DesktopUpdateVolume.detach(device, artifact: image, point: point, home: home)
                }.value
            }
            XCTAssertFalse(files.fileExists(atPath: file.path))
        }
    }

    func testFailedCommandNamesTheToolItsEndingAndItsErrorOutput() throws {
        let home = FileManager.default.temporaryDirectory
        func failure(_ script: String) throws -> DesktopUpdatePlatformCommand.Failure {
            var caught: DesktopUpdatePlatformCommand.Failure?
            do { try DesktopUpdatePlatformCommand.run("/bin/sh", ["-c", script], home: home) }
            catch let failure as DesktopUpdatePlatformCommand.Failure { caught = failure }
            return try XCTUnwrap(caught, "The script must fail")
        }
        let exited = try failure("echo 'fixture: attach failed - Resource busy' >&2; echo second line >&2; exit 3")
        XCTAssertEqual(exited.command, "sh")
        XCTAssertEqual(exited.outcome, .exited(3))
        XCTAssertEqual(exited.errorOutput, "fixture: attach failed - Resource busy | second line")
        XCTAssertEqual(String(describing: exited), "sh exited with code 3: fixture: attach failed - Resource busy | second line")
        let shown = try XCTUnwrap(exited.errorDescription)
        XCTAssertTrue(shown.hasSuffix("(sh exited with code 3.)"), shown)
        XCTAssertFalse(shown.contains("Resource busy"), "The tool's own text can name paths and stays out of the owner's message")

        XCTAssertEqual(try failure("kill -TERM $$").outcome, .signalled(SIGTERM))

        // Megabytes of error output neither block the tool nor grow the failure.
        let chatty = try failure("yes 'fixture error line' | head -c 3000000 >&2; exit 1")
        XCTAssertEqual(chatty.outcome, .exited(1))
        XCTAssertLessThanOrEqual(chatty.errorOutput.count, DesktopUpdatePlatformCommand.errorExcerptLimit)
        XCTAssertTrue(chatty.errorOutput.hasPrefix("fixture error line | fixture error line"))

        XCTAssertEqual(try failure("head -c 1100000 /dev/zero").outcome, .outputTooLarge)
        XCTAssertEqual(try DesktopUpdatePlatformCommand.run("/bin/sh", ["-c", "printf ok"], home: home), Data("ok".utf8))
    }

    func testCommandNameKeepsOperandsOut() {
        let attach = ["attach", "-readonly", "/fixture/a.dmg"]
        XCTAssertEqual(DesktopUpdatePlatformCommand.commandName("/usr/bin/hdiutil", attach), "hdiutil attach")
        XCTAssertEqual(DesktopUpdatePlatformCommand.commandName("/usr/sbin/diskutil", ["mount", "readOnly"]), "diskutil mount")
        XCTAssertEqual(DesktopUpdatePlatformCommand.commandName("/usr/bin/ditto", ["/fixture/a", "/fixture/b"]), "ditto")
        XCTAssertEqual(DesktopUpdatePlatformCommand.commandName("/usr/bin/hdiutil", []), "hdiutil")
    }

    func testRecoveryMatchesTheAttemptAndRefusesAmbiguousAttachments() throws {
        let artifact = "/fixture/installer.dmg"
        let point = "/fixture/mounts/new"
        func image(_ path: String, _ mounted: String?) -> [String: Any] {
            var entity = ["dev-entry": "/dev/disk9s1"]
            entity["mount-point"] = mounted
            return ["image-path": path, "system-entities": [entity]]
        }
        func recover(_ images: [[String: Any]]) throws -> String? {
            try DesktopUpdateVolume.recoveryDevice(images, artifact: artifact, point: point)
        }
        let current = image(artifact, point)
        XCTAssertNil(try recover([]))
        XCTAssertNil(try recover([image(artifact, "/Volumes/Elsewhere")]))
        XCTAssertEqual(try recover([current]), "/dev/disk9s1")
        XCTAssertThrowsError(try recover([current, current]))
        XCTAssertThrowsError(try recover([image("/fixture/other.dmg", point)]))
        XCTAssertThrowsError(try recover([image(artifact, nil)]))
    }

    func testRequiresExactlyOneUnmountedDataVolume() throws {
        let data: [String: Any] = ["potentially-mountable": true, "dev-entry": "/dev/disk9s1", "content-hint": "Apple_APFS"]
        let efi: [String: Any] = ["potentially-mountable": true, "dev-entry": "/dev/disk8s1", "content-hint": "EFI"]
        func parse(_ entities: [[String: Any]]) throws -> String {
            try DesktopUpdateVolume.volumeDevice(PropertyListSerialization.data(
                fromPropertyList: ["system-entities": entities], format: .xml, options: 0
            ))
        }
        XCTAssertEqual(try parse([efi, data]), "/dev/disk9s1")
        XCTAssertThrowsError(try parse([efi]))
        XCTAssertThrowsError(try parse([data, data]))
        XCTAssertThrowsError(try parse([data, ["mount-point": "/Volumes/Other"]]))
        XCTAssertThrowsError(try parse([["potentially-mountable": true, "dev-entry": "/tmp/file"]]))
    }
}
