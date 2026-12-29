// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
@testable import OmnesisDesktop
import SwiftUI
import XCTest

@MainActor
final class AccountProgressPresentationTests: XCTestCase {
    func testSigningInElsewhereNeverOpensASystemQuestionOnThisMac() throws {
        let bridge = RuntimeBridge()
        let store = DesktopStore(startRuntime: false, runtimeBridge: bridge, monitorPrerequisites: false)
        store.openAccountPage = { _ in XCTFail("A local sign-in was not requested") }
        store.closeAccountPage = {}
        let base: [String: Any] = ["id": "connect-3", "kind": "accountConnect", "intent": "existing"]
        try send(bridge, base.merging([
            "stage": "signIn", "url": "https://relay.example.com/sign-in",
            "code": "ABCD-EFGH", "connectUrl": "https://relay.example.com/c",
        ]) { $1 })
        let offered = try XCTUnwrap(store.accountProgress)
        try send(bridge, base.merging(["stage": "done"]) { $1 })
        store.showAccountPage(offered)
        XCTAssertTrue(store.accountConnected?.finished == true)
    }

    private func send(_ bridge: RuntimeBridge, _ interaction: [String: Any]) throws {
        let data = try JSONSerialization.data(withJSONObject: ["version": 1, "event": "interaction", "interaction": interaction])
        try bridge.onEnvelope?(JSONDecoder().decode(BridgeEnvelope.self, from: data))
    }

    func testConnectingOffersLocalSignInBesideTheCodeAndKeepsTheConfirmation() async throws {
        let bridge = RuntimeBridge()
        let store = DesktopStore(startRuntime: false, runtimeBridge: bridge, monitorPrerequisites: false)
        store.state = try JSONDecoder().decode(
            DesktopState.self,
            from: Data(#"{"phase":"accountRequired","mode":"home","encrypted":true}"#.utf8)
        )
        var opened: [URL] = []
        var closed = 0
        store.openURL = { opened.append($0); return true }
        store.openAccountPage = { opened.append($0) }
        store.closeAccountPage = { closed += 1 }
        let base: [String: Any] = ["id": "connect-1", "kind": "accountConnect", "intent": "create"]
        let signIn = base.merging([
            "stage": "signIn", "url": "https://relay.example.com/sign-in",
            "code": "ABCD-EFGH", "connectUrl": "https://relay.example.com/c",
        ]) { $1 }
        try send(bridge, base.merging(["stage": "verify", "url": "https://dns.example.com/check"]) { $1 })
        try send(bridge, signIn)
        try send(bridge, signIn)
        XCTAssertEqual(opened.map(\.absoluteString), ["https://dns.example.com/check"])
        XCTAssertEqual(closed, 1, "The person check must not cover the option to sign in elsewhere")
        let offered = try XCTUnwrap(store.accountProgress)
        XCTAssertNil(store.interaction, "A browser step is shown on the page, never as a prompt to answer")

        // The renderer exercises the view in both appearances. Make one local choice.
        var choseLocalSignIn = false
        try await DesktopSnapshotRenderer.render(
            DesktopOnboardingView().environment(store),
            name: "account-progress-sign-in",
            size: CGSize(width: 900, height: 820)
        ) { host in
            let title = try DesktopAccessibilityDriver.element("onboarding-page-title", in: host)
            XCTAssertEqual(title.accessibilityTextValue() ?? title.accessibilityLabel(), "Connect your Omnesis account")
            for id in ["account-step-verify", "account-step-signIn", "account-step-secureAddress", "account-step-linking"] {
                _ = try DesktopAccessibilityDriver.element(id, in: host)
            }
            let code = try DesktopAccessibilityDriver.element("account-step-code", in: host)
            XCTAssertEqual(code.accessibilityTextValue() ?? code.accessibilityLabel(), "ABCD-EFGH")
            XCTAssertTrue(try DesktopAccessibilityDriver.element("account-step-copy-code", in: host).isAccessibilityEnabled())
            XCTAssertTrue(try DesktopAccessibilityDriver.element("account-step-local", in: host).isAccessibilityEnabled())
            if !choseLocalSignIn {
                try DesktopAccessibilityDriver.press("account-step-local", in: host)
                choseLocalSignIn = true
            }
            XCTAssertFalse(try DesktopAccessibilityDriver.elements(in: host).contains { $0.accessibilityIdentifier() == "connect-account" })
        }

        try send(bridge, signIn)
        XCTAssertEqual(opened.map(\.absoluteString), ["https://dns.example.com/check", "https://relay.example.com/sign-in"])
        XCTAssertEqual(closed, 1, "A repeat of the same step leaves the chosen sheet up")
        try send(bridge, base.merging(["stage": "secureAddress", "step": "certificate"]) { $1 })
        try await DesktopSnapshotRenderer.render(
            DesktopOnboardingView().environment(store),
            name: "account-progress-certificate",
            size: CGSize(width: 900, height: 820)
        ) { host in
            let detail = try DesktopAccessibilityDriver.element("account-step-detail", in: host)
            let message = detail.accessibilityTextValue() ?? detail.accessibilityLabel() ?? ""
            XCTAssertTrue(message.contains("a few minutes"), message)
        }
        try send(bridge, base.merging(["stage": "secureAddress", "step": "tunnel"]) { $1 })
        XCTAssertEqual(closed, 2, "Moving past the page closes the sign-in sheet")
        store.showAccountPage(offered)
        XCTAssertEqual(store.accountProgress?.steps.map(\.state), [.done, .done, .current, .upcoming])
        try send(bridge, base.merging(["stage": "done", "existingAccount": true]) { $1 })
        try send(bridge, ["id": "connect-1", "kind": "ended"])
        XCTAssertEqual(store.accountProgress?.finished, true, "The finished steps stay up while setup goes on")
        XCTAssertEqual(store.accountConnected?.finished, true)
        XCTAssertEqual(opened.count, 2)

        try bridge.onEnvelope?(JSONDecoder().decode(
            BridgeEnvelope.self,
            from: Data(#"{"version":1,"event":"state","state":{"phase":"preparing","mode":"home","encrypted":true}}"#.utf8)
        ))
        XCTAssertNil(store.accountProgress)
        try await DesktopSnapshotRenderer.render(
            DesktopOnboardingView().environment(store),
            name: "account-progress-connected",
            size: CGSize(width: 900, height: 820)
        ) { host in
            let note = try DesktopAccessibilityDriver.element("account-connected", in: host)
            let text = note.accessibilityLabel() ?? ""
            XCTAssertTrue(text.contains("Connected to your Omnesis account"), text)
            XCTAssertTrue(text.contains("already had an Omnesis account"), text)
        }
    }

    func testAnInsecurePageIsRefusedAndNothingOpens() throws {
        let bridge = RuntimeBridge()
        let store = DesktopStore(startRuntime: false, runtimeBridge: bridge, monitorPrerequisites: false)
        var opened: [URL] = []
        var closed = 0
        store.openURL = { opened.append($0); return true }
        store.openAccountPage = { opened.append($0) }
        store.closeAccountPage = { closed += 1 }
        try send(bridge, [
            "id": "connect-2", "kind": "accountConnect", "intent": "existing", "stage": "signIn", "url": "http://relay.example.com",
        ])
        XCTAssertNil(store.accountProgress)
        XCTAssertTrue(opened.isEmpty)
        XCTAssertEqual(closed, 0)
        XCTAssertNotNil(store.failure)
    }
}
