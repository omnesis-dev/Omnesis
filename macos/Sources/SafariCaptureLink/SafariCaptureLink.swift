// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Darwin
import Foundation
import Security

/// The private channel between the Safari extension, the Omnesis app and this Mac's background
/// service. The service owns a Unix socket in the app group's container, the one place the
/// sandboxed extension and the two unsandboxed processes can all reach. Each connection carries
/// one request and one reply, each a JSON object behind a four-byte big-endian length.
///
/// The extension sends the messages its JavaScript sent Safari (`native`); the app hands the
/// service the capture credential (`store`, `repin`, `clear`, `status`). Who may send which is
/// decided by the service from the peer's code signature, never from anything in the frame. Each
/// client in turn checks the listener's code signature before it writes anything, because any
/// process of the same user could be listening at the path while the service is not.
public enum SafariCaptureLink {
    public static let version = 1
    /// A page's text and its screenshot are capped well below this by the extension.
    public static let maxFrameBytes = 3 * 1024 * 1024
    /// The group's identifier after the team prefix, shared by the app, the service and the extension.
    public static let groupSuffix = "dev.omnesis.desktop"
    public static let socketName = "capture.sock"

    public enum Failure: Error, Equatable {
        /// This build is not signed by a team, so there is no shared group container.
        case unavailable
        case unsafePath
        case invalidFrame
        case timeout
        case closed
    }

    public enum Operation: String, Sendable {
        /// One message from the extension's JavaScript, answered as the iPhone app's handler answers it.
        case native
        /// The credential the service sends with: what it holds, a new one, or none.
        case status, store, clear
        /// The credential the service holds, pinned to the library's renewed certificate.
        case repin
    }

    // MARK: - Location

    /// The team identifier this process is signed with, when it is signed by a team.
    public static func signingTeam() -> String? {
        var own: SecCode?
        guard SecCodeCopySelf([], &own) == errSecSuccess, let own else { return nil }
        var staticCode: SecStaticCode?
        guard SecCodeCopyStaticCode(own, [], &staticCode) == errSecSuccess, let staticCode else { return nil }
        var information: CFDictionary?
        guard SecCodeCopySigningInformation(staticCode, SecCSFlags(rawValue: kSecCSSigningInformation), &information) == errSecSuccess,
              let values = information as? [String: Any],
              let team = values[kSecCodeInfoTeamIdentifier as String] as? String,
              isTeam(team) else { return nil }
        return team
    }

    public static func isTeam(_ value: String) -> Bool {
        value.count == 10 && value.utf8.allSatisfy { (48 ... 57).contains($0) || (65 ... 90).contains($0) }
    }

    public static func groupIdentifier(team: String) -> String {
        "\(team).\(groupSuffix)"
    }

