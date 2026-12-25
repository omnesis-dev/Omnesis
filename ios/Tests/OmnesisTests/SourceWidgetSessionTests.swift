// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// What a provider's own sign-in window may open, and what is taken from it.
final class SourceWidgetSessionTests: XCTestCase {
    private let nonce = String(repeating: "a", count: 64)

    private func window(_ gateway: String = "https://gateway.example.org:7600/") -> SourceWidgetSession? {
        SourceWidgetSession(
            gateway: URL(string: gateway)!,
            widget: .init(kind: "example", payload: ["linkToken": "</script>"]),
            origins: .init(script: [], frame: ["https://link.example.com", "https://*.example.net"], connect: []),
            nonce: nonce
        )
    }

    func testOpensTheGatewaysPageOverASecureConnectionOnly() throws {
        let window = try XCTUnwrap(window())
        XCTAssertEqual(window.page.absoluteString, "https://gateway.example.org:7600/portal/native-widget.html")
        XCTAssertTrue(window.script.contains(nonce))
        XCTAssertNil(self.window("http://gateway.example.org/"))
    }

    func testTakesOnlyAReportCarryingItsNonce() throws {
        let window = try XCTUnwrap(window())
        var result: [String: Any] = ["nonce": nonce, "type": "result", "token": "t", "metadata": ["accounts": [1]]]
        XCTAssertEqual(window.report(from: result), .result(token: "t", metadata: .object(["accounts": .array([.int(1)])])))
        XCTAssertEqual(window.report(from: ["nonce": nonce, "type": "exit"]), .left)
        XCTAssertEqual(window.report(from: ["nonce": nonce, "type": "error"]), .failed)
        result["token"] = String(repeating: "t", count: SourceWidgetSession.tokenLimit + 1)
        XCTAssertNil(window.report(from: result))
        result["token"] = ""
        XCTAssertNil(window.report(from: result))
        XCTAssertNil(window.report(from: ["nonce": String(repeating: "b", count: 64), "type": "exit"]))
        XCTAssertNil(window.report(from: "exit"))
    }

    func testAFrameStaysWithTheProvider() throws {
        let window = try XCTUnwrap(window())
        for allowed in ["https://link.example.com/a?b=1", "https://cdn.example.net/x", "about:blank"] {
            XCTAssertTrue(try window.allowsFrame(XCTUnwrap(URL(string: allowed))), allowed)
        }
        for refused in [
            "http://link.example.com/a", "https://link.example.com:8443/a", "https://evil.example.org", "https://example.net/",
            "https://notexample.net/", "https://user@link.example.com/", "javascript:alert(1)",
        ] {
            XCTAssertFalse(try window.allowsFrame(XCTUnwrap(URL(string: refused))), refused)
        }
    }
}
