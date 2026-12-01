// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import Omnesis
import XCTest

/// The first request after a background wake can be refused by the session's own loopback
/// endpoint, which iOS closed while the app was suspended. That refusal is repaired and the
/// request sent once more; nothing else is retried.
final class RouteHealingSessionTests: XCTestCase {
    private let request = URLRequest(url: URL(string: "https://gateway.example.test/sync-state/source%3Alocal")!)

    override func setUp() {
        super.setUp()
        ScriptedRouteProtocol.reset()
    }

    func testARefusedRequestIsSentAgainOnceTheRouteIsRepaired() async throws {
        ScriptedRouteProtocol.script([.failure(.cannotConnectToHost), .success(Data("{\"ok\":true}".utf8))])
        let routing = ScriptedRouting(serving: true)

        let (data, response) = try await RouteHealingSession(session: routing.makeSession()).data(for: request)

        XCTAssertEqual(String(data: data, encoding: .utf8), "{\"ok\":true}")
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        XCTAssertEqual(routing.verifications, 1)
        XCTAssertEqual(ScriptedRouteProtocol.sent, [request.url, request.url])
    }

    func testARouteThatCannotBeRepairedReturnsTheRefusalWithoutResending() async throws {
        ScriptedRouteProtocol.script([.failure(.cannotConnectToHost), .success(Data())])
        let routing = ScriptedRouting(serving: false)

        await assertFails(with: .cannotConnectToHost, RouteHealingSession(session: routing.makeSession()))

        XCTAssertEqual(routing.verifications, 1)
        XCTAssertEqual(ScriptedRouteProtocol.sent.count, 1)
    }

    func testASecondRefusalIsReturnedRatherThanRetriedAgain() async throws {
        ScriptedRouteProtocol.script([.failure(.cannotConnectToHost), .failure(.cannotConnectToHost), .success(Data())])
        let routing = ScriptedRouting(serving: true)

        await assertFails(with: .cannotConnectToHost, RouteHealingSession(session: routing.makeSession()))

        XCTAssertEqual(routing.verifications, 1)
        XCTAssertEqual(ScriptedRouteProtocol.sent.count, 2)
    }

    func testFailuresThatMaySendTheRequestAreNeverRetried() async throws {
        for code in [URLError.Code.timedOut, .networkConnectionLost, .secureConnectionFailed] {
            ScriptedRouteProtocol.reset()
            ScriptedRouteProtocol.script([.failure(code), .success(Data())])
            let routing = ScriptedRouting(serving: true)

            await assertFails(with: code, RouteHealingSession(session: routing.makeSession()))

            XCTAssertEqual(routing.verifications, 0, "\(code)")
            XCTAssertEqual(ScriptedRouteProtocol.sent.count, 1, "\(code)")
        }
    }

    func testASessionWithoutARouteReturnsTheRefusal() async throws {
        ScriptedRouteProtocol.script([.failure(.cannotConnectToHost), .success(Data())])
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ScriptedRouteProtocol.self]
        let session = URLSession(configuration: configuration)
        defer { session.invalidateAndCancel() }

        await assertFails(with: .cannotConnectToHost, RouteHealingSession(session: session))

        XCTAssertEqual(ScriptedRouteProtocol.sent.count, 1)
    }

    private func assertFails(
        with code: URLError.Code, _ session: RouteHealingSession, file: StaticString = #filePath, line: UInt = #line
    ) async {
        do {
            _ = try await session.data(for: request)
            XCTFail("Expected \(code)", file: file, line: line)
        } catch {
            XCTAssertEqual((error as? URLError)?.code, code, file: file, line: line)
        }
        session.session.invalidateAndCancel()
    }
}

/// A routed session's owner whose repair answers as scripted.
private final class ScriptedRouting: NSObject, URLSessionDelegate, GatewaySocketRouting, @unchecked Sendable {
    private let lock = NSLock()
    private let serving: Bool
    private var count = 0

    init(serving: Bool) {
        self.serving = serving
    }

    var verifications: Int {
        lock.withLock { count }
    }

    func makeSession() -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ScriptedRouteProtocol.self]
        return URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
    }

    var session: URLSession {
        .shared
    }

    var connectionPath: GatewayConnectionPath? {
        nil
    }

    func observeRoutePath(_ callback: @escaping @Sendable (GatewayConnectionPath) -> Void) -> UUID? {
        nil
    }

    func removeRoutePathObserver(_ id: UUID) {}

    func directPathAvailable() async -> Bool {
        false
    }

    func updateCandidates(_ candidates: [GatewayDirectCandidate]) throws {}

    func retireRouting() {}

    func verifyRouting() async -> Bool {
        lock.withLock { count += 1 }
        return serving
    }
}

/// Answers each request with the next scripted outcome and records what was sent.
private final class ScriptedRouteProtocol: URLProtocol, @unchecked Sendable {
    enum Outcome {
        case failure(URLError.Code)
        case success(Data)
    }

    private nonisolated(unsafe) static var outcomes: [Outcome] = []
    private nonisolated(unsafe) static var requests: [URL?] = []
    private static let lock = NSLock()

    static func reset() {
        lock.withLock {
            outcomes = []
            requests = []
        }
    }

    static func script(_ next: [Outcome]) {
        lock.withLock { outcomes = next }
    }

    static var sent: [URL?] {
        lock.withLock { requests }
    }

    override static func canInit(with request: URLRequest) -> Bool {
        true
    }

    override static func canonicalRequest(for request: URLRequest) -> URLRequest {
        request
    }

    override func startLoading() {
        let outcome = Self.lock.withLock { () -> Outcome in
            Self.requests.append(request.url)
            return Self.outcomes.isEmpty ? .failure(.unknown) : Self.outcomes.removeFirst()
        }
        switch outcome {
        case .failure(let code):
            client?.urlProtocol(self, didFailWithError: URLError(code))
        case .success(let data):
            let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: nil)!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        }
    }

    override func stopLoading() {}
}
