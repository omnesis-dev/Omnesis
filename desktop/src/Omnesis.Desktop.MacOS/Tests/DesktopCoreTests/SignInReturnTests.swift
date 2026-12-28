// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import DesktopCore
import XCTest

/// Runs the vectors every client shares, from the copy the native hosts receive with `ios/`.
final class SignInReturnTests: XCTestCase {
    private struct Fixture: Decodable {
        struct Plan: Decodable { let host: String
            let port: UInt16
            let path: String
            let state: String
            var plan: DesktopSignInPlan {
                DesktopSignInPlan(host: host, port: port, path: path, state: state)
            }
        }

        struct PlanCase: Decodable { let name: String
            let url: String
            let plan: Plan?
        }

        struct Result: Decodable { let kind: String
            let code: String?
            let scope: String?
            let denied: Bool?
        }

        struct Request: Decodable { let name: String
            let method: String
            let host: String?
            let target: String
            let result: Result
        }

        struct Returns: Decodable { let plan: Plan
            let requests: [Request]
        }

        struct Start: Decodable { let name: String
            let page: String
            let url: String
            let to: String
            let start: String?
        }

        let plans: [PlanCase]
        let returns: Returns
        let starts: [Start]
    }

    private func fixture() throws -> Fixture {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../ios/Tests/OmnesisTests/wire-fixtures/sign-in-return.json").standardizedFileURL
        return try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: file))
    }

    func testEverySharedPlan() throws {
        let plans = try fixture().plans
        XCTAssertFalse(plans.isEmpty)
        for entry in plans {
            XCTAssertEqual(DesktopSignInPlan(authorizationURL: entry.url), entry.plan?.plan, entry.name)
        }
    }

    func testEverySharedRequest() throws {
        let returns = try fixture().returns
        XCTAssertFalse(returns.requests.isEmpty)
        for entry in returns.requests {
            let expected: DesktopSignInReturn? = switch entry.result.kind {
            case "code": try .code(XCTUnwrap(entry.result.code), scope: entry.result.scope)
            case "refused": try .refused(denied: XCTUnwrap(entry.result.denied))
            default: nil
            }
            let read = DesktopSignInReturn(returns.plan.plan, method: entry.method, host: entry.host, target: entry.target)
            XCTAssertEqual(read, expected, entry.name)
        }
    }

    func testEverySharedStartThatReturnsToALibrary() throws {
        let starts = try fixture().starts.filter { $0.to != "app" || $0.start == nil }
        XCTAssertTrue(starts.contains { $0.start != nil })
        for entry in starts {
            let library = entry.to == "app" ? "https://library.example.com" : entry.to
            XCTAssertEqual(
                DesktopReturnPage.start(entry.page, authorizationURL: entry.url, library: library), entry.start, entry.name
            )
        }
    }

    func testALibraryIsReturnedToOnlyWhereASignInIsSafe() throws {
        for (address, origin) in [
            ("https://Library.example.com:443/portal/", "https://library.example.com"),
            ("https://192.0.2.10:7600", "https://192.0.2.10:7600"),
            ("http://127.0.0.1:7600/", "http://127.0.0.1:7600"),
            ("http://library.example.com", nil),
        ] {
            XCTAssertEqual(try DesktopReturnPage.origin(XCTUnwrap(URL(string: address))), origin, address)
        }
    }

    func testWhatAPersonPastesIsReadAgainstTheOpenSignIn() {
        let page = "https://accounts.example.com/authorize?state=flow-1&redirect_uri=http%3A%2F%2Flocalhost%3A3103%2Fcb"
        let last = "http://localhost:3103/cb"
        let expected: [(String, DesktopSignInReturn?)] = [
            ("  \(last)?state=flow-1&code=4%2F0Ab&scope=read+write#\n", .code("4/0Ab", scope: "read write")),
            ("\(last)?state=flow-1&error=access_denied", .refused(denied: true)),
            ("\(last)?state=flow-1&error=invalid_scope", .refused(denied: false)),
            ("\(last)?state=another&code=abc", nil),
            ("http://localhost:3104/cb?state=flow-1&code=abc", nil),
            ("https://example.com/?code=abc", nil),
            (page, nil),
            ("4/0Ab", .code("4/0Ab", scope: nil)),
            ("4%2F0Ab", .code("4/0Ab", scope: nil)),
        ]
        for (text, returned) in expected {
            XCTAssertEqual(DesktopSignInReturn(pasted: text, authorizationURL: page), returned, text)
        }
        let elsewhere = "https://accounts.example.com/authorize?state=s&redirect_uri=https%3A%2F%2Fexample.com%2Fcb"
        for page in [elsewhere, nil] {
            XCTAssertEqual(
                DesktopSignInReturn(pasted: "https://example.com/cb?code=a%2Fb&state=s", authorizationURL: page), .code("a/b", scope: nil)
            )
            XCTAssertNil(DesktopSignInReturn(pasted: "https://example.com/cb?state=s", authorizationURL: page))
        }
    }

    func testAnOverlongCodeIsIgnoredAndAnOverlongScopeIsDropped() {
        let plan = DesktopSignInPlan(host: "localhost", port: 3000, path: "/cb", state: "s-1")
        func read(_ query: String) -> DesktopSignInReturn? {
            DesktopSignInReturn(plan, method: "GET", host: "localhost:3000", target: "/cb?state=s-1&\(query)")
        }
        XCTAssertNil(read("code=" + String(repeating: "a", count: 8193)))
        XCTAssertEqual(read("code=abc&scope=" + String(repeating: "a", count: 4097)), .code("abc", scope: nil))
    }
}