    /// The socket in the group container, for a process carrying the group entitlement.
    public static func socketURL(team: String? = signingTeam()) throws -> URL {
        guard let team, isTeam(team),
              let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: groupIdentifier(team: team))
        else { throw Failure.unavailable }
        return container.appendingPathComponent(socketName, isDirectory: false)
    }

    // MARK: - Frames

    public static func request(_ operation: Operation, fields: [String: Any] = [:]) throws -> Data {
        var object = fields
        object["v"] = version
        object["op"] = operation.rawValue
        return try encode(object)
    }

    public static func encode(_ object: [String: Any]) throws -> Data {
        guard JSONSerialization.isValidJSONObject(object) else { throw Failure.invalidFrame }
        let data = try JSONSerialization.data(withJSONObject: object)
        guard data.count <= maxFrameBytes else { throw Failure.invalidFrame }
        return data
    }

    public static func decode(_ data: Data) throws -> [String: Any] {
        guard !data.isEmpty, data.count <= maxFrameBytes,
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { throw Failure.invalidFrame }
        return object
    }

    /// The operation a request names, when it is a request of this version.
    public static func operation(of request: [String: Any]) -> Operation? {
        guard request["v"] as? Int == version, let name = request["op"] as? String else { return nil }
        return Operation(rawValue: name)
    }

    // MARK: - Client

    /// Sends one request and waits for its reply. Blocking: call it off the main thread.
    public static func exchange(
        _ request: Data,
        at path: URL,
        timeout: Duration = .seconds(25),
        verifyServer: ((Int32) throws -> Void)? = nil
    ) throws
        -> Data {
        let deadline = ContinuousClock.now.advanced(by: timeout)
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { throw Failure.closed }
        defer { Darwin.close(fd) }
        try configure(fd)
        let connected = try address(path) { Darwin.connect(fd, $0, $1) }
        if connected != 0 {
            guard errno == EINPROGRESS else { throw Failure.closed }
            try wait(fd, events: Int16(POLLOUT), deadline: deadline)
            var error: Int32 = 0
            var size = socklen_t(MemoryLayout<Int32>.size)
            guard getsockopt(fd, SOL_SOCKET, SO_ERROR, &error, &size) == 0, error == 0 else { throw Failure.closed }
        }
        try verifyServer?(fd)
        try write(request, to: fd, deadline: deadline)
        return try read(fd, deadline: deadline)
    }

    // MARK: - Shared socket plumbing

    public static func configure(_ fd: Int32) throws {
        var enabled: Int32 = 1
        guard fcntl(fd, F_SETFD, FD_CLOEXEC) == 0,
              fcntl(fd, F_SETFL, O_NONBLOCK) == 0,
              setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &enabled, socklen_t(MemoryLayout<Int32>.size)) == 0
        else { throw Failure.closed }
    }

    public static func address<T>(_ path: URL, _ action: (UnsafePointer<sockaddr>, socklen_t) throws -> T) throws -> T {
        var value = sockaddr_un()
        let bytes = Array(path.path.utf8CString)
        guard bytes.count <= MemoryLayout.size(ofValue: value.sun_path) else { throw Failure.unsafePath }
        value.sun_family = sa_family_t(AF_UNIX)
        value.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
        withUnsafeMutableBytes(of: &value.sun_path) { target in
            for (index, byte) in bytes.enumerated() {
                target[index] = UInt8(bitPattern: byte)
            }
        }
        return try withUnsafePointer(to: &value) { pointer in
            try pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { try action($0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
        }
    }

    static func wait(_ fd: Int32, events: Int16, deadline: ContinuousClock.Instant) throws {
        while true {
            let remaining = deadline - ContinuousClock.now
            guard remaining > .zero else { throw Failure.timeout }
            var descriptor = pollfd(fd: fd, events: events, revents: 0)
            let milliseconds = min(Int32(clamping: remaining.components.seconds * 1000 + 1), 250)
            let result = Darwin.poll(&descriptor, 1, milliseconds)
            if result < 0 {
                if errno == EINTR { continue }
                throw Failure.closed
            }
            if result > 0 { return }
        }
    }

    public static func write(_ payload: Data, to fd: Int32, deadline: ContinuousClock.Instant) throws {
        guard payload.count <= maxFrameBytes else { throw Failure.invalidFrame }
        var length = UInt32(payload.count).bigEndian
        var frame = Data(bytes: &length, count: 4)
        frame.append(payload)
        var offset = 0
        while offset < frame.count {
            try wait(fd, events: Int16(POLLOUT), deadline: deadline)
            let written = frame.withUnsafeBytes { bytes in
                Darwin.send(fd, bytes.baseAddress!.advanced(by: offset), frame.count - offset, 0)
            }
            if written < 0 {
                if errno == EAGAIN || errno == EINTR { continue }
                throw Failure.closed
            }
            guard written > 0 else { throw Failure.closed }
            offset += written
        }
    }

    public static func read(_ fd: Int32, deadline: ContinuousClock.Instant) throws -> Data {
        let header = try readExactly(4, from: fd, deadline: deadline)
        let length = header.reduce(0) { ($0 << 8) | Int($1) }
        guard length > 0, length <= maxFrameBytes else { throw Failure.invalidFrame }
        return try readExactly(length, from: fd, deadline: deadline)
    }

    private static func readExactly(_ count: Int, from fd: Int32, deadline: ContinuousClock.Instant) throws -> Data {
        var result = Data()
        result.reserveCapacity(count)
        var buffer = [UInt8](repeating: 0, count: min(count, 64 * 1024))
        while result.count < count {
            try wait(fd, events: Int16(POLLIN), deadline: deadline)
            let wanted = min(buffer.count, count - result.count)
            let received = Darwin.recv(fd, &buffer, wanted, 0)
            if received < 0 {
                if errno == EAGAIN || errno == EINTR { continue }
                throw Failure.closed
            }
            guard received > 0 else { throw Failure.closed }
            result.append(contentsOf: buffer.prefix(received))
        }
        return result
    }
}
