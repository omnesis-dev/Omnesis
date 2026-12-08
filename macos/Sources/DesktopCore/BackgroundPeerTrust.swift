// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Darwin
import Foundation
import Security

/// Public code/peer metadata only; this does not query TCC responsibility.
public enum DesktopBackgroundPeerTrust {
    public enum Failure: Error { case untrustedPeer }
    public enum Kind: Equatable, Sendable { case helper, client, observer, safariExtension }
    public struct Peer: Sendable {
        public let pid: Int32
        public let executable: URL
        public let kind: Kind
        public let identity: DesktopBackgroundProcessIdentity
    }

    /// Verifies the process at the other end of a connected local socket. The peer is named by the
    /// audit token the kernel recorded for the connection (`LOCAL_PEERTOKEN`), not by its process
    /// ID: the token names one process instance and one executable image, so a process that
    /// connects, hands the descriptor to another process or replaces its image with `exec`, and
    /// leaves a signed binary behind under the same process ID cannot pass as that binary.
    public static func peer(socket: Int32, kind: Kind, expectedPID: Int32? = nil) throws -> Peer {
        var uid: uid_t = 0, gid: gid_t = 0
        var token = audit_token_t()
        var size = socklen_t(MemoryLayout<audit_token_t>.size)
        guard getpeereid(socket, &uid, &gid) == 0, uid == getuid(),
              getsockopt(socket, SOL_LOCAL, LOCAL_PEERTOKEN, &token, &size) == 0,
              size == socklen_t(MemoryLayout<audit_token_t>.size) else { throw Failure.untrustedPeer }
        let pid = auditTokenPID(token)
        guard pid > 0, expectedPID == nil || expectedPID == pid else { throw Failure.untrustedPeer }
        let tokenData = withUnsafeBytes(of: &token) { Data($0) }
        return try validate(pid: pid, guest: [kSecGuestAttributeAudit as String: tokenData], kind: kind)
    }

    /// The process ID an audit token carries (`audit_token_to_pid`).
    static func auditTokenPID(_ token: audit_token_t) -> pid_t {
        pid_t(bitPattern: token.val.5)
    }

    public static func observer(pid: Int32) throws -> Peer {
        try validate(pid: pid, kind: .observer)
    }

    public static func helper(pid: Int32) throws -> Peer {
        try validate(pid: pid, kind: .helper)
    }

    public static func helperParent() throws -> Peer {
        try validate(pid: getppid(), kind: .helper)
    }

    /// Process-ID lookups serve processes this one already knows by ID (its parent, a recorded
    /// helper, a running application); a connected peer goes through `peer(socket:kind:)`.
    private static func validate(pid: Int32, kind: Kind) throws -> Peer {
        try validate(pid: pid, guest: [kSecGuestAttributePid as String: NSNumber(value: pid)], kind: kind)
    }

