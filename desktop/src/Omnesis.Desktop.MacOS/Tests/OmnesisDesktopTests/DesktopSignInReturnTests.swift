// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

/// What the app does with a sign-in the browser brings back to this Mac while another computer collects
/// the source: a scripted library, a real listener and real requests to it.
@MainActor
final class DesktopSignInReturnTests: XCTestCase {
    private static let state = "flow-1"

    func testTheCodeAndItsScopeGoToTheLibraryAndTheAppComesForward() async throws {
        let library = try library()
        defer { library.close() }
        let flow = try flow(library.api)
        var broughtForward = 0
        flow.bringForward = { broughtForward += 1 }
        let url = signInURL()
        await flow.catchReturn(of: url)
        let ignored = try await browse("code=stolen", state: "another")
        XCTAssertEqual(ignored, 404)
        XCTAssertFalse(flow.signInReturned)
        let answered = try await browse("code=4%2F0Ab&scope=read+write")
        XCTAssertEqual(answered, 200)
        try await wait { !library.script.posts.isEmpty }
        XCTAssertEqual(library.script.posts.map(\.path), ["/admin/auth-flows/flow-1/code"])
        XCTAssertEqual(library.script.posts.first?.body, ["code": "4/0Ab", "scope": "read write"])
        XCTAssertTrue(flow.signInReturned)
        XCTAssertEqual(broughtForward, 1)
        XCTAssertNil(flow.error)
        await flow.cancel()
    }

    func testACodeIsSentAgainUntilTheLibraryAnswers() async throws {
        let library = try library { attempt, path in path.hasSuffix("/code") && attempt < 3 ? 503 : 200 }
        defer { library.close() }
        let flow = try flow(library.api)
        flow.pollBackoff = { _ in .milliseconds(20) }
        let url = signInURL()
        await flow.catchReturn(of: url)
        _ = try await browse("code=abc")
        try await wait { library.script.posts.count == 3 }
        XCTAssertEqual(library.script.posts.compactMap { $0.body["code"] }, ["abc", "abc", "abc"])
        XCTAssertTrue(flow.signInReturned)
        await flow.cancel()
    }

