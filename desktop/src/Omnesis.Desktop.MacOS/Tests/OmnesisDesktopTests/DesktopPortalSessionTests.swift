// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

final class DesktopPortalSessionTests: XCTestCase {
    func testJoinedEditsUseThePairedHTTPSOriginInsteadOfTheBearerProxy() async throws {
        let fixture = try PortalFixture(joined: true) { request in
            request.url?.path == "/portal/api/login" ? .login(cookie: "s1", csrf: "t1") : .json("{}")
        }
        defer { fixture.cleanup() }
        try await fixture.api.ownerMutate("PATCH", "admin/access/levels/l1", body: ["expectedRevision": 1])
        try await fixture.api.ownerMutate("PATCH", "admin/privacy/policies/p1", body: ["name": "Policy"])
        let requests = fixture.requests
        XCTAssertEqual(requests.count, 3)
        XCTAssertEqual(fixture.api.connection.url.host, "127.0.0.1")
        for request in requests {
            XCTAssertEqual(request.url?.host, fixture.api.connection.capture?.url.host)
            XCTAssertEqual(request.url?.scheme, "https")
            XCTAssertNil(request.value(forHTTPHeaderField: "Authorization"))
        }
        XCTAssertEqual(requests.last?.value(forHTTPHeaderField: "X-Omnesis-CSRF"), "t1")
    }

