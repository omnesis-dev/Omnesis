// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
import Omnesis
@testable import OmnesisDesktop
import XCTest

/// Real owned HTTP failures, without browser navigation, code redemption or runtime launch.
@MainActor
final class DesktopPhonePairingFailureTests: XCTestCase {
    private func control(
        _ fixture: ScriptedAgentFixture,
        path: String,
        session: URLSession,
        routes: [String: Any]? = nil
    ) async throws
        -> [String: Any] {
        var request = URLRequest(url: fixture.url.appendingPathComponent(path))
        request.timeoutInterval = 3
        request.setValue("Bearer gui-fixture-token", forHTTPHeaderField: "Authorization")
        if let routes {
            request.httpMethod = "POST"
            request.httpBody = try JSONSerialization.data(withJSONObject: ["routes": routes])
        }
        let (data, response) = try await session.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    private func api(_ fixture: ScriptedAgentFixture) throws -> DesktopAPI {
        let connection = try JSONDecoder().decode(DesktopConnection.self, from: JSONSerialization.data(withJSONObject: [
            "url": fixture.url.absoluteString, "token": "gui-fixture-token",
        ]))
        return try DesktopAPI(connection: connection)
    }

    func testActualPairingResponsesKeepHumanMessagesAndPreserveSecurityRefusalCopy() async throws {
        let fixture = try await ScriptedAgentFixture.start(scriptName: "api-context-fixture.mjs")
        defer { fixture.stop() }
        let session = URLSession(configuration: .ephemeral)
        defer { session.invalidateAndCancel() }
        let api = try api(fixture)
        let message = "This invented phone request needs another attempt. Existing devices remain connected."
        let fallback = "This phone could not be connected. Try creating a new code."
        let cases: [(status: Int, body: Any, expected: String, browser: Bool)] = [
            (500, ["error": message], message, false),
            (500, ["error": " \n\t"], fallback, false),
            (500, "<html>Invented proxy failure</html>", fallback, false),
            (500, ["diagnostic": "Invented internal payload"], fallback, false),
            (200, [:], fallback, false),
            (401, ["error": "Invented unauthorized payload"], fallback, false),
            (
                428,
                ["code": "STEP_UP_REQUIRED", "error": "Do not display this server replacement."],
                "Your passkey is needed to connect a new phone. Continue on your library’s secure page to confirm it’s you.",
                true
            ),
            (
                403,
                ["code": "STEP_UP_UNAVAILABLE", "error": "Do not display this server replacement."],
                "Your library’s security lock is on. Connect this phone from your library server.",
                false
            ),
        ]
        for (index, item) in cases.enumerated() {
            _ = try await control(fixture, path: "fixture-config", session: session, routes: [
                "GET /admin/devices": ["body": ["items": []]],
                "POST /admin/devices/pair": ["status": item.status, "body": item.body],
            ])
            let context = DesktopAPIContext(api: api, id: UInt64(index + 1))
            let model = DesktopPhonePairing()
            try await model.start(context: context, gatewayOrigin: XCTUnwrap(URL(string: "https://library.example.com")))
            XCTAssertEqual(model.failure, item.expected, "Response case \(index)")
            XCTAssertEqual(model.needsBrowserConfirmation, item.browser)
            XCTAssertNil(model.pending)
            XCTAssertNil(model.payload)
            XCTAssertFalse(model.working)
            await model.closePresentation().value
            context.invalidate()
            await context.drain()
        }
        let status = try await control(fixture, path: "fixture-context-status", session: session)
        let requests = try XCTUnwrap(status["requests"] as? [[String: Any]])
        XCTAssertEqual(requests.count, cases.count * 2)
        XCTAssertEqual(
            requests.filter { $0["method"] as? String == "POST" && $0["path"] as? String == "/admin/devices/pair" }.count,
            cases.count
        )
        XCTAssertTrue(requests.allSatisfy {
            ($0["method"] as? String == "GET" && $0["path"] as? String == "/admin/devices") ||
                ($0["method"] as? String == "POST" && $0["path"] as? String == "/admin/devices/pair")
        }, "A refusal cannot create an address/QR request or withdraw a code that was never issued")
    }

    func testActualConnectionMetadataFailureUsesHumanEnvelopeOrSafeContextFallback() async throws {
        let fixture = try await ScriptedAgentFixture.start(scriptName: "api-context-fixture.mjs")
        defer { fixture.stop() }
        let session = URLSession(configuration: .ephemeral)
        defer { session.invalidateAndCancel() }
        let api = try api(fixture)
        let message = "This invented library connection could not be checked. Please try again."
        for (index, item) in [(message, message), ("", "Your library connection could not be checked. Try again.")].enumerated() {
            _ = try await control(fixture, path: "fixture-config", session: session, routes: [
                "GET /admin/cloud-relay": ["status": 500, "body": ["error": item.0]],
                "GET /admin/access": ["body": ["principals": [], "sources": [], "policyFamilies": []]],
            ])
            let context = DesktopAPIContext(api: api, id: UInt64(index + 1))
            let model = DesktopConnections()
            await model.load(context: context)
            XCTAssertEqual(model.failure, item.1)
            XCTAssertNil(model.mcpURL)
            XCTAssertNil(model.gatewayOrigin)
            XCTAssertFalse(model.loading)
            context.invalidate()
            await context.drain()
        }
        let accessMessage = "The invented access settings could not be read. Check the library connection and try again."
        let accessCases: [(body: Any, expected: String)] = [
            (["error": accessMessage], accessMessage),
            ("<html>Invented access proxy failure</html>", "Omnesis could not complete this request (500)."),
        ]
        for (index, item) in accessCases.enumerated() {
            _ = try await control(fixture, path: "fixture-config", session: session, routes: [
                "GET /admin/cloud-relay": ["body": [
                    "enabled": true,
                    "publicMcp": ["ready": true, "url": "https://library.example.com/mcp"],
                ]],
                "GET /admin/access": ["status": 500, "body": item.body],
            ])
            let context = DesktopAPIContext(api: api, id: UInt64(index + 3))
            let model = DesktopConnections()
            await model.load(context: context)
            XCTAssertEqual(model.failure, item.expected)
            XCTAssertNil(model.mcpURL)
            XCTAssertNil(model.gatewayOrigin)
            XCTAssertFalse(model.loading)
            context.invalidate()
            await context.drain()
        }
        let status = try await control(fixture, path: "fixture-context-status", session: session)
        let requests = try XCTUnwrap(status["requests"] as? [[String: Any]])
        XCTAssertTrue(requests.contains { $0["path"] as? String == "/admin/access" })
        XCTAssertTrue(requests.contains { $0["path"] as? String == "/admin/cloud-relay" })
        XCTAssertTrue(requests.allSatisfy { $0["method"] as? String == "GET" }, "Connection metadata failures cannot mutate the library")
    }
}
