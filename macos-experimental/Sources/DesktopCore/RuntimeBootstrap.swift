// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Security

public enum DesktopRuntimeBootstrap {
    /// The executing native shell supplies the signing identity; a downloaded manifest is never a trust root.
    public static func prepare(
        appBundle: URL,
        environment: [String: String] = ProcessInfo.processInfo.environment,
        progress: @escaping DesktopStartupStep.Report = { _ in }
    ) throws
        -> URL {
        try DesktopDiagnostics.timed("bootstrap: total") {
            try prepareTimed(appBundle: appBundle, environment: environment, progress: progress)
        }
    }

    private static func prepareTimed(
        appBundle: URL,
        environment: [String: String],
        progress: @escaping DesktopStartupStep.Report
    ) throws
        -> URL {
        #if DEBUG
        if let override = environment["OMNESIS_DESKTOP_RUNTIME_DIR"], !override.isEmpty {
            return try DesktopRuntimeCache.prepare(
                source: URL(fileURLWithPath: override, isDirectory: true), progress: progress, validateSource: {}
            )
        }
        #endif
        let bundledRuntime = appBundle.appendingPathComponent("Contents/Resources/runtime", isDirectory: true)
        guard FileManager.default.fileExists(atPath: bundledRuntime.path) else {
            throw DesktopRuntimeCache.Failure.missingPayload
        }
        let runtime = try DesktopRuntimeCache.prepare(
            source: bundledRuntime,
            progress: progress,
            validateSource: {
                #if !DEBUG
                try validateApplication(appBundle)
                #endif
            }
        )
        progress(.checkingSignature)
        _ = try DesktopApplicationArchive.retain(application: appBundle, epoch: runtime.lastPathComponent) { app in
            #if DEBUG
            guard isExecutingApplication(appBundle) else { throw DesktopRuntimeCache.Failure.invalidPayload }
            #else
            try validateApplication(app)
            #endif
        }
        return runtime
    }

    #if DEBUG
    private static func isExecutingApplication(_ app: URL) -> Bool {
        let executing = Bundle.main.bundleURL.standardizedFileURL
        if executing == app.standardizedFileURL { return true }
        guard Bundle.main.bundleIdentifier == "dev.omnesis.desktop.background" else { return false }
        let outer = executing.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent()
        return outer == app.standardizedFileURL
    }
    #endif

    /// Trust checks are enforced in every build; DEBUG bypass exists only in prepare.
    public static func validateApplication(_ app: URL) throws {
        // A bundle this process already checked in full is not re-read while its signature,
        // executable, property list and runtime manifest are physically the same files; a
        // replaced or rewritten bundle changes their change times and is checked again.
        let before = ValidatedApplications.fingerprint(app)
        if let before, ValidatedApplications.shared.contains(before) { return }
        try validateSignedCode(app, identifier: "dev.omnesis.desktop")
        if let before, ValidatedApplications.fingerprint(app) == before { ValidatedApplications.shared.insert(before) }
    }

    /// The signature and requirement of a running peer's application, without re-hashing its sealed
    /// resources: the peer's live code was already checked against the requirement, and resources are
    /// verified in full where they are consumed (runtime preparation, archives and updates). A full
    /// check reads the whole bundle, which is far too slow for every background-service request.
    public static func validateRunningApplication(_ app: URL) throws {
        try validateSignedCode(app, identifier: "dev.omnesis.desktop", resources: false)
    }

    public static func validateInstallerContainer(_ container: URL) throws {
        guard container.isFileURL, container.pathExtension.lowercased() == "dmg",
              container.resolvingSymlinksInPath() == container.standardizedFileURL else {
            throw DesktopRuntimeCache.Failure.invalidPayload
        }
        guard try container.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else {
            throw DesktopRuntimeCache.Failure.invalidPayload
        }
        try validateSignedCode(container, identifier: nil)
    }

    private static func validateSignedCode(_ app: URL, identifier: String?, resources: Bool = true) throws {
        var ownCode: SecCode?
        guard SecCodeCopySelf([], &ownCode) == errSecSuccess, let ownCode,
              SecCodeCheckValidity(ownCode, [], nil) == errSecSuccess else {
            throw DesktopRuntimeCache.Failure.invalidPayload
        }
        var ownStaticCode: SecStaticCode?
        guard SecCodeCopyStaticCode(ownCode, [], &ownStaticCode) == errSecSuccess,
              let ownStaticCode else {
            throw DesktopRuntimeCache.Failure.invalidPayload
        }
        var information: CFDictionary?
        guard SecCodeCopySigningInformation(ownStaticCode, SecCSFlags(rawValue: kSecCSSigningInformation), &information) == errSecSuccess,
              let values = information as? [String: Any],
              let team = values[kSecCodeInfoTeamIdentifier as String] as? String,
              team.count == 10, team.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber) }) else {
            throw DesktopRuntimeCache.Failure.invalidPayload
        }
        let identifierClause = identifier.map { " and identifier \"\($0)\"" } ?? ""
        let text = "anchor apple generic\(identifierClause) and certificate leaf[subject.OU] = \"\(team)\""
        var requirement: SecRequirement?
        guard SecRequirementCreateWithString(text as CFString, [], &requirement) == errSecSuccess else {
            throw DesktopRuntimeCache.Failure.invalidPayload
        }
        var code: SecStaticCode?
        guard SecStaticCodeCreateWithPath(app as CFURL, [], &code) == errSecSuccess, let code,
              SecStaticCodeCheckValidity(
                  code,
                  resources
                      ? SecCSFlags(rawValue: kSecCSStrictValidate | kSecCSCheckAllArchitectures | kSecCSCheckNestedCode)
                      : SecCSFlags(rawValue: kSecCSDoNotValidateResources),
                  requirement
              ) ==
              errSecSuccess else {
            throw DesktopRuntimeCache.Failure.invalidPayload
        }
    }
}

/// Full application checks this process completed, keyed by the exact files that seal each bundle.
final class ValidatedApplications: @unchecked Sendable {
    struct Fingerprint: Hashable {
        let path: String
        let files: [[Int64]]
    }

    static let shared = ValidatedApplications()
    private let lock = NSLock()
    private var checked = Set<Fingerprint>()

    func contains(_ fingerprint: Fingerprint) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return checked.contains(fingerprint)
    }

    func insert(_ fingerprint: Fingerprint) {
        lock.lock()
        defer { lock.unlock() }
        checked.insert(fingerprint)
    }

    /// Change times cannot be set by a user process, so any rewrite or replacement of these files changes the key.
    static func fingerprint(_ app: URL) -> Fingerprint? {
        let sealed = [
            "Contents/_CodeSignature/CodeResources", "Contents/MacOS/Omnesis", "Contents/Info.plist",
            "Contents/Resources/runtime/desktop-runtime.json",
        ]
        var files = [[Int64]]()
        for relative in sealed {
            var info = stat()
            guard lstat(app.appendingPathComponent(relative).path, &info) == 0, info.st_mode & S_IFMT == S_IFREG else { return nil }
            files.append([
                Int64(info.st_dev), Int64(bitPattern: info.st_ino), Int64(info.st_size),
                Int64(info.st_ctimespec.tv_sec), Int64(info.st_ctimespec.tv_nsec),
                Int64(info.st_mtimespec.tv_sec), Int64(info.st_mtimespec.tv_nsec),
            ])
        }
        return Fingerprint(path: app.standardizedFileURL.path, files: files)
    }
}
