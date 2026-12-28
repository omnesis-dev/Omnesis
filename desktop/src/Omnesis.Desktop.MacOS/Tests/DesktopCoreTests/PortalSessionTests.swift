// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import DesktopCore
import XCTest

final class PortalSessionTests: XCTestCase {
    func testOwnerSessionReadsTheCookiePairAndToken() {
        let session = DesktopPortalSession.from(
            setCookie: "omnesis_session_7600=abc123; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=2592000", csrfToken: "tok"
        )
        XCTAssertEqual(session, DesktopPortalSession(cookie: "omnesis_session_7600=abc123", csrfToken: "tok"))
        XCTAssertNil(
            DesktopPortalSession.from(setCookie: "omnesis_session=; Max-Age=0", csrfToken: "tok"), "a cleared cookie is no session"
        )
        XCTAssertNil(DesktopPortalSession.from(setCookie: "=abc", csrfToken: "tok"))
        XCTAssertNil(DesktopPortalSession.from(setCookie: nil, csrfToken: "tok"))
        XCTAssertNil(DesktopPortalSession.from(setCookie: "a=b", csrfToken: nil))
        XCTAssertNil(DesktopPortalSession.from(setCookie: "a=b", csrfToken: ""))
        XCTAssertNil(DesktopPortalSession.from(setCookie: "a=b\r\nX-Injected: 1", csrfToken: "t"), "header text never passes through")
    }

    func testOnlyAnUnacceptedSessionIsWorthANewOne() {
        XCTAssertTrue(DesktopPortalSession.needsNewSession(status: 401))
        XCTAssertTrue(DesktopPortalSession.needsNewSession(status: 403))
        for status in [200, 400, 404, 409, 422, 500] {
            XCTAssertFalse(DesktopPortalSession.needsNewSession(status: status))
        }
    }

    func testRefusalReadsTheLibrarysCodeAndSentence() {
        let code = DesktopPortalRefusal(status: 409, body: Data(#"{"error":"level-in-use"}"#.utf8))
        XCTAssertEqual(code.code, "level-in-use")
        XCTAssertEqual(code.message, "level-in-use")

        let detailed = DesktopPortalRefusal(
            status: 409, body: Data(#"{"error":"stale","code":"stale-revision","message":"Someone changed this policy."}"#.utf8)
        )
        XCTAssertEqual(detailed.code, "stale-revision")
        XCTAssertEqual(detailed.message, "Someone changed this policy.")

        let empty = DesktopPortalRefusal(status: 502, body: Data("<html>".utf8))
        XCTAssertNil(empty.code)
        XCTAssertEqual(empty.message, "Omnesis could not complete this request (502).")
    }
}
