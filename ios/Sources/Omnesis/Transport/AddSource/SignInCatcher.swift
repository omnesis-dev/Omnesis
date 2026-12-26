// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Network

/// Listens on this phone for the redirect that ends one sign-in.
///
/// It answers on the loopback address only, to requests that carry the
/// sign-in's own `state`; anything else gets a 404 and the wait goes on.
final class SignInCatcher: @unchecked Sendable {
    /// What the browser shows once the sign-in is back.
    struct Page: Sendable {
        var title: String
        var text: String
    }

    struct Pages: Sendable {
        var done: Page
        var refused: Page
    }

    private enum Binding { case ready, taken, unavailable }

    private static let maxHeader = 16384
    private static let maxConnections = 16
    private static let readTimeout: TimeInterval = 10
    private static let bindTimeout: TimeInterval = 3
    static let lifetime: TimeInterval = 15 * 60

    private let plan: SignInCatchPlan
    private let pages: Pages
    private let onReturn: @Sendable (SignInReturn) -> Void
    private let queue = DispatchQueue(label: "dev.omnesis.sign-in-catcher")
    // Everything below is touched on `queue` only.
    private var listeners: [NWListener] = []
    private var connections: [ObjectIdentifier: NWConnection] = [:]
    /// The connections that have not asked for anything yet.
    private var silent: Set<ObjectIdentifier> = []
    private var isBack = false

    private init(plan: SignInCatchPlan, pages: Pages, onReturn: @escaping @Sendable (SignInReturn) -> Void) {
        self.plan = plan
        self.pages = pages
        self.onReturn = onReturn
    }

    /// Starts listening, or answers nil when the address is taken.
    ///
    /// `localhost` is both an IPv4 and an IPv6 address and a browser may try
    /// either, so both have to be free. A phone without IPv6 has only the first.
    static func listen(
        for plan: SignInCatchPlan,
        pages: Pages,
        lifetime: TimeInterval = SignInCatcher.lifetime,
        onReturn: @escaping @Sendable (SignInReturn) -> Void
    ) async
        -> SignInCatcher? {
        let catcher = SignInCatcher(plan: plan, pages: pages, onReturn: onReturn)
        let hosts: [NWEndpoint.Host] = switch plan.host {
        case "localhost": [.ipv4(.loopback), .ipv6(.loopback)]
        case "[::1]": [.ipv6(.loopback)]
        default: [.ipv4(.loopback)]
        }
        for (index, host) in hosts.enumerated() {
            switch await catcher.bind(host) {
            case .ready: continue
            case .unavailable where index > 0: continue
            case .taken, .unavailable:
                await catcher.close()
                return nil
            }
        }
        catcher.queue.asyncAfter(deadline: .now() + lifetime) { [weak catcher] in catcher?.stop() }
        return catcher
    }

    /// Stops listening, and returns once the address is free again. A request
    /// already here is still read and answered.
    func close() async {
        for listener in queue.sync(execute: { listeners }) {
            await withCheckedContinuation { closed in
                queue.async { [self] in
                    var waiting: CheckedContinuation<Void, Never>? = closed
                    func settle() {
                        waiting?.resume()
                        waiting = nil
                    }
                    if case .cancelled = listener.state { settle() }
                    listener.stateUpdateHandler = { if case .cancelled = $0 { settle() } }
                    listener.cancel()
                    queue.asyncAfter(deadline: .now() + Self.bindTimeout) { settle() }
                }
            }
        }
        queue.sync { stop() }
    }

    private func stop() {
        listeners.forEach { $0.cancel() }
        listeners = []
        // A browser keeps the spare connections it opened, and would send the next
        // sign-in's redirect down one of them, to be turned away as not being this one's.
        silent.forEach { connections[$0]?.cancel() }
        silent = []
    }

    // MARK: - Listening

    private func bind(_ host: NWEndpoint.Host) async -> Binding {
        let parameters = NWParameters.tcp
        // The connections of the sign-in before this one may still be draining.
        parameters.allowLocalEndpointReuse = true
        parameters.requiredLocalEndpoint = .hostPort(host: host, port: NWEndpoint.Port(integerLiteral: plan.port))
        guard let listener = try? NWListener(using: parameters) else { return .unavailable }
        return await withCheckedContinuation { result in
            queue.async { [self] in
                listeners.append(listener)
                var waiting: CheckedContinuation<Binding, Never>? = result
                func settle(_ binding: Binding) {
                    waiting?.resume(returning: binding)
                    waiting = nil
                }
                listener.newConnectionHandler = { [weak self] in self?.accept($0) }
                listener.stateUpdateHandler = { state in
                    switch state {
                    case .ready: settle(.ready)
                    case .failed(let error), .waiting(let error): settle(Self.meaning(of: error))
                    case .cancelled: settle(.unavailable)
                    default: break
                    }
                }
                listener.start(queue: queue)
                queue.asyncAfter(deadline: .now() + Self.bindTimeout) { settle(.unavailable) }
            }
        }
    }

