// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import CryptoKit
import Darwin
import DesktopCore
@testable import OmnesisDesktop
import XCTest

final class UpdateInstallerTests: XCTestCase {
    func testMissingReceiptBindingIsRefusedBeforePlatformAction() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("omnesis-update-binding-\(UUID().uuidString)")
        let installer = DesktopUpdateInstaller(
            application: root.appendingPathComponent("Omnesis.app"),
            runtime: root.appendingPathComponent(String(repeating: "a", count: 64)),
            home: root
        )
        let prompt = try JSONDecoder().decode(
            RuntimeInteraction.self,
            from: Data(#"{"id":"fixture","kind":"openDesktopInstaller","oldEpoch":"a","candidateEpoch":"b"}"#.utf8)
        )
        do {
            _ = try await DesktopUpdateInteraction.respond(to: prompt, installer: installer)
            XCTFail("Missing receipt binding must never open an installer")
        } catch {}
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.path))
    }

    func testUnsignedDownloadedImageIsRefusedBeforeAnyMountOrMetadataRead() async throws {
        let home = FileManager.default.temporaryDirectory.appendingPathComponent("omnesis-installer-fixture-\(UUID().uuidString)")
            .resolvingSymlinksInPath()
        let updates = home.appendingPathComponent("Library/Application Support/Omnesis Desktop.bootstrap/updates")
        try FileManager.default.createDirectory(at: updates, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        addTeardownBlock { try? FileManager.default.removeItem(at: home) }
        let bytes = Data("inert unsigned test image".utf8)
        let hash = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
        let artifact = updates.appendingPathComponent(hash + ".dmg")
        let file = try PrivateSaveFile(url: artifact)
        try file.append(bytes)
        try file.finish()
        let epoch = String(repeating: "a", count: 64)
        let installer = DesktopUpdateInstaller(
            application: home.appendingPathComponent("Omnesis.app"),
            runtime: home.appendingPathComponent(epoch),
            home: home
        )
        do {
            _ = try await installer.verify(
                artifactPath: artifact.path,
                artifactHash: hash,
                oldEpoch: epoch,
                version: "1.2.3",
                architecture: "arm64"
            )
            XCTFail("Unsigned images must never reach mount or metadata processing")
        } catch {}
        XCTAssertFalse(FileManager.default.fileExists(atPath: updates.appendingPathComponent("mounts").path))
        XCTAssertEqual(try Data(contentsOf: artifact), bytes)
    }

    func testUnsignedRetainedApplicationCannotAuthorizeRecoveryEvenInDebug() async throws {
        let home = try ownedHome()
        let manifest = Data(#"{"format":1,"codeUsageProtocol":1,"processAuthorityProtocol":3,"runtimeLauncher":"runtime-exec","inventory":[]}"#.utf8)
        let epoch = SHA256.hash(data: manifest).map { String(format: "%02x", $0) }.joined()
        let application = home.appendingPathComponent("Library/Application Support/Omnesis Desktop Runtime/applications")
            .appendingPathComponent(epoch).appendingPathComponent("Omnesis.app")
        let resources = application.appendingPathComponent("Contents/Resources/runtime")
        try FileManager.default.createDirectory(at: resources, withIntermediateDirectories: true)
        try manifest.write(to: resources.appendingPathComponent("desktop-runtime.json"))
        let metadata = try PropertyListSerialization.data(fromPropertyList: [
            "CFBundleIdentifier": "dev.omnesis.desktop", "CFBundleShortVersionString": "1.2.3",
            "CFBundlePackageType": "APPL", "CFBundleExecutable": "Omnesis",
        ], format: .xml, options: 0)
        try metadata.write(to: application.appendingPathComponent("Contents/Info.plist"))
        let executable = application.appendingPathComponent("Contents/MacOS/Omnesis")
        try FileManager.default.createDirectory(at: executable.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("inert unsigned fixture executable".utf8).write(to: executable)
        XCTAssertNoThrow(try DesktopProcessAuthorityManifest.require(manifest))
        XCTAssertEqual(Bundle(url: application)?.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String, "1.2.3")
        do {
            try await installer(home: home).verifyPrevious(epoch: epoch, expectedVersion: "1.2.3")
            XCTFail("A retained path never substitutes for its complete same-team application seal")
        } catch {}
        XCTAssertEqual(try Data(contentsOf: resources.appendingPathComponent("desktop-runtime.json")), manifest)
        XCTAssertTrue(FileManager.default.fileExists(atPath: application.path))
    }

    private func ownedHome() throws -> URL {
        let temporary = FileManager.default.temporaryDirectory.appendingPathComponent("update-generation-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: temporary, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let home = try URL(fileURLWithPath: DesktopCanonicalPath.resolve(temporary.path), isDirectory: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: home) }
        return home
    }

    private func publish(_ value: [String: Any], path: URL) throws {
        try FileManager.default.createDirectory(
            at: path.deletingLastPathComponent(),
            withIntermediateDirectories: true,
            attributes: [.posixPermissions: 0o700]
        )
        let file = try PrivateSaveFile(url: path)
        try file.append(JSONSerialization.data(withJSONObject: value))
        try file.finish()
    }

    private func rotateGeneration(home: URL, previous: DesktopBackgroundManagedProfile) throws -> DesktopBackgroundManagedProfile {
        try publish([
            "version": 1, "owner": "omnesis-desktop", "configIdentity": previous.binding.configDirHash,
            "generation": UUID().uuidString.lowercased(),
            "previous": [
                "instance": previous.instance,
                "secretService": previous.secretService,
                "retirementId": UUID().uuidString.lowercased(),
            ],
        ], path: URL(fileURLWithPath: previous.configDir + ".bootstrap/generation.json"))
        return try DesktopBackgroundManagedProfile.current(home: home)
    }

    private func activeRecord(_ profile: DesktopBackgroundManagedProfile) -> [String: Any] {
        [
            "format": 1,
            "owner": "omnesis-desktop",
            "instance": profile.instance,
            "secretService": profile.secretService,
            "epoch": String(repeating: "a", count: 64),
            "productVersion": "1.2.3",
        ]
    }

    private func installer(home: URL) -> DesktopUpdateInstaller {
        DesktopUpdateInstaller(
            application: home.appendingPathComponent("Omnesis.app"),
            runtime: home.appendingPathComponent(String(repeating: "b", count: 64)),
            home: home
        )
    }

    func testFailedAttachWithNoImageAllowsRetryAndKeepsEvidenceForLateMount() async throws {
        let home = try ownedHome()
        let profile = try DesktopBackgroundManagedProfile.current(home: home)
        let updates = URL(fileURLWithPath: profile.configDir + ".bootstrap/updates")
        let id = UUID().uuidString
        let point = updates.appendingPathComponent("mounts/" + id)
        let record = updates.appendingPathComponent("mount-intents/" + id + ".json")
        let data = Data("unmounted installer fixture".utf8)
        let hash = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        let artifact = updates.appendingPathComponent(hash + ".dmg")
        try FileManager.default.createDirectory(at: point, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let file = try PrivateSaveFile(url: artifact)
        try file.append(data)
        try file.finish()
        var bytes = [CChar](repeating: 0, count: 128)
        var size = bytes.count
        XCTAssertEqual(sysctlbyname("kern.bootsessionuuid", &bytes, &size, nil, 0), 0)
        var intent: [String: Any] = [
            "format": 1, "owner": "omnesis-desktop-installer-mount", "id": id,
            "artifact": artifact.path, "artifactHash": hash, "point": point.path,
            "bootSession": try XCTUnwrap(String(validatingCString: bytes)),
        ]
        try publish(intent, path: record)
        try await installer(home: home).cleanup()
        try await installer(home: home).cleanup()
        XCTAssertTrue(FileManager.default.fileExists(atPath: record.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: point.path))
        XCTAssertEqual(try Data(contentsOf: artifact), data)

        // After a reboot, retire only our empty point and record even if the download was purged.
        try FileManager.default.removeItem(at: artifact)
        try FileManager.default.removeItem(at: record)
        intent["bootSession"] = UUID().uuidString
        try publish(intent, path: record)
        try await installer(home: home).cleanup()
        XCTAssertFalse(FileManager.default.fileExists(atPath: record.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: point.path))
    }

    func testMountRecoveryChecksTheSelectedLibrary() async throws {
        let home = try ownedHome()
        let parent = try ownedHome()
        try DesktopLibraryLocation.select(parent: parent, home: home)
        let profile = try DesktopBackgroundManagedProfile.current(home: home)
        let intents = URL(fileURLWithPath: profile.configDir + ".bootstrap/updates/mount-intents")
        try FileManager.default.createDirectory(
            at: intents.deletingLastPathComponent(), withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700]
        )
        try Data().write(to: intents)
        do {
            try await installer(home: home).cleanup()
            XCTFail("A file in place of the selected library's mount journal must block the update")
        } catch DesktopUpdateInstaller.Failure.untrusted {}
    }

    func testActiveRuntimeAcceptsOriginalInstallationNamespace() async throws {
        let home = try ownedHome()
        let profile = try DesktopBackgroundManagedProfile.current(home: home)
        try publish(activeRecord(profile), path: URL(fileURLWithPath: profile.configDir + ".bootstrap/active-runtime.json"))
        let actual = try await installer(home: home).activeRuntime()
        XCTAssertEqual(actual.epoch, String(repeating: "a", count: 64))
        XCTAssertEqual(actual.version, "1.2.3")
    }

    func testActiveRuntimeAcceptsFreshGenerationNamespace() async throws {
        let home = try ownedHome()
        let previous = try DesktopBackgroundManagedProfile.current(home: home)
        let profile = try rotateGeneration(home: home, previous: previous)
        XCTAssertNotEqual(profile.instance, previous.instance)
        try publish(activeRecord(profile), path: URL(fileURLWithPath: profile.configDir + ".bootstrap/active-runtime.json"))
        let actual = try await installer(home: home).activeRuntime()
        XCTAssertEqual(actual.epoch, String(repeating: "a", count: 64))
        XCTAssertEqual(actual.version, "1.2.3")
    }

    func testActiveRuntimeRefusesPreviousGenerationAndAnotherOwnedHome() async throws {
        let home = try ownedHome()
        let previous = try DesktopBackgroundManagedProfile.current(home: home)
        try publish(activeRecord(previous), path: URL(fileURLWithPath: previous.configDir + ".bootstrap/active-runtime.json"))
        _ = try rotateGeneration(home: home, previous: previous)
        do {
            _ = try await installer(home: home).activeRuntime()
            XCTFail("An earlier generation cannot authorize this installation's update")
        } catch {}
        let otherHome = try ownedHome()
        let other = try DesktopBackgroundManagedProfile.current(home: otherHome)
        let current = try DesktopBackgroundManagedProfile.current(home: home)
        try publish(activeRecord(current), path: URL(fileURLWithPath: other.configDir + ".bootstrap/active-runtime.json"))
        do {
            _ = try await installer(home: otherHome).activeRuntime()
            XCTFail("Another home cannot authorize this installation's update")
        } catch {}
    }
}