    private static func validate(pid: Int32, guest guestAttributes: [String: Any], kind: Kind) throws -> Peer {
        let identity = try DesktopBackgroundProcessIdentity.read(pid)
        var own: SecCode?
        guard SecCodeCopySelf([], &own) == errSecSuccess, let own,
              SecCodeCheckValidity(own, [], nil) == errSecSuccess else { throw Failure.untrustedPeer }
        var ownStatic: SecStaticCode?
        guard SecCodeCopyStaticCode(own, [], &ownStatic) == errSecSuccess, let ownStatic else { throw Failure.untrustedPeer }
        var ownInfo: CFDictionary?
        guard SecCodeCopySigningInformation(ownStatic, SecCSFlags(rawValue: kSecCSSigningInformation), &ownInfo) == errSecSuccess,
              let ownValues = ownInfo as? [String: Any], let team = ownValues[kSecCodeInfoTeamIdentifier as String] as? String,
              team.count == 10,
              team.utf8.allSatisfy({ (48 ... 57).contains($0) || (65 ... 90).contains($0) }) else { throw Failure.untrustedPeer }
        let identifier = switch kind {
        case .helper: "dev.omnesis.desktop.background"
        case .client: "dev.omnesis.desktop.runtime-exec"
        case .observer: "dev.omnesis.desktop"
        case .safariExtension: "dev.omnesis.desktop.safari-extension"
        }
        let text = "anchor apple generic and identifier \"\(identifier)\" and certificate leaf[subject.OU] = \"\(team)\""
        var requirement: SecRequirement?
        guard SecRequirementCreateWithString(text as CFString, [], &requirement) == errSecSuccess,
              let requirement else { throw Failure.untrustedPeer }
        var guest: SecCode?
        guard SecCodeCopyGuestWithAttributes(nil, guestAttributes as CFDictionary, [], &guest) == errSecSuccess, let guest,
              SecCodeCheckValidity(guest, [], requirement) == errSecSuccess else { throw Failure.untrustedPeer }
        var staticGuest: SecStaticCode?
        guard SecCodeCopyStaticCode(guest, [], &staticGuest) == errSecSuccess, let staticGuest else { throw Failure.untrustedPeer }
        var information: CFDictionary?
        guard SecCodeCopySigningInformation(staticGuest, SecCSFlags(rawValue: kSecCSSigningInformation), &information) == errSecSuccess,
              let values = information as? [String: Any], let reported = values[kSecCodeInfoMainExecutable as String] as? URL,
              reported.isFileURL else { throw Failure.untrustedPeer }
        // This path comes from Security's live code object, not a caller path.
        let executable = try URL(fileURLWithPath: DesktopCanonicalPath.resolve(reported.path))
        switch kind {
        case .helper:
            let suffix = "/Contents/Library/LoginItems/OmnesisBackground.app/Contents/MacOS/OmnesisBackground"
            guard executable.path.hasSuffix(suffix) else { throw Failure.untrustedPeer }
            let application = URL(fileURLWithPath: String(executable.path.dropLast(suffix.count)), isDirectory: true)
            try DesktopRuntimeBootstrap.validateRunningApplication(application)
        case .observer:
            guard executable.path.hasSuffix("/Contents/MacOS/Omnesis") else { throw Failure.untrustedPeer }
            try DesktopRuntimeBootstrap
                .validateRunningApplication(executable.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent())
        case .safariExtension:
            // Safari runs the extension from inside the installed app, never from a copy.
            let suffix = "/Contents/PlugIns/OmnesisSafariExtension.appex/Contents/MacOS/OmnesisSafariExtension"
            guard executable.path.hasSuffix(suffix) else { throw Failure.untrustedPeer }
            try DesktopRuntimeBootstrap
                .validateRunningApplication(URL(fileURLWithPath: String(executable.path.dropLast(suffix.count)), isDirectory: true))
        case .client:
            guard isPublishedRuntimeLauncher(executable, runtimeRoot: DesktopRuntimeCache.defaultRoot)
            else { throw Failure.untrustedPeer }
        }
        guard try DesktopBackgroundProcessIdentity.read(pid) == identity else { throw Failure.untrustedPeer }
        return Peer(pid: pid, executable: executable, kind: kind, identity: identity)
    }

    /// A runtime client runs the launcher of a runtime this user's runtime store published:
    /// `<store>/<64 hexadecimal digits>/runtime-exec`. A signed launcher copied anywhere else is not
    /// a client.
    static func isPublishedRuntimeLauncher(_ executable: URL, runtimeRoot: URL) -> Bool {
        let runtime = executable.deletingLastPathComponent()
        guard executable.lastPathComponent == "runtime-exec",
              runtime.lastPathComponent.utf8.count == 64,
              runtime.lastPathComponent.utf8.allSatisfy({ (48 ... 57).contains($0) || (97 ... 102).contains($0) }),
              let store = try? DesktopCanonicalPath.resolve(runtimeRoot.path),
              let parent = try? DesktopCanonicalPath.resolve(runtime.deletingLastPathComponent().path)
        else { return false }
        return parent == store
    }
}
