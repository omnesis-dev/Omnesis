// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Network

/// What the browser shows once the sign-in has come back.
public struct DesktopSignInPage: Sendable {
    public let title: String
    public let text: String

    public init(title: String, text: String) {
        self.title = title
        self.text = text
    }

    /// The page holds no script and names no address.
    var html: String {
        func escape(_ text: String) -> String {
            text.unicodeScalars.map { "&<>\"'".unicodeScalars.contains($0) ? "&#\($0.value);" : String($0) }.joined()
        }
        return "<!doctype html><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width\">"
            + "<title>\(escape(title))</title><style>:root{color-scheme:light dark}"
            + "body{font:17px/1.5 system-ui,sans-serif;max-width:32rem;margin:20vh auto 0;padding:0 1.5rem}"
            + "h1{font-size:1.5rem}</style><h1>\(escape(title))</h1><p>\(escape(text))</p>"
    }
}

/// Listens on this Mac for the redirect that ends one sign-in, answers the browser with a static page
/// and hands over what came back. Everything it holds is confined to `queue`.
public final class DesktopSignInCatcher: @unchecked Sendable {
    public struct Pages: Sendable {
        let done: DesktopSignInPage
        let refused: DesktopSignInPage

        public init(done: DesktopSignInPage, refused: DesktopSignInPage) {
            self.done = done
            self.refused = refused
        }
    }

    private static let largestRequest = 16384
    private static let mostConnections = 16
    private static let readTimeout: TimeInterval = 10
    private static let bindTimeout: TimeInterval = 5
    private static let head = Data("\r\n\r\n".utf8)
    private static let leaving = LeavingListeners()

    public let plan: DesktopSignInPlan
    private let pages: Pages
    private let queue = DispatchQueue(label: "dev.omnesis.desktop.sign-in-return")
    private var listeners: [NWListener] = []
    private var connections: [ObjectIdentifier: NWConnection] = [:]
    private var closed = false
    private let results: AsyncStream<DesktopSignInReturn>
    private let settle: AsyncStream<DesktopSignInReturn>.Continuation

    private init(plan: DesktopSignInPlan, pages: Pages) {
        self.plan = plan
        self.pages = pages
        (results, settle) = AsyncStream.makeStream(bufferingPolicy: .bufferingOldest(1))
    }

    /// Nil when the address is taken. A collector on this Mac holds it for a sign-in of its own, so a
    /// taken address needs no message: that collector is already waiting there.
    ///
    /// `localhost` is both an IPv4 and an IPv6 address and a browser may try either, so both have to be
    /// free. A Mac without IPv6 has only the first.
    public static func start(plan: DesktopSignInPlan, pages: Pages, lifetime: TimeInterval = 15 * 60) async -> DesktopSignInCatcher? {
        await leaving.gone(from: plan.port, within: bindTimeout)
        let catcher = DesktopSignInCatcher(plan: plan, pages: pages)
        let hosts: [NWEndpoint.Host] = switch plan.host {
        case "localhost": [.ipv4(.loopback), .ipv6(.loopback)]
        case "[::1]": [.ipv6(.loopback)]
        default: [.ipv4(.loopback)]
        }
        for (index, host) in hosts.enumerated() {
            guard let failure = await catcher.listen(on: host) else { continue }
            if index > 0, failure != .EADDRINUSE, failure != .EACCES { continue }
            catcher.close()
            return nil
        }
        catcher.queue.asyncAfter(deadline: .now() + lifetime) { [weak catcher] in catcher?.stop() }
        return catcher
    }

    /// The first redirect that belongs to this sign-in, or nil once closed or out of time.
    public func result() async -> DesktopSignInReturn? {
        await results.first { _ in true }
    }

    /// Stops listening. The address is free a moment later; the next `start` waits for that.
    public func close() {
        queue.sync { stop() }
    }

    deinit {
        listeners.forEach { Self.leaving.cancel($0, on: plan.port) }
    }

    private func stop() {
        guard !closed else { return }
        closed = true
        settle.finish()
        listeners.forEach { Self.leaving.cancel($0, on: plan.port) }
        listeners = []
        // The page that ended the sign-in may still be on its way to the browser.
        queue.asyncAfter(deadline: .now() + 0.5) {
            self.connections.values.forEach { $0.cancel() }
            self.connections = [:]
        }
    }