    private static func meaning(of error: NWError) -> Binding {
        if case .posix(let code) = error, code == .EADDRINUSE || code == .EACCES { return .taken }
        return .unavailable
    }

    // MARK: - Requests

    private func accept(_ connection: NWConnection) {
        guard connections.count < Self.maxConnections else { return connection.cancel() }
        let id = ObjectIdentifier(connection)
        connections[id] = connection
        silent.insert(id)
        // The connection keeps the catcher until it is over, so a page being
        // sent outlives `close()`.
        connection.stateUpdateHandler = { [self] state in
            switch state {
            case .failed: connection.cancel()
            case .cancelled:
                connections[id] = nil
                silent.remove(id)
                connection.stateUpdateHandler = nil
            default: break
            }
        }
        connection.start(queue: queue)
        queue.asyncAfter(deadline: .now() + Self.readTimeout) { connection.cancel() }
        receive(on: connection, after: Data())
    }

    private func receive(on connection: NWConnection, after head: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: Self.maxHeader) { [self] data, _, isOver, error in
            silent.remove(ObjectIdentifier(connection))
            let head = head + (data ?? Data())
            // A browser that tries https first gives up at once and uses http.
            guard error == nil, head.count <= Self.maxHeader, head.first.map({ (0x41 ... 0x5A).contains($0) }) == true else {
                return connection.cancel()
            }
            if let end = head.range(of: Data("\r\n\r\n".utf8)) {
                answer(head[..<end.lowerBound], on: connection)
            } else if isOver {
                connection.cancel()
            } else {
                receive(on: connection, after: head)
            }
        }
    }

    private func answer(_ head: Data, on connection: NWConnection) {
        let back = read(head)
        let response: Data = switch back {
        case .code: Self.response(status: "200 OK", html: Self.html(pages.done))
        case .refused: Self.response(status: "200 OK", html: Self.html(pages.refused))
        case .ignored: Self.response(status: "404 Not Found", html: "")
        }
        connection.send(content: response, contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { error in
            if error == nil { self.hangUp(connection) } else { connection.cancel() }
        })
        guard back != .ignored, !isBack else { return }
        isBack = true
        onReturn(back)
    }

    /// Closes once the browser has: closing first could take back a page it has
    /// not read yet. A browser that never does is cut off by the read timeout.
    private func hangUp(_ connection: NWConnection) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: Self.maxHeader) { [self] _, _, isOver, error in
            if isOver || error != nil { connection.cancel() } else { hangUp(connection) }
        }
    }

    private func read(_ head: Data) -> SignInReturn {
        guard let lines = String(bytes: head, encoding: .utf8)?.components(separatedBy: "\r\n") else { return .ignored }
        let request = lines[0].split(separator: " ", omittingEmptySubsequences: false).map(String.init)
        guard request.count == 3, request[2].hasPrefix("HTTP/1.") else { return .ignored }
        let hosts = lines.dropFirst().compactMap { line -> String? in
            let halves = line.split(separator: ":", maxSplits: 1, omittingEmptySubsequences: false)
            guard halves.count == 2, halves[0].lowercased() == "host" else { return nil }
            return halves[1].trimmingCharacters(in: .whitespaces)
        }
        return plan.read(method: request[0], host: hosts.count == 1 ? hosts[0] : nil, target: request[1])
    }

    // MARK: - The page

    private static func response(status: String, html: String) -> Data {
        let body = Data(html.utf8)
        let head = [
            "HTTP/1.1 \(status)",
            "Content-Type: text/html; charset=utf-8",
            "Content-Length: \(body.count)",
            "Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'",
            "Cache-Control: no-store",
            "Referrer-Policy: no-referrer",
            "X-Content-Type-Options: nosniff",
            "Connection: close",
        ]
        return Data((head.joined(separator: "\r\n") + "\r\n\r\n").utf8) + body
    }

    /// The page holds no script and names no address.
    private static func html(_ page: Page) -> String {
        "<!doctype html><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width\">"
            + "<title>\(escape(page.title))</title><style>:root{color-scheme:light dark}"
            + "body{font:17px/1.5 system-ui,sans-serif;max-width:32rem;margin:20vh auto 0;padding:0 1.5rem}"
            + "h1{font-size:1.5rem}</style><h1>\(escape(page.title))</h1><p>\(escape(page.text))</p>"
    }

    private static func escape(_ text: String) -> String {
        let special: Set<Unicode.Scalar> = ["&", "<", ">", "\"", "'"]
        return text.unicodeScalars.map { special.contains($0) ? "&#\($0.value);" : String($0) }.joined()
    }
}
