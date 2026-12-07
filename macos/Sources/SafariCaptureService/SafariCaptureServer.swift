// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Darwin
import DesktopCore
import Foundation
import SafariCaptureLink

/// Listens on the capture socket in the app group's container and answers one request per
/// connection. A connection whose peer is neither Omnesis's Safari extension nor the Omnesis app
/// gets a refusal and nothing else; which operations each may use is the service's decision.
public final class SafariCaptureServer: @unchecked Sendable {
    public typealias Authorize = @Sendable (Int32) -> SafariCapturePeer?
    public typealias Handle = @Sendable ([String: Any], SafariCapturePeer?) async -> [String: Any]

    /// Enough for Safari's open tabs and the app at once; more waits in the listen backlog.
    static let maxConnections = 16
    static let requestTimeout: Duration = .seconds(10)
    /// A gateway request may take the bridge's own timeout, then the reply has to be written.
    static let replyTimeout: Duration = .seconds(30)

    private let listener: Int32
    private let path: URL
    private let handle: Handle
    private let authorize: Authorize
    private let lock = NSLock()
    private var stopped = false
    private var active = 0
    private var thread: Thread?

    /// Binds `path`, replacing a socket an earlier service left there. Anything else at that path
    /// is left alone and the service does not start.
    public init(path: URL, authorize: @escaping Authorize, handle: @escaping Handle) throws {
        self.path = path
        self.authorize = authorize
        self.handle = handle
        let directory = path.deletingLastPathComponent()
        if mkdir(directory.path, 0o700) != 0, errno != EEXIST { throw SafariCaptureLink.Failure.unsafePath }
        var existing = stat()
        if lstat(path.path, &existing) == 0 {
            guard existing.st_mode & S_IFMT == S_IFSOCK, existing.st_uid == getuid(),
                  unlink(path.path) == 0 else { throw SafariCaptureLink.Failure.unsafePath }
        }
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { throw SafariCaptureLink.Failure.closed }
        do {
            try SafariCaptureLink.configure(fd)
            let previous = umask(0o177)
            let bound = try SafariCaptureLink.address(path) { Darwin.bind(fd, $0, $1) }
            umask(previous)
            guard bound == 0, chmod(path.path, 0o600) == 0, listen(fd, 32) == 0 else { throw SafariCaptureLink.Failure.closed }
        } catch {
            Darwin.close(fd)
            throw error
        }
        listener = fd
        let thread = Thread { [weak self] in self?.acceptLoop() }
        thread.name = "dev.omnesis.desktop.safari-capture"
        self.thread = thread
        thread.start()
    }

    /// The service the background helper runs, at the group container's socket.
    public static func live(service: SafariCaptureService = .live()) throws -> SafariCaptureServer {
        try SafariCaptureServer(path: SafariCaptureLink.socketURL(), authorize: productionPeer) { request, peer in
            await service.handle(request, from: peer)
        }
    }

    /// The peer, from the code it runs: Omnesis's own Safari extension or the Omnesis app, both
    /// signed by this team and running from the installed app.
    public static let productionPeer: Authorize = { fd in
        if (try? DesktopBackgroundPeerTrust.peer(socket: fd, kind: .safariExtension)) != nil { return .safariExtension }
        if (try? DesktopBackgroundPeerTrust.peer(socket: fd, kind: .observer)) != nil { return .application }
        return nil
    }

    public func stop() {
        lock.lock()
        let first = !stopped
        stopped = true
        lock.unlock()
        guard first else { return }
        _ = shutdown(listener, SHUT_RDWR)
        var current = stat()
        if lstat(path.path, &current) == 0, current.st_mode & S_IFMT == S_IFSOCK { unlink(path.path) }
    }

    deinit {
        stop()
        Darwin.close(listener)
    }

    private var isStopped: Bool {
        lock.lock()
        defer { lock.unlock() }
        return stopped
    }

    private func acceptLoop() {
        while !isStopped {
            var descriptor = pollfd(fd: listener, events: Int16(POLLIN), revents: 0)
            let ready = Darwin.poll(&descriptor, 1, 250)
            if ready <= 0 { continue }
            let connection = accept(listener, nil, nil)
            guard connection >= 0 else { continue }
            guard admit() else {
                Darwin.close(connection)
                continue
            }
            Task.detached(priority: .utility) { [self] in
                await serve(connection)
                release()
            }
        }
    }

    private func admit() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard !stopped, active < Self.maxConnections else { return false }
        active += 1
        return true
    }

    private func release() {
        lock.lock()
        active -= 1
        lock.unlock()
    }

    private func serve(_ fd: Int32) async {
        defer { Darwin.close(fd) }
        guard (try? SafariCaptureLink.configure(fd)) != nil else { return }
        let peer = authorize(fd)
        let reply: [String: Any]
        do {
            let request = try SafariCaptureLink.read(fd, deadline: ContinuousClock.now.advanced(by: Self.requestTimeout))
            reply = try await handle(SafariCaptureLink.decode(request), peer)
        } catch {
            reply = SafariCaptureService.refused
        }
        // A gateway answer too large to pass on is the same, to the extension, as no answer.
        let data = (try? SafariCaptureLink.encode(reply)) ?? (try? SafariCaptureLink.encode(["ok": false, "reason": "network"]))
        guard let data else { return }
        try? SafariCaptureLink.write(data, to: fd, deadline: ContinuousClock.now.advanced(by: Self.replyTimeout))
    }
}
