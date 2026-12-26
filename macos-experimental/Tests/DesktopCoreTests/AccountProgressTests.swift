// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
import XCTest

final class AccountProgressTests: XCTestCase {
    private func interaction(_ fields: [String: Any]) throws -> RuntimeInteraction {
        var object: [String: Any] = ["id": "connect-1", "kind": "accountConnect"]
        object.merge(fields) { $1 }
        return try JSONDecoder().decode(RuntimeInteraction.self, from: JSONSerialization.data(withJSONObject: object))
    }

    private func states(_ progress: DesktopAccountProgress) -> [String] {
        progress.steps.map { step in
            switch step.state {
            case .done: "✓ " + step.id
            case .current: "→ " + step.id
            case .upcoming: "· " + step.id
            }
        }
    }

    func testCreatingAnAccountMovesThroughEachStepAndKeepsThePersonCheckListed() throws {
        let starting = try XCTUnwrap(DesktopAccountProgress(interaction(["intent": "create", "stage": "starting"])))
        XCTAssertEqual(states(starting), ["→ signIn", "· secureAddress", "· linking"])

        let verify = try XCTUnwrap(DesktopAccountProgress(
            interaction(["intent": "create", "stage": "verify", "url": "https://dns.example.com/check"]),
            previous: starting
        ))
        XCTAssertEqual(states(verify), ["→ verify", "· signIn", "· secureAddress", "· linking"])
        XCTAssertEqual(verify.stage.browserURL?.host, "dns.example.com")

        let signIn = try XCTUnwrap(DesktopAccountProgress(
            interaction([
                "intent": "create", "stage": "signIn", "url": "https://relay.example.com/sign-in",
                "code": "ABCD-EFGH", "connectUrl": "https://relay.example.com/c",
            ]),
            previous: verify
        ))
        XCTAssertEqual(states(signIn), ["✓ verify", "→ signIn", "· secureAddress", "· linking"])
        XCTAssertEqual(signIn.steps[1].title, "Create your Omnesis account")
        XCTAssertEqual(signIn.stage, try .signIn(
            url: XCTUnwrap(URL(string: "https://relay.example.com/sign-in")),
            code: "ABCD-EFGH",
            otherDeviceURL: URL(string: "https://relay.example.com/c")
        ))
        XCTAssertTrue(signIn.waitsOnBrowser)

        let address = try XCTUnwrap(DesktopAccountProgress(
            interaction(["intent": "create", "stage": "secureAddress", "step": "certificate"]),
            previous: signIn
        ))
        XCTAssertEqual(states(address), ["✓ verify", "✓ signIn", "→ secureAddress", "· linking"])
        XCTAssertFalse(address.waitsOnBrowser)
        XCTAssertTrue(address.detail.contains("certificate"))
        XCTAssertTrue(address.detail.contains("a few minutes"))

        let done = try XCTUnwrap(DesktopAccountProgress(
            interaction(["intent": "create", "stage": "done", "existingAccount": true]),
            previous: address
        ))
        XCTAssertEqual(states(done), ["✓ verify", "✓ signIn", "✓ secureAddress", "✓ linking"])
        XCTAssertTrue(done.finished)
        XCTAssertTrue(done.detail.contains("already had an Omnesis account"))
    }

    func testFindingALibraryOnlySignsIn() throws {
        let progress = try XCTUnwrap(DesktopAccountProgress(interaction([
            "intent": "find", "stage": "signIn", "url": "https://relay.example.com/desktop/begin",
        ])))
        XCTAssertEqual(states(progress), ["→ signIn"])
        XCTAssertEqual(progress.steps[0].title, "Sign in to your Omnesis account")
    }

    func testUnsafeDestinationsAndMalformedCodesAreRefused() throws {
        XCTAssertNil(try DesktopAccountProgress(interaction(["intent": "create", "stage": "verify", "url": "http://dns.example.com"])))
        XCTAssertNil(try DesktopAccountProgress(interaction([
            "intent": "create", "stage": "signIn", "url": "https://user:secret@relay.example.com",
        ])))
        XCTAssertNil(try DesktopAccountProgress(interaction(["intent": "other", "stage": "starting"])))
        let progress = try XCTUnwrap(DesktopAccountProgress(interaction([
            "intent": "existing", "stage": "signIn", "url": "https://relay.example.com/sign-in",
            "code": "<b>", "connectUrl": "https://relay.example.com/c",
        ])))
        XCTAssertEqual(
            progress.stage,
            try .signIn(url: XCTUnwrap(URL(string: "https://relay.example.com/sign-in")), code: nil, otherDeviceURL: nil)
        )
    }
}