    /// Nil once this Mac listens on `host`, else why it cannot.
    private func listen(on host: NWEndpoint.Host) async -> POSIXErrorCode? {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: host, port: NWEndpoint.Port(rawValue: plan.port)!)
        parameters.requiredInterfaceType = .loopback
        // A sign-in started again right after one that ended here finds its last connections still closing.
        parameters.allowLocalEndpointReuse = true
        guard let listener = try? NWListener(using: parameters) else { return .EADDRNOTAVAIL }
        return await withCheckedContinuation { continuation in
            var waiting: CheckedContinuation<POSIXErrorCode?, Never>? = continuation
            let finish: (POSIXErrorCode?) -> Void = { [weak self] failure in
                guard let resume = waiting else { return }
                waiting = nil
                if failure == nil { self?.listeners.append(listener) } else { listener.cancel() }
                resume.resume(returning: failure)
            }
            listener.stateUpdateHandler = { [weak self] state in
                switch state {
                case .ready: finish(nil)
                case .waiting(let error), .failed(let error):
                    if waiting == nil { self?.stop() } else { finish(Self.reason(error)) }
                case .cancelled: finish(.ECANCELED)
                default: break
                }
            }
            listener.newConnectionHandler = { [weak self] connection in self?.accept(connection) }
            listener.start(queue: queue)
            queue.asyncAfter(deadline: .now() + Self.bindTimeout) { finish(.ETIMEDOUT) }
        }
    }

    private static func reason(_ error: NWError) -> POSIXErrorCode {
        if case .posix(let code) = error { code } else { .EADDRNOTAVAIL }
    }

    private func accept(_ connection: NWConnection) {
        guard !closed, connections.count < Self.mostConnections else { return connection.cancel() }
        let id = ObjectIdentifier(connection)
        connections[id] = connection
        connection.stateUpdateHandler = { [weak self] state in
            switch state {
            case .failed: connection.cancel()
            case .cancelled: self?.connections[id] = nil
            default: break
            }
        }
        connection.start(queue: queue)
        queue.asyncAfter(deadline: .now() + Self.readTimeout) { [weak connection] in connection?.cancel() }
        read(connection, Data())
    }

    private func read(_ connection: NWConnection, _ received: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: Self.largestRequest) { [weak self] data, _, ended, error in
            guard let self else { return connection.cancel() }
            let request = received + (data ?? Data())
            if let end = request.range(of: Self.head), end.lowerBound <= Self.largestRequest {
                answer(connection, request[..<end.lowerBound])
            } else if ended || error != nil || request.count > Self.largestRequest {
                connection.cancel()
            } else {
                read(connection, request)
            }
        }
    }

    private func answer(_ connection: NWConnection, _ head: Data) {
        let returned = Self.request(head).flatMap {
            DesktopSignInReturn(plan, method: $0.method, host: $0.host, target: $0.target)
        }
        let body = switch returned {
        case .code: pages.done.html
        case .refused: pages.refused.html
        case nil: ""
        }
        let response = [
            returned == nil ? "HTTP/1.1 404 Not Found" : "HTTP/1.1 200 OK",
            "Content-Type: text/html; charset=utf-8",
            "Content-Length: \(body.utf8.count)",
            "Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'",
            "Cache-Control: no-store",
            "Referrer-Policy: no-referrer",
            "X-Content-Type-Options: nosniff",
            "Connection: close",
            "", body,
        ].joined(separator: "\r\n")
        connection.send(
            content: Data(response.utf8),
            contentContext: .finalMessage,
            isComplete: true,
            completion: .contentProcessed { _ in connection.cancel() }
        )
        if let returned { settle.yield(returned) }
    }

    private static func request(_ head: Data) -> (method: String, host: String?, target: String)? {
        guard let text = String(data: head, encoding: .utf8) else { return nil }
        let lines = text.components(separatedBy: "\r\n")
        let start = lines[0].split(separator: " ", omittingEmptySubsequences: false).map(String.init)
        guard start.count == 3, start[2].hasPrefix("HTTP/1.") else { return nil }
        let hosts = lines.dropFirst().compactMap { line -> String? in
            let field = line.split(separator: ":", maxSplits: 1, omittingEmptySubsequences: false)
            guard field.count == 2, field[0].lowercased() == "host" else { return nil }
            return field[1].trimmingCharacters(in: .whitespaces)
        }
        return (start[0], hosts.count == 1 ? hosts[0] : nil, start[1])
    }
}

/// The listeners of sign-ins that are over but may still hold their address. Without waiting for them, a
/// sign-in started again at once would take this app for another one that holds it.
private final class LeavingListeners: @unchecked Sendable {
    private let lock = NSLock()
    private var ports: [ObjectIdentifier: UInt16] = [:]

    func cancel(_ listener: NWListener, on port: UInt16) {
        let id = ObjectIdentifier(listener)
        lock.withLock { ports[id] = port }
        // The handler keeps the listener, and with it its identity, until it is over.
        listener.stateUpdateHandler = { [self] state in
            guard case .cancelled = state else { return }
            lock.withLock { ports[id] = nil }
            listener.stateUpdateHandler = nil
        }
        listener.cancel()
    }

    func gone(from port: UInt16, within timeout: TimeInterval) async {
        let deadline = Date().addingTimeInterval(timeout)
        while lock.withLock({ ports.values.contains(port) }), Date() < deadline {
            try? await Task.sleep(for: .milliseconds(10))
        }
    }
}
