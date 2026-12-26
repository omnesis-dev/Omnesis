// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

private struct Vectors: Decodable {
    struct Plan: Decodable {
        let host: String
        let port: UInt16
        let path: String
        let state: String

        var value: SignInCatchPlan {
            SignInCatchPlan(host: host, port: port, path: path, state: state)
        }
    }

    struct PlanCase: Decodable {
        let name, url: String
        let plan: Plan?
    }

    struct Result: Decodable {
        let kind: String
        let code, scope: String?
        let denied: Bool?

        var value: SignInReturn {
            switch kind {
            case "code": .code(code ?? "", scope: scope)
            case "refused": .refused(denied: denied == true)
            default: .ignored
            }
        }
    }

    struct Request: Decodable {
        let name, method, target: String
        let host: String?
        let result: Result
    }

    struct Returns: Decodable {
        let plan: Plan
        let requests: [Request]
    }

    struct Start: Decodable {
        let name, page, url, to: String
        let start: String?
    }

    let plans: [PlanCase]
    let returns: Returns
    let starts: [Start]
}

/// The rules for bringing a sign-in back, against the vectors every client runs.
final class SignInReturnTests: XCTestCase {
    private func vectors() throws -> Vectors {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("wire-fixtures/sign-in-return.json")
        return try JSONDecoder().decode(Vectors.self, from: Data(contentsOf: url))
    }

    func testPlansFollowTheSharedVectors() throws {
        let plans = try vectors().plans
        XCTAssertFalse(plans.isEmpty)
        for vector in plans {
            XCTAssertEqual(SignInCatchPlan(authorizationUrl: vector.url), vector.plan?.value, vector.name)
        }
    }

    func testRequestsFollowTheSharedVectors() throws {
        let returns = try vectors().returns
        XCTAssertFalse(returns.requests.isEmpty)
        for vector in returns.requests {
            let back = returns.plan.value.read(method: vector.method, host: vector.host, target: vector.target)
            XCTAssertEqual(back, vector.result.value, vector.name)
        }
    }

    func testStartsFollowTheSharedVectors() throws {
        let starts = try vectors().starts
        XCTAssertFalse(starts.isEmpty)
        for vector in starts {
            let start = SignInRoute.pageStart(vector.page, authorizationUrl: vector.url, returnTo: vector.to)
            XCTAssertEqual(start, vector.start, vector.name)
        }
    }

    func testTheSignInPagesAddressForAnAppIsRead() throws {
        func read(_ address: String) throws -> SignInReturn {
            try SignInReturn(appAddress: XCTUnwrap(URL(string: address)), state: "s-1")
        }
        XCTAssertEqual(try read("omnesis://sign-in?code=4%2Fab&state=s-1&scope=a+b"), .code("4/ab", scope: "a b"))
        XCTAssertEqual(try read("omnesis://sign-in?error=access_denied&state=s-1"), .refused(denied: true))
        XCTAssertEqual(try read("omnesis://sign-in?code=ab&state=other"), .ignored)
        XCTAssertEqual(try read("omnesis://capture?code=ab&state=s-1"), .ignored)
        XCTAssertEqual(try read("https://sign-in/?code=ab&state=s-1"), .ignored)
    }

    func testOnlyAChallengeThatTakesAnAnswerIsBroughtBack() {
        func route(_ change: (inout SignInChallenge) -> Void, expectsAnswer: Bool = true) -> SignInRoute? {
            var record = SignInRecord(state: "awaiting")
            var challenge = SignInChallenge(kind: "redirect", title: "Sign in")
            challenge.url = "https://accounts.example.com/o?redirect_uri=http%3A%2F%2Flocalhost%3A3000%2Fcb&state=s-1"
            challenge.via = "loopback"
            challenge.catchable = true
            change(&challenge)
            record.pendingChallenge = .init(id: "q", challenge: challenge, expectsAnswer: expectsAnswer)
            guard case .page(let page) = SignInStep(record, acceptsAuthCode: false) else { return nil }
            return page.route
        }
        guard case .caught(_, let plan) = route({ _ in }) else { return XCTFail("expected to listen") }
        XCTAssertEqual(plan, SignInCatchPlan(host: "localhost", port: 3000, path: "/cb", state: "s-1"))
        XCTAssertNil(route { $0.catchable = false }, "the gateway did not offer it")
        XCTAssertNil(route({ _ in }, expectsAnswer: false))
        XCTAssertNil(route { $0.via = "gateway" })
        XCTAssertNil(route { $0.via = "a-new-way" })
        XCTAssertEqual(
            route({ $0.via = "gateway"
                $0.otherWay = ["way-1"]
            }, expectsAnswer: false)?.opening.host,
            "accounts.example.com"
        )
        XCTAssertNil(route { $0.via = "page" }, "a page without its address")
        guard case .throughPage(let start, "s-1") = route({
            $0.via = "page"
            $0.page = "https://signin.example.com/return"
        }) else { return XCTFail("expected the sign-in page") }
        XCTAssertTrue(start.absoluteString.hasPrefix("https://signin.example.com/start#to=app&next=https%3A%2F%2Faccounts"))
    }
}
