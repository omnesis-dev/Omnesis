// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Darwin
import Foundation
import Security

/// How the Safari extension knows the process listening on the capture socket is this Mac's Omnesis
/// background service before it sends a page. Any process of the same user can bind the socket's
/// path while the service is not running, so the path alone proves nothing; the listener's code
/// signature does.
///
/// The check runs inside Safari's extension sandbox. It reads the listener's audit token from the
/// connected socket (`LOCAL_PEERTOKEN`), asks Security for the code running under that token and
/// checks it against the helper's requirement: Apple-issued, the helper's identifier, this team.
/// The audit token names one process instance, so a listener that exits and has its process ID
/// reused cannot pass as another. Security reads the listener's executable from disk, which the
/// sandbox allows for an app in /Applications; anywhere the sandbox cannot read, the check fails
/// and nothing is sent.
public enum SafariCaptureServerTrust {
    public enum Failure: Error, Equatable {
        /// This copy of the extension cannot name the service it expects: unsigned, or not
        /// running from inside an app.
        case unknownService
        case untrustedServer
    }

    /// The code the extension accepts as its server.
    public struct Identity: Equatable, Sendable {
        /// A code requirement in Security's language.
        public let requirement: String
        /// The listener's main executable, after resolving links.
        public let executable: URL

        public init(requirement: String, executable: URL) {
            self.requirement = requirement
            self.executable = executable
        }
    }

    static let helperIdentifier = "dev.omnesis.desktop.background"
    static let helperExecutable = "Contents/Library/LoginItems/OmnesisBackground.app/Contents/MacOS/OmnesisBackground"

    /// The background service of the app this extension runs inside, signed by this extension's team.
    /// A helper from another copy of Omnesis on this Mac is not accepted.
    public static func backgroundService(
        extensionBundle: URL = Bundle.main.bundleURL,
        team: String? = SafariCaptureLink.signingTeam()
    ) throws
        -> Identity {
        guard let team, SafariCaptureLink.isTeam(team),
              let application = containingApplication(of: extensionBundle) else { throw Failure.unknownService }
        return Identity(
            requirement: "anchor apple generic and identifier \"\(helperIdentifier)\" and certificate leaf[subject.OU] = \"\(team)\"",
            executable: application.appendingPathComponent(helperExecutable, isDirectory: false)
        )
    }

    /// The app an extension bundle is embedded in: `<app>/Contents/PlugIns/<name>.appex`.
    static func containingApplication(of extensionBundle: URL) -> URL? {
        let bundle = extensionBundle.standardizedFileURL
        let plugIns = bundle.deletingLastPathComponent()
        let contents = plugIns.deletingLastPathComponent()
        let application = contents.deletingLastPathComponent()
        guard bundle.isFileURL, bundle.pathExtension == "appex", plugIns.lastPathComponent == "PlugIns",
              contents.lastPathComponent == "Contents", application.pathExtension == "app" else { return nil }
        return application
    }

    /// Throws unless the socket's other end runs `identity`'s code from `identity`'s executable.
    public static func verify(socket fd: Int32, is identity: Identity) throws {
        var uid: uid_t = 0, gid: gid_t = 0
        var token = audit_token_t()
        var size = socklen_t(MemoryLayout<audit_token_t>.size)
        guard getpeereid(fd, &uid, &gid) == 0, uid == getuid(),
              getsockopt(fd, SOL_LOCAL, LOCAL_PEERTOKEN, &token, &size) == 0,
              size == socklen_t(MemoryLayout<audit_token_t>.size) else { throw Failure.untrustedServer }
        let tokenData = withUnsafeBytes(of: &token) { Data($0) }
        var requirement: SecRequirement?
        var guest: SecCode?
        var staticGuest: SecStaticCode?
        var information: CFDictionary?
        guard SecRequirementCreateWithString(identity.requirement as CFString, [], &requirement) == errSecSuccess, let requirement,
              SecCodeCopyGuestWithAttributes(nil, [kSecGuestAttributeAudit: tokenData] as CFDictionary, [], &guest) == errSecSuccess,
              let guest,
              SecCodeCheckValidity(guest, [], requirement) == errSecSuccess,
              SecCodeCopyStaticCode(guest, [], &staticGuest) == errSecSuccess, let staticGuest,
              SecCodeCopySigningInformation(staticGuest, SecCSFlags(rawValue: kSecCSSigningInformation), &information) == errSecSuccess,
              let reported = (information as? [String: Any])?[kSecCodeInfoMainExecutable as String] as? URL,
              let running = canonical(reported), let expected = canonical(identity.executable), running == expected
        else { throw Failure.untrustedServer }
    }

    private static func canonical(_ url: URL) -> String? {
        guard url.isFileURL, let resolved = realpath(url.path, nil) else { return nil }
        defer { free(resolved) }
        return String(cString: resolved)
    }
}
