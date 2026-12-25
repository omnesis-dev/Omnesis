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

        let plans: [PlanCase]
        let returns: Returns
    }

    private func fixture() throws -> Fixture {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../ios/Tests/OmnesisTests/wire-fixtures/sign-in-return.json").standardizedFileURL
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

    func testAnOverlongCodeIsIgnoredAndAnOverlongScopeIsDropped() {
        let plan = DesktopSignInPlan(host: "localhost", port: 3000, path: "/cb", state: "s-1")
        func read(_ query: String) -> DesktopSignInReturn? {
            DesktopSignInReturn(plan, method: "GET", host: "localhost:3000", target: "/cb?state=s-1&\(query)")
        }
        XCTAssertNil(read("code=" + String(repeating: "a", count: 8193)))
        XCTAssertEqual(read("code=abc&scope=" + String(repeating: "a", count: 4097)), .code("abc", scope: nil))
    }
}