    func testARefusalEndsTheSignInAndSaysWhetherThePersonDeclined() async throws {
        for (error, reason) in [("access_denied", "denied"), ("invalid_scope", "failed")] {
            let library = try library()
            defer { library.close() }
            let flow = try flow(library.api)
            let url = signInURL()
            await flow.catchReturn(of: url)
            _ = try await browse("error=\(error)")
            try await wait { !library.script.posts.isEmpty }
            XCTAssertEqual(library.script.posts.first?.path, "/admin/auth-flows/flow-1/cancel")
            XCTAssertEqual(library.script.posts.first?.body, ["reason": reason])
            XCTAssertEqual(flow.browserRefusal, reason == "denied" ? .declined : .ended)
            flow.auth = try JSONDecoder().decode(
                AuthSnapshot.self, from: Data(#"{"state":"error","errorDetail":{"code":"denied"}}"#.utf8)
            )
            XCTAssertEqual(flow.wasCancelled, reason == "denied", "The library says denied for both")
            XCTAssertTrue(flow.canRetryAuthentication)
            await flow.cancel()
        }
    }

    func testCancelLetsGoOfTheAddressAndALaterReturnChangesNothing() async throws {
        let library = try library()
        defer { library.close() }
        let flow = try flow(library.api)
        let url = signInURL()
        await flow.catchReturn(of: url)
        await flow.cancel()
        do {
            _ = try await browse("code=late")
            XCTFail("Nothing listens after a cancelled sign-in")
        } catch is URLError {}
        XCTAssertEqual(library.script.posts.map(\.path), ["/admin/auth-flows/flow-1/cancel"])
        flow.flowId = Self.state
        flow.auth = try asking()
        await flow.catchReturn(of: url)
        let answered = try await browse("code=second")
        XCTAssertEqual(answered, 200, "The same address serves the next try")
        await flow.cancel()
    }

    func testAPastedAddressIsReadBeforeItIsSent() async throws {
        let last = "http://localhost:\(Self.port)/cb?state=\(Self.state)"
        let cases: [(text: String, path: String?, body: [String: String])] = [
            ("\(last)&code=4%2F0Ab&scope=read", "code", ["code": "4/0Ab", "scope": "read"]),
            ("4%2F0Ab", "code", ["code": "4/0Ab"]),
            ("\(last)&error=access_denied", "cancel", ["reason": "denied"]),
            ("http://localhost:\(Self.port)/cb?state=another&code=abc", nil, [:]),
        ]
        let page = signInURL().absoluteString
        let challenge = ["kind": "redirect", "title": "Sign in", "url": page, "via": "loopback"]
        let snapshots: [(field: String, auth: [String: Any])] = [
            ("url", ["state": "awaiting-user", "pendingChallenge": ["id": "q", "expectsAnswer": true, "challenge": challenge]]),
            ("code", ["state": "awaiting-user", "authUrl": page]),
        ]
        for (field, auth) in snapshots {
            for each in cases {
                let library = try library()
                defer { library.close() }
                let flow = try flow(library.api)
                flow.auth = try JSONDecoder().decode(AuthSnapshot.self, from: JSONSerialization.data(withJSONObject: auth))
                flow.answer = [field: each.text]
                if field == "url" { await flow.submitAnswer() } else { await flow.submitLegacyCode() }
                XCTAssertEqual(library.script.posts.map(\.path), each.path.map { ["/admin/auth-flows/flow-1/\($0)"] } ?? [], each.text)
                XCTAssertEqual(library.script.posts.first?.body ?? [:], each.body, each.text)
                XCTAssertEqual(flow.answerFailure, each.path == nil ? DesktopSourceFlow.otherAddress : nil, each.text)
            }
        }
    }

    func testThisMacsOwnCollectorAndUnsuitablePagesAreLeftAlone() throws {
        let library = try library()
        defer { library.close() }
        XCTAssertTrue(try flow(library.api).catchesReturn(of: signInURL()))
        XCTAssertFalse(try flow(library.api, host: "local").catchesReturn(of: signInURL()))
        let elsewhere =
            try XCTUnwrap(URL(string: "https://accounts.example.com/authorize?state=s&redirect_uri=https%3A%2F%2Fexample.com%2Fcb"))
        XCTAssertFalse(try flow(library.api).catchesReturn(of: elsewhere))
    }

    /// A library that does not have sign-ins come back to this Mac, or is older, says nothing about it.
    func testASignInTheLibraryDoesNotLetComeBackIsNotListenedFor() async throws {
        let library = try library()
        defer { library.close() }
        for catchable in [false, nil] {
            let flow = try flow(library.api)
            flow.auth = try asking(catchable: catchable)
            let url = signInURL()
            XCTAssertFalse(flow.catchesReturn(of: url))
            var opened: [URL] = []
            let isOpen = await flow.openSignIn(at: url) { opened.append($0)
                return true
            }
            XCTAssertTrue(isOpen)
            XCTAssertEqual(opened, [url])
            do {
                _ = try await browse("code=abc")
                XCTFail("Nothing listens for a sign-in that ends on another computer")
            } catch is URLError {}
        }
        XCTAssertTrue(library.script.posts.isEmpty)
    }

    // MARK: - Support

    private static let port = 38517

    private func signInURL() -> URL {
        URL(
            string: "https://accounts.example.com/authorize?state=\(Self.state)&redirect_uri=http%3A%2F%2Flocalhost%3A\(Self.port)%2Fcb"
        )!
    }

    /// The sign-in at its page, as the library reports it.
    private func asking(catchable: Bool? = true) throws -> AuthSnapshot {
        var challenge: [String: Any] = [
            "kind": "redirect", "title": "Sign in", "url": signInURL().absoluteString, "via": "loopback",
        ]
        challenge["catchable"] = catchable
        let auth: [String: Any] = [
            "state": "awaiting-user", "pendingChallenge": ["id": "q", "expectsAnswer": true, "challenge": challenge],
        ]
        return try JSONDecoder().decode(AuthSnapshot.self, from: JSONSerialization.data(withJSONObject: auth))
    }

    /// The request a browser makes when the provider sends it back.
    private func browse(_ query: String, state: String = "flow-1") async throws -> Int {
        let session = URLSession(configuration: .ephemeral)
        defer { session.invalidateAndCancel() }
        let url = try XCTUnwrap(URL(string: "http://localhost:\(Self.port)/cb?state=\(state)&\(query)"))
        let (_, response) = try await session.data(from: url)
        return (response as? HTTPURLResponse)?.statusCode ?? 0
    }

    private func flow(_ api: DesktopAPI, host: String = "studio") throws -> DesktopSourceFlow {
        let descriptor = try JSONDecoder().decode(DesktopDescriptor.self, from: Data(#"""
        {"id":"invented","name":"Invented","description":"Fictional source","hasAuthFlow":true,"hasDiscover":false,"acceptsAuthCode":true,
         "devices":[{"id":"local","name":"My Mac"},{"id":"studio","name":"Studio computer"}]}
        """#.utf8))
        let flow = DesktopSourceFlow(descriptor: descriptor, api: api, hostId: host)
        flow.flowId = Self.state
        flow.auth = try asking()
        flow.bringForward = {}
        return flow
    }

    private func wait(_ condition: () throws -> Bool) async throws {
        for _ in 0 ..< 250 {
            if try condition() { return }
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTFail("The expected request never came")
    }

    private func library(
        status: @escaping (Int, String) -> Int = { _, _ in 200 }
    ) throws
        -> (api: DesktopAPI, script: SignInScript, close: () -> Void) {
        let script = SignInScript(status: status)
        SignInURLProtocol.script = script
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [SignInURLProtocol.self]
        let session = URLSession(configuration: config)
        let connection = try JSONDecoder().decode(DesktopConnection.self, from: Data(
            #"{"url":"https://library.example.com","token":"invented-token","collectorDeviceId":"local"}"#.utf8
        ))
        return try (DesktopAPI(connection: connection, sessionOverride: session), script, {
            session.invalidateAndCancel()
            SignInURLProtocol.script = nil
        })
    }
}

private final class SignInScript: @unchecked Sendable {
    struct Post { let path: String
        let body: [String: String]
    }

    private let lock = NSLock()
    private var seen: [Post] = []
    private let status: (Int, String) -> Int

    init(status: @escaping (Int, String) -> Int) {
        self.status = status
    }

    var posts: [Post] {
        lock.withLock { seen }
    }

    func answer(_ request: URLRequest) -> Int {
        let path = request.url?.path ?? ""
        let body = request.httpBodyStream.flatMap { stream -> [String: String]? in
            stream.open()
            defer { stream.close() }
            return try? JSONSerialization.jsonObject(with: stream) as? [String: String]
        }
        return lock.withLock {
            seen.append(Post(path: path, body: body ?? [:]))
            return status(seen.count, path)
        }
    }
}

private final class SignInURLProtocol: URLProtocol {
    nonisolated(unsafe) static var script: SignInScript?

    override static func canInit(with _: URLRequest) -> Bool {
        true
    }

    override static func canonicalRequest(for request: URLRequest) -> URLRequest {
        request
    }

    override func startLoading() {
        guard let url = request.url, let status = Self.script?.answer(request),
              let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: nil) else {
            client?.urlProtocol(self, didFailWithError: URLError(.cannotConnectToHost))
            return
        }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data("{}".utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}