    func testSignsInOnceThenSendsTheSessionAndItsTokenWithoutTheBearer() async throws {
        let fixture = try PortalFixture { request in
            switch request.url?.path {
            case "/portal/api/login": .login(cookie: "s1", csrf: "t1")
            case "/admin/access/levels/l1": .json(#"{"level":{}}"#)
            default: .status(404)
            }
        }
        defer { fixture.cleanup() }
        try await fixture.api.ownerMutate("PATCH", "admin/access/levels/l1", body: ["expectedRevision": 1])
        let _: DesktopAPI.LooseReply = try await fixture.api.ownerRequest(
            "PATCH", "admin/access/levels/l1", body: ["expectedRevision": 2]
        )
        let requests = fixture.requests
        XCTAssertEqual(requests.map { $0.url?.path }, ["/portal/api/login", "/admin/access/levels/l1", "/admin/access/levels/l1"])
        let login = try XCTUnwrap(requests.first)
        XCTAssertNil(login.value(forHTTPHeaderField: "Authorization"))
        XCTAssertEqual(
            try JSONSerialization.jsonObject(with: XCTUnwrap(PortalFixture.body(login))) as? [String: String],
            ["token": "invented-token"]
        )
        for change in requests.dropFirst() {
            XCTAssertEqual(change.value(forHTTPHeaderField: "Cookie"), "__omnesis_session=s1")
            XCTAssertEqual(change.value(forHTTPHeaderField: "X-Omnesis-CSRF"), "t1")
            XCTAssertNil(change.value(forHTTPHeaderField: "Authorization"), "A bearer token is never sent beside the session")
        }
    }

    func testAnExpiredSessionIsReplacedOnceAndTheRequestSentAgain() async throws {
        let logins = Counter()
        let fixture = try PortalFixture { request in
            switch request.url?.path {
            case "/portal/api/login":
                let number = logins.next()
                return .login(cookie: "s\(number)", csrf: "t\(number)")
            default:
                return request.value(forHTTPHeaderField: "Cookie") == "__omnesis_session=s1" ? .status(401) : .json(#"{"revoked":true}"#)
            }
        }
        defer { fixture.cleanup() }
        struct Revoked: Decodable { let revoked: Bool }
        let reply: Revoked = try await fixture.api.ownerRequest(
            "POST", "portal/api/access/revoke", body: ["kind": "principal", "id": "a1"]
        )
        XCTAssertTrue(reply.revoked)
        XCTAssertEqual(fixture.requests.map { $0.url?.path }, [
            "/portal/api/login", "/portal/api/access/revoke", "/portal/api/login", "/portal/api/access/revoke",
        ])
    }

    func testARefusalIsReportedWithItsCodeAndNotRetried() async throws {
        let fixture = try PortalFixture { request in
            request.url?.path == "/portal/api/login" ? .login(cookie: "s1", csrf: "t1") : .status(409, #"{"error":"stale-revision"}"#)
        }
        defer { fixture.cleanup() }
        do {
            try await fixture.api.ownerMutate("PATCH", "admin/access/levels/l1", body: ["expectedRevision": 1])
            XCTFail("A refusal must throw")
        } catch DesktopAPIError.refusal(let status, let code, _) {
            XCTAssertEqual(status, 409)
            XCTAssertEqual(code, "stale-revision")
        }
        XCTAssertEqual(fixture.requests.count, 2)
    }

    func testARefusedSignInIsReported() async throws {
        let fixture = try PortalFixture { _ in .status(401, #"{"error":"Invalid token"}"#) }
        defer { fixture.cleanup() }
        do {
            try await fixture.api.ownerMutate("DELETE", "admin/access/levels/l1")
            XCTFail("A refused sign-in must throw")
        } catch DesktopAPIError.refusal(let status, _, _) {
            XCTAssertEqual(status, 401)
        }
        XCTAssertEqual(fixture.requests.map { $0.url?.path }, ["/portal/api/login"])
    }

    func testAForbiddenSessionIsReplacedOnceAndASecondRefusalReported() async throws {
        let fixture = try PortalFixture { request in
            request.url?.path == "/portal/api/login" ? .login(cookie: "s1", csrf: "t1") : .status(403, #"{"error":"forbidden"}"#)
        }
        defer { fixture.cleanup() }
        do {
            try await fixture.api.ownerMutate("PATCH", "admin/privacy/policies/p1", body: ["name": "Household"])
            XCTFail("A second refusal must throw")
        } catch DesktopAPIError.refusal(let status, _, _) {
            XCTAssertEqual(status, 403)
        }
        XCTAssertEqual(fixture.requests.map { $0.url?.path }, [
            "/portal/api/login", "/admin/privacy/policies/p1", "/portal/api/login", "/admin/privacy/policies/p1",
        ])
    }

    func testConcurrentChangesShareOneSignIn() async throws {
        let fixture = try PortalFixture { request in
            request.url?.path == "/portal/api/login" ? .login(cookie: "s1", csrf: "t1") : .json("{}")
        }
        defer { fixture.cleanup() }
        let api = fixture.api
        try await withThrowingTaskGroup(of: Void.self) { group in
            for index in 0 ..< 4 {
                group.addTask { try await api.ownerMutate("DELETE", "admin/access/levels/l\(index)") }
            }
            try await group.waitForAll()
        }
        XCTAssertEqual(fixture.requests.filter { $0.url?.path == "/portal/api/login" }.count, 1)
        XCTAssertEqual(fixture.requests.count, 5)
    }

    func testAPathOutsideTheLibraryIsRefusedBeforeSigningIn() async throws {
        let fixture = try PortalFixture { _ in .json("{}") }
        defer { fixture.cleanup() }
        for path in ["/admin/access", "https://elsewhere.example.org/admin"] {
            do {
                try await fixture.api.ownerMutate("DELETE", path)
                XCTFail("\(path) must be refused")
            } catch DesktopAPIError.message {}
        }
        XCTAssertTrue(fixture.requests.isEmpty)
    }
}

private final class Counter: @unchecked Sendable {
    private let lock = NSLock()
    private var value = 0
    func next() -> Int {
        lock.withLock {
            value += 1
            return value
        }
    }
}

/// A library that answers portal-session requests from a script, keyed by a host of its own.
final class PortalFixture: @unchecked Sendable {
    enum Reply {
        case login(cookie: String, csrf: String)
        case json(String)
        case picture(Data)
        /// A saved backup or export.
        case archive(Data)
        case status(Int, String = "{}")
        /// Server-sent events: what has been sent so far, on an answer that stays open.
        case events(String)
        /// An answer that does not come.
        case held
        /// No answer, because the library's computer can't be reached.
        case unreachable
    }

    let api: DesktopAPI
    private let host: String
    private let session: URLSession
    private let lock = NSLock()
    private var seen: [URLRequest] = []
    fileprivate let reply: (URLRequest) -> Reply

    init(joined: Bool = false, collectorDeviceId: String? = nil, reply: @escaping (URLRequest) -> Reply) throws {
        self.reply = reply
        host = "portal-\(UUID().uuidString.lowercased()).example.com"
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [PortalFixtureProtocol.self]
        session = URLSession(configuration: config)
        let pin = String(repeating: "a", count: 64)
        let remote = #"""
        {"url":"http://127.0.0.1:17922","token":"invented-token","capture":{
          "url":"https://\#(host)","fingerprint":"\#(pin)","spkiFingerprint":"\#(pin)"}}
        """#
        let collector = collectorDeviceId.map { #","collectorDeviceId":"\#($0)""# } ?? ""
        let connection = try JSONDecoder().decode(
            DesktopConnection.self,
            from: Data((joined ? remote : #"{"url":"https://\#(host)","token":"invented-token"\#(collector)}"#).utf8)
        )
        api = try DesktopAPI(connection: connection, sessionOverride: session)
        PortalFixtureProtocol.fixtures.withLock { $0[host] = self }
    }

    var requests: [URLRequest] {
        lock.withLock { seen }
    }

    fileprivate func record(_ request: URLRequest) {
        lock.withLock { seen.append(request) }
    }

    func cleanup() {
        session.invalidateAndCancel()
        PortalFixtureProtocol.fixtures.withLock { $0[host] = nil }
    }

    static func body(_ request: URLRequest) -> Data? {
        if let body = request.httpBody { return body }
        guard let stream = request.httpBodyStream else { return nil }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let count = stream.read(&buffer, maxLength: buffer.count)
            if count <= 0 { break }
            data.append(buffer, count: count)
        }
        return data
    }
}

private final class PortalFixtureProtocol: URLProtocol {
    static let fixtures = Locked<[String: PortalFixture]>([:])

    override class func canInit(with _: URLRequest) -> Bool {
        true
    }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest {
        request
    }

    override func startLoading() {
        guard let url = request.url, let host = url.host,
              let fixture = Self.fixtures.withLock({ $0[host] }) else {
            client?.urlProtocol(self, didFailWithError: URLError(.unsupportedURL))
            return
        }
        var recorded = request
        recorded.httpBody = PortalFixture.body(request)
        fixture.record(recorded)
        let reply = fixture.reply(recorded)
        var open = false
        let (status, body, headers): (Int, Data, [String: String])
        switch reply {
        case .held: return
        case .unreachable:
            client?.urlProtocol(self, didFailWithError: URLError(.cannotConnectToHost))
            return
        case .events(let text):
            (status, body, headers) = (200, Data(text.utf8), ["Content-Type": "text/event-stream"])
            open = true
        case .login(let cookie, let csrf):
            (status, body, headers) = (
                200,
                Data(#"{"ok":true,"scopes":["admin"],"csrfToken":"\#(csrf)"}"#.utf8),
                ["Set-Cookie": "__omnesis_session=\(cookie); Path=/; HttpOnly; Secure; SameSite=Lax"]
            )
        case .json(let text): (status, body, headers) = (200, Data(text.utf8), [:])
        case .picture(let png): (status, body, headers) = (200, png, ["Content-Type": "image/png"])
        case .archive(let tar): (status, body, headers) = (200, tar, ["Content-Type": "application/x-tar"])
        case .status(let code, let text): (status, body, headers) = (code, Data(text.utf8), [:])
        }
        let response = HTTPURLResponse(
            url: url, statusCode: status, httpVersion: "HTTP/1.1",
            headerFields: headers.merging(["Content-Type": "application/json"]) { first, _ in first }
        )!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: body)
        if !open { client?.urlProtocolDidFinishLoading(self) }
    }

    override func stopLoading() {}
}

/// A value shared with URL loading threads.
final class Locked<Value>: @unchecked Sendable {
    private let lock = NSLock()
    private var value: Value
    init(_ value: Value) {
        self.value = value
    }

    func withLock<T>(_ body: (inout Value) -> T) -> T {
        lock.lock()
        defer { lock.unlock() }
        return body(&value)
    }
}
