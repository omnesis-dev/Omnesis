// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
import Network
@testable import OmnesisDesktop
import XCTest

/// The library closes a connection that has waited a few seconds unused, and a change written to
/// one just then fails unread. These tests hold that a change never goes on a kept connection and is
/// never sent twice, while reads keep theirs.
final class DesktopLibrarySessionTests: XCTestCase {
    func testChangesGoOnConnectionsOfTheirOwnAndReadsKeepTheirs() async throws {
        let library = try await LoopbackLibrary.start()
        defer { library.stop() }
        let api = try library.api()

        let _: DesktopAPI.LooseReply = try await api.request("GET", "status")
        let _: DesktopAPI.LooseReply = try await api.request("GET", "status")
        try await api.mutate("PATCH", "admin/config", body: ["limit": 1])
        try await api.mutate("PATCH", "admin/config", body: ["limit": 2])
        try await api.mutate("DELETE", "admin/config/limit")
        let _: DesktopAPI.LooseReply = try await api.request("GET", "status")

        let seen = library.seen
        XCTAssertEqual(seen.map(\.method), ["GET", "GET", "PATCH", "PATCH", "DELETE", "GET"])
        let reads = seen.filter { $0.method == "GET" }.map(\.connection)
        let changes = seen.filter { $0.method != "GET" }.map(\.connection)
        XCTAssertEqual(Set(reads).count, 1, "reads keep one connection open between them: \(seen)")
        XCTAssertEqual(Set(changes).count, changes.count, "each change has a connection of its own: \(seen)")
        XCTAssertTrue(Set(changes).isDisjoint(with: reads), "no change goes on a read's connection: \(seen)")
    }

    func testAChangeWhoseConnectionEndsIsNotSentAgain() async throws {
        let library = try await LoopbackLibrary.start()
        defer { library.stop() }
        let api = try library.api()
        let _: DesktopAPI.LooseReply = try await api.request("GET", "status")

        do {
            try await api.mutate("POST", "lost", body: ["note": "once"])
            XCTFail("a change whose connection ended unanswered must fail")
        } catch {}

        XCTAssertEqual(library.seen.filter { $0.path == "/lost" }.count, 1, "the change was sent once: \(library.seen)")
    }

    func testStreamingReadsUseTheKeptSession() throws {
        let reads = URLSession(configuration: .ephemeral)
        defer { reads.invalidateAndCancel() }
        XCTAssertTrue(DesktopLibrarySession(reads: reads).streamingSession === reads)
    }
}

/// A library on a loopback port that answers `{}` to everything over HTTP/1.1 keep-alive, except a
/// request to `/lost`, whose connection it resets unanswered. It records which connection carried
/// each request.
private final class LoopbackLibrary: @unchecked Sendable {
    struct Request: Equatable, CustomStringConvertible {
        let method: String
        let path: String
        let connection: Int
        var description: String {
            "\(method) \(path) on \(connection)"
        }
    }

    private let listener: NWListener
    private let queue = DispatchQueue(label: "loopback-library")
    private let lock = NSLock()
    private var requests: [Request] = []
    private var connections = 0

    var seen: [Request] {
        lock.withLock { requests }
    }

    private init() throws {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        listener = try NWListener(using: parameters)
    }

    static func start() async throws -> LoopbackLibrary {
        let library = try LoopbackLibrary()
        try await library.listen()
        return library
    }

    func api() throws -> DesktopAPI {
        guard let port = listener.port?.rawValue else { throw URLError(.cannotConnectToHost) }
        let connection = try JSONDecoder().decode(
            DesktopConnection.self,
            from: Data(#"{"url":"http://127.0.0.1:\#(port)","token":"invented-token"}"#.utf8)
        )
        return try DesktopAPI(connection: connection)
    }

    func stop() {
        listener.cancel()
    }

    private func listen() async throws {
        listener.newConnectionHandler = { [weak self] connection in
            guard let self else { return }
            let id = lock.withLock {
                self.connections += 1
                return self.connections
            }
            connection.start(queue: queue)
            receive(on: connection, id: id, buffer: Data())
        }
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            listener.stateUpdateHandler = { [listener] state in
                switch state {
                case .ready:
                    listener.stateUpdateHandler = nil
                    continuation.resume()
                case let .failed(error):
                    listener.stateUpdateHandler = nil
                    continuation.resume(throwing: error)
                default:
                    break
                }
            }
            listener.start(queue: queue)
        }
    }

    private func receive(on connection: NWConnection, id: Int, buffer: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, complete, error in
            guard let self else { return }
            var buffer = buffer + (data ?? Data())
            while let request = Self.take(&buffer) {
                lock.withLock { self.requests.append(Request(method: request.method, path: request.path, connection: id)) }
                if request.path == "/lost" {
                    connection.forceCancel()
                    return
                }
                let answer = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}"
                connection.send(content: Data(answer.utf8), completion: .contentProcessed { _ in })
            }
            if complete || error != nil {
                connection.cancel()
            } else {
                receive(on: connection, id: id, buffer: buffer)
            }
        }
    }

    /// The first whole request in `buffer`, removed from it.
    private static func take(_ buffer: inout Data) -> (method: String, path: String)? {
        guard let end = buffer.range(of: Data("\r\n\r\n".utf8)),
              let head = String(data: buffer[buffer.startIndex ..< end.lowerBound], encoding: .utf8) else { return nil }
        let lines = head.components(separatedBy: "\r\n")
        let length = lines.dropFirst().compactMap { line -> Int? in
            let parts = line.split(separator: ":", maxSplits: 1)
            guard parts.count == 2, parts[0].lowercased() == "content-length" else { return nil }
            return Int(parts[1].trimmingCharacters(in: .whitespaces))
        }.first ?? 0
        guard buffer.distance(from: end.upperBound, to: buffer.endIndex) >= length else { return nil }
        buffer = Data(buffer[buffer.index(end.upperBound, offsetBy: length)...])
        let words = (lines.first ?? "").split(separator: " ")
        guard words.count >= 2 else { return nil }
        return (String(words[0]), String(words[1]))
    }
}
