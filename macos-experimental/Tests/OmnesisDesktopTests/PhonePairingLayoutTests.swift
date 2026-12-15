// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Foundation
import Omnesis
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// Qualifies the pairing page pushed inside the window, not navigation through Devices.
@MainActor
private struct PhonePairingSheetFixture: View {
    let store: DesktopStore
    let context: DesktopAPIContext
    @State private var presented = true
    var allowsReopen = false
    var body: some View { NavigationStack { page } }

    private var page: some View {
        VStack {
            Text("Fictional device settings")
            if allowsReopen {
                Button("Reopen phone pairing") { presented = true }
                    .accessibilityIdentifier("phone-pairing-reopen")
            }
        }
        .desktopPage(isPresented: $presented) { DesktopPhonePairingView(context: context).environment(store) }
    }
}

private enum PhonePairingFixturePhase: String {
    case materialize, sheet, loaded, pairing, geometry, capture, beforeCloseStatus, dismissal, withdrawal, finalStatus
}

@MainActor
final class PhonePairingLayoutTests: XCTestCase {
    func testMoreConnectionsBalancesFourCardsAndKeepsSmallerSetsAdaptive() {
        XCTAssertEqual(DesktopSourcesView.suggestionColumns(for: 790, browser: true, safari: true), 2)
        XCTAssertEqual(DesktopSourcesView.suggestionColumns(for: 980, browser: true, safari: true), 4)
        XCTAssertEqual(DesktopSourcesView.suggestionColumns(for: 420, browser: true, safari: true), 1)
        XCTAssertNil(DesktopSourcesView.suggestionColumns(for: 790, browser: false, safari: true))
        XCTAssertNil(DesktopSourcesView.suggestionColumns(for: 790, browser: true, safari: false))
        XCTAssertNil(DesktopSourcesView.suggestionColumns(for: 790, browser: false, safari: false))
    }

    private func wait(timeout: Duration = .seconds(3), _ condition: @MainActor () async throws -> Bool) async throws {
        let deadline = ContinuousClock.now + timeout
        while ContinuousClock.now < deadline {
            let ready = try await condition()
            guard ContinuousClock.now < deadline else { throw URLError(.timedOut) }
            if ready { return }
            try await Task.sleep(for: .milliseconds(25))
        }
        throw URLError(.timedOut)
    }

    private func descendants(_ view: NSView) -> [NSView] {
        [view] + view.subviews.flatMap { descendants($0) }
    }

    private func control(_ url: URL, _ path: String, session: URLSession, body: [String: Any]? = nil) async throws -> [String: Any] {
        var request = URLRequest(url: url.appendingPathComponent(path))
        request.timeoutInterval = 3
        request.setValue("Bearer gui-fixture-token", forHTTPHeaderField: "Authorization")
        if let body { request.httpMethod = "POST"
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, response) = try await session.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    func testPhonePairingKeepsFullRosterAndErrorsScrollableWithPinnedActions() async throws {
        var completed = 0
        for appearance in [NSAppearance.Name.aqua, .darkAqua] {
            for width in [CGFloat(860), CGFloat(720)] {
                for scenario in ["waiting", "active", "many", "error"] {
                    try await exercise(scenario, appearance: appearance, parentWidth: width)
                    completed += 1
                }
            }
        }
        XCTAssertEqual(completed, 16)
    }

    func testPhonePairingFitsBesideTheSidebarAtMinimumWindowWidth() async throws {
        // An 860-point window leaves about 644 points after the sidebar.
        for scenario in ["active", "error"] {
            try await exercise(scenario, appearance: .aqua, parentWidth: 644, captureNativeWindow: false)
        }
    }

    func testActualDoneWithdrawsIssuedPhoneCodesWithoutClaimingNativeCapture() async throws {
        var completed = 0
        for scenario in ["active", "many"] {
            try await exercise(scenario, appearance: .aqua, parentWidth: 860, captureNativeWindow: false)
            completed += 1
        }
        XCTAssertEqual(completed, 2)
    }

    func testDismissalCannotMintAPhoneCodeAfterAnAlreadyAdmittedConnectionLoadReturns() async throws {
        let fixture = try await ScriptedAgentFixture.start(scriptName: "api-context-fixture.mjs")
        defer { fixture.stop() }
        let session = URLSession(configuration: .ephemeral)
        defer { session.invalidateAndCancel() }
        let cloud: [String: Any] = [
            "enabled": true, "publicMcp": ["ready": true, "url": "https://library.example.com/mcp"],
        ]
        // The page asks for the connection as it opens; that read is held until after Done.
        var routes = pairingRoutes(code: "fictional-late-owned-code")
        routes["GET /admin/cloud-relay"] = ["body": cloud, "hold": true]
        _ = try await control(fixture.url, "fixture-config", session: session, body: ["routes": routes])
        let connection = try JSONDecoder().decode(
            DesktopConnection.self,
            from: JSONSerialization.data(withJSONObject: ["url": fixture.url.absoluteString, "token": "gui-fixture-token"])
        )
        let context = try DesktopAPIContext(api: DesktopAPI(connection: connection), id: 1)
        let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
        let suite = "dev.omnesis.phone-creation-lifetime." + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let hosting = NSHostingView(rootView: PhonePairingSheetFixture(store: store, context: context)
            .frame(width: 860, height: 600).omnesisTheme().defaultAppStorage(defaults)
            .environment(\.desktopAppearanceOverride, .light))
        hosting.sizingOptions = []
        hosting.frame = NSRect(x: 0, y: 0, width: 860, height: 600)
        let window = NSWindow(contentRect: hosting.frame, styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.appearance = NSAppearance(named: .aqua)
        window.contentView = hosting
        window.setContentSize(NSSize(width: 860, height: 600))
        window.center()
        window.makeKeyAndOrderFront(nil)
        var creationJoin: Task<Void, Never>?
        var failure: Error?
        do {
            try await DesktopAccessibilityDriver.materializeOwnedApplication()
            try await wait { (try? DesktopAccessibilityDriver.element("phone-pairing-title", in: hosting)) != nil }
            let content: NSView = hosting
            try await wait {
                let status = try await self.control(fixture.url, "fixture-context-status", session: session)
                let requests = try XCTUnwrap(status["requests"] as? [[String: Any]])
                return requests.filter { $0["path"] as? String == "/admin/cloud-relay" }.count == 1
            }
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("phone-pairing-waiting", in: content))
            XCTAssertNil(try? DesktopAccessibilityDriver.element("phone-pairing-create", in: content), "No button stands in for the code")
            var drainEntered = false, drainReturned = false
            // Observe join-task entry while the admitted creator is still held. A returned drain
            // joins that creator or observes its completion; final cleanup also joins later polling.
            creationJoin = Task { @MainActor in
                drainEntered = true
                await context.drain()
                drainReturned = true
            }
            try await wait { drainEntered }
            try DesktopAccessibilityDriver.press("phone-pairing-done", in: content)
            try await wait { (try? DesktopAccessibilityDriver.element("phone-pairing-title", in: hosting)) == nil }
            XCTAssertTrue(context.isCurrent, "Leaving this page must not retire the library")
            _ = try await control(fixture.url, "fixture-release", session: session, body: [:])
            try await wait { drainReturned }
            await creationJoin?.value
            let status = try await control(fixture.url, "fixture-context-status", session: session)
            let requests = try XCTUnwrap(status["requests"] as? [[String: Any]])
            XCTAssertFalse(
                requests.contains { $0["method"] as? String == "POST" && $0["path"] as? String == "/admin/devices/pair" },
                "An admitted load that returns after Done must not mint a code for the closed page"
            )
            XCTAssertTrue(context.isCurrent)
        } catch { failure = error }
        window.close()
        context.invalidate()
        // Release only this fixture's held responses even when the test failed before the normal release.
        do { _ = try await control(fixture.url, "fixture-release", session: session, body: [:]) }
        catch { if failure == nil { failure = error } }
        await context.drain()
        await creationJoin?.value
        if let failure { throw failure }
    }

    func testSameParentCanReopenPhonePairingAndWithdrawEachDistinctCodeOnTheSameContext() async throws {
        let fixture = try await ScriptedAgentFixture.start(scriptName: "api-context-fixture.mjs")
        defer { fixture.stop() }
        let session = URLSession(configuration: .ephemeral)
        defer { session.invalidateAndCancel() }
        let connection = try JSONDecoder().decode(
            DesktopConnection.self,
            from: JSONSerialization.data(withJSONObject: ["url": fixture.url.absoluteString, "token": "gui-fixture-token"])
        )
        let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
        store.api = try DesktopAPI(connection: connection)
        let context = try XCTUnwrap(store.apiContext)
        let epoch = store.apiContextEpoch
        let codes = ["fictional-first-owned-code", "fictional-second-owned-code"]
        _ = try await control(fixture.url, "fixture-config", session: session, body: ["routes": pairingRoutes(code: codes[0])])
        let suite = "dev.omnesis.phone-reopen." + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let hosting = NSHostingView(rootView: PhonePairingSheetFixture(store: store, context: context, allowsReopen: true)
            .frame(width: 860, height: 600).omnesisTheme().defaultAppStorage(defaults)
            .environment(\.desktopAppearanceOverride, .light))
        hosting.sizingOptions = []
        hosting.frame = NSRect(x: 0, y: 0, width: 860, height: 600)
        let window = NSWindow(contentRect: hosting.frame, styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.appearance = NSAppearance(named: .aqua)
        window.contentView = hosting
        window.setContentSize(NSSize(width: 860, height: 600))
        window.center()
        window.makeKeyAndOrderFront(nil)
        var failure: Error?
        do {
            try await DesktopAccessibilityDriver.materializeOwnedApplication()
            for (index, code) in codes.enumerated() {
                if index > 0 {
                    _ = try await control(fixture.url, "fixture-config", session: session, body: ["routes": pairingRoutes(code: code)])
                    try DesktopAccessibilityDriver.press("phone-pairing-reopen", in: hosting)
                }
                try await wait { (try? DesktopAccessibilityDriver.element("phone-pairing-title", in: hosting)) != nil }
                let content: NSView = hosting
                // The code appears by itself as the page opens.
                try await wait { (try? DesktopAccessibilityDriver.element("phone-pairing-qr", in: content)) != nil }
                XCTAssertTrue(store.apiContext === context && context.isCurrent)
                XCTAssertEqual(store.apiContextEpoch, epoch)
                try DesktopAccessibilityDriver.press("phone-pairing-done", in: content)
                try await wait { (try? DesktopAccessibilityDriver.element("phone-pairing-title", in: hosting)) == nil }
                try await wait {
                    let status = try await self.control(fixture.url, "fixture-context-status", session: session)
                    let requests = try XCTUnwrap(status["requests"] as? [[String: Any]])
                    return requests.contains {
                        $0["method"] as? String == "DELETE" && $0["path"] as? String == "/admin/devices/pair" &&
                            ($0["body"] as? [String: Any])?["pairingCode"] as? String == code
                    }
                }
                XCTAssertTrue(store.apiContext === context && context.isCurrent)
                XCTAssertEqual(store.apiContextEpoch, epoch)
            }
            let status = try await control(fixture.url, "fixture-context-status", session: session)
            let requests = try XCTUnwrap(status["requests"] as? [[String: Any]])
            XCTAssertEqual(requests.filter {
                $0["method"] as? String == "POST" && $0["path"] as? String == "/admin/devices/pair"
            }.count, 2)
            XCTAssertEqual(requests.filter {
                $0["method"] as? String == "DELETE" && $0["path"] as? String == "/admin/devices/pair"
            }.compactMap { ($0["body"] as? [String: Any])?["pairingCode"] as? String }, codes)
        } catch { failure = error }
        window.close()
        store.api = nil
        await context.drain()
        if let failure { throw failure }
    }

    func testComputerSignInNeedsNoPairingCodeUntilThePersonChoosesToConnectWithoutTheApp() async throws {
        let fixture = try await ScriptedAgentFixture.start(scriptName: "api-context-fixture.mjs")
        defer { fixture.stop() }
        let session = URLSession(configuration: .ephemeral)
        defer { session.invalidateAndCancel() }
        let connection = try JSONDecoder().decode(
            DesktopConnection.self,
            from: JSONSerialization.data(withJSONObject: ["url": fixture.url.absoluteString, "token": "gui-fixture-token"])
        )
        let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
        let code = "fictional-computer-code"
        var routes = pairingRoutes(code: code)
        routes["GET /admin/cloud-relay"] = ["body": ["enabled": true, "publicMcp": ["ready": false]]]
        _ = try await control(fixture.url, "fixture-config", session: session, body: ["routes": routes])
        store.api = try DesktopAPI(connection: connection)
        let context = try XCTUnwrap(store.apiContext)
        let hosting = NSHostingView(rootView: NavigationStack { DesktopAddDeviceView() }.environment(store)
            .frame(width: 900, height: 750).omnesisTheme())
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 900, height: 750), styleMask: .titled, backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = hosting
        window.center()
        window.makeKeyAndOrderFront(nil)
        defer {
            window.close()
            store.api = nil
        }
        func pairingRequests() async throws -> [[String: Any]] {
            let status = try await control(fixture.url, "fixture-context-status", session: session)
            return try XCTUnwrap(status["requests"] as? [[String: Any]]).filter { $0["path"] as? String == "/admin/devices/pair" }
        }
        try await DesktopAccessibilityDriver.materializeOwnedApplication()
        try await wait { (try? DesktopAccessibilityDriver.element("connect-device-collector", in: hosting)) != nil }
        try DesktopAccessibilityDriver.press("connect-device-collector", in: hosting)
        try await wait { (try? DesktopAccessibilityDriver.element("pairing-without-app", in: hosting).isAccessibilityEnabled()) == true }
        XCTAssertTrue(try DesktopAccessibilityDriver.contains("same Omnesis account", in: hosting))
        let before = try await pairingRequests()
        XCTAssertTrue(before.isEmpty, "Reading the instructions must not issue a credential")
        try DesktopAccessibilityDriver.press("pairing-without-app", in: hosting)
        try await wait { (try? DesktopAccessibilityDriver.element("computer-address-waiting", in: hosting)) != nil }
        // Wait for the advanced page's own read, in addition to the initial security check.
        try await wait {
            let status = try await self.control(fixture.url, "fixture-context-status", session: session)
            let requests = try XCTUnwrap(status["requests"] as? [[String: Any]])
            return requests.filter { $0["path"] as? String == "/admin/cloud-relay" }.count >= 2
        }
        let pending = try await pairingRequests()
        XCTAssertTrue(pending.isEmpty, "Never issue a code while the install command has no address")
        _ = try await control(fixture.url, "fixture-config", session: session, body: ["routes": pairingRoutes(code: code)])
        try await wait(timeout: .seconds(10)) { (try? DesktopAccessibilityDriver.element("pairing-install-command", in: hosting)) != nil }
        XCTAssertTrue(try DesktopAccessibilityDriver.contains(code, in: hosting))
        let issued = try await pairingRequests()
        XCTAssertEqual(issued.compactMap { $0["method"] as? String }, ["POST"])

        store.api = try DesktopAPI(connection: connection)
        try await wait { (try? DesktopAccessibilityDriver.element("pairing-without-app", in: hosting).isAccessibilityEnabled()) == true }
        XCTAssertFalse(try DesktopAccessibilityDriver.contains(code, in: hosting))
        await context.drain()
        let retired = try await pairingRequests()
        XCTAssertEqual(retired.compactMap { $0["method"] as? String }, ["POST", "DELETE"])
        XCTAssertEqual((retired.last?["body"] as? [String: Any])?["pairingCode"] as? String, code)
    }

    private func pairingRoutes(code: String) -> [String: Any] {
        [
            "GET /admin/cloud-relay": ["body": [
                "enabled": true, "publicMcp": ["ready": true, "url": "https://library.example.com/mcp"],
            ]],
            "GET /admin/access": ["body": [
                "principals": [], "sources": [], "policyFamilies": [],
                "oauth": ["resource": "https://library.example.com/mcp"],
            ]],
            "GET /admin/devices": ["body": ["items": []]],
            "POST /admin/devices/pair": ["body": [
                "pairingCode": code,
                "expiresAt": Int64(Date().addingTimeInterval(600).timeIntervalSince1970 * 1000),
            ]],
            "POST /admin/devices/pair-addresses": ["body": [
                "platform": "ios", "addresses": [[
                    "gatewayUrl": "https://library.example.com", "host": "library.example.com",
                    "label": "Fictional library", "usable": true, "systemTrust": false, "kind": "relay",
                ]],
            ]],
            "POST /admin/devices/pair-qr": ["body": ["qrPayload": "fictional-late-server-encoded-qr"]],
            "DELETE /admin/devices/pair": ["body": ["revoked": true]],
        ]
    }

    private func exercise(
        _ scenario: String, appearance: NSAppearance.Name, parentWidth: CGFloat, captureNativeWindow: Bool = true
    ) async throws {
        let fixture = try await ScriptedAgentFixture.start(scriptName: "api-context-fixture.mjs")
        defer { fixture.stop() }
        let session = URLSession(configuration: .ephemeral)
        defer { session.invalidateAndCancel() }
        let many = scenario == "many" || scenario == "error"
        let phones: [[String: Any]] = (0 ..< (many ? 20 : 0)).map { index in
            [
                "id": "fictional-phone-\(index)",
                "kind": "ios",
                "online": true,
                "name": "Fictional phone \(index) — " + String(repeating: "invented device name ", count: 4),
            ]
        }
        let message = String(
            repeating: "This fictional pairing request could not finish. Existing devices remain connected; review the connection and try again. ",
            count: 14
        )
        let expiry = Int64(Date().addingTimeInterval(600).timeIntervalSince1970 * 1000)
        let pairBody: [String: Any] = scenario == "error" ? ["error": message] : [
            "pairingCode": "fictional-owned-code",
            "expiresAt": expiry,
        ]
        let routes: [String: Any] = [
            // "waiting": the secure address is still being set up, so the page waits for it by itself.
            "GET /admin/cloud-relay": ["body": scenario == "waiting"
                ? ["enabled": true, "account": ["linked": true], "certificate": ["state": "pending"], "publicMcp": ["ready": false]]
                : ["enabled": true, "publicMcp": ["ready": true, "url": "https://library.example.com/mcp"]]],
            "GET /admin/access": ["body": [
                "principals": [],
                "sources": [],
                "policyFamilies": [],
                "oauth": ["resource": "https://library.example.com/mcp"],
            ]],
            "GET /admin/devices": ["body": ["items": phones]],
            "POST /admin/devices/pair": [
                "status": scenario == "error" ? 500 : 200,
                "body": pairBody,
            ],
            "POST /admin/devices/pair-addresses": ["body": [
                "platform": "ios",
                "addresses": [[
                    "gatewayUrl": "https://library.example.com",
                    "host": "library.example.com",
                    "label": "Fictional library",
                    "usable": true,
                    "systemTrust": false,
                    "kind": "relay",
                ]],
            ]],
            "POST /admin/devices/pair-qr": ["body": ["qrPayload": "fictional-server-encoded-qr"]],
            "DELETE /admin/devices/pair": ["body": ["revoked": true]],
        ]
        _ = try await control(fixture.url, "fixture-config", session: session, body: ["routes": routes])
        let connection = try JSONDecoder().decode(
            DesktopConnection.self,
            from: JSONSerialization.data(withJSONObject: ["url": fixture.url.absoluteString, "token": "gui-fixture-token"])
        )
        let context = try DesktopAPIContext(api: DesktopAPI(connection: connection), id: 1)
        let bridge = RuntimeBridge()
        let store = DesktopStore(startRuntime: false, runtimeBridge: bridge, monitorPrerequisites: false)
        let suite = "dev.omnesis.phone-layout." + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let hosting = NSHostingView(rootView: PhonePairingSheetFixture(store: store, context: context)
            .frame(width: parentWidth, height: 600).omnesisTheme()
            .defaultAppStorage(defaults).environment(\.desktopAppearanceOverride, appearance == .aqua ? .light : .dark))
        hosting.sizingOptions = []
        hosting.autoresizingMask = [.width, .height]
        hosting.frame = NSRect(x: 0, y: 0, width: parentWidth, height: 600)
        let window = NSWindow(contentRect: hosting.frame, styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = hosting
        window.setContentSize(NSSize(width: parentWidth, height: 600))
        window.center()
        window.makeKeyAndOrderFront(nil)
        var phase = PhonePairingFixturePhase.materialize
        do {
            try await DesktopAccessibilityDriver.materializeOwnedApplication()
            phase = .sheet
            try await wait { (try? DesktopAccessibilityDriver.element("phone-pairing-title", in: hosting)) != nil }
            let content: NSView = hosting
            XCTAssertNil(window.attachedSheet, "Pairing opens inside the window, never as a sheet")
            phase = .loaded
            phase = .pairing
            // Nothing to press: the code (or why there is none yet) appears as the page opens.
            try await wait {
                switch scenario {
                case "error": return (try? DesktopAccessibilityDriver.element("phone-pairing-error", in: content)) != nil
                case "waiting":
                    let status = try await self.control(fixture.url, "fixture-context-status", session: session)
                    let requests = try XCTUnwrap(status["requests"] as? [[String: Any]])
                    // The progress text shows "Preparing your code…" until the relay answer is applied, which
                    // can land well after the fixture records the request on a slow runner.
                    guard requests.contains(where: { $0["path"] as? String == "/admin/cloud-relay" }),
                          let waiting = try? DesktopAccessibilityDriver.element("phone-pairing-waiting", in: content)
                    else { return false }
                    return (waiting.accessibilityTextValue() ?? waiting.accessibilityLabel()) == DesktopRelayReadiness.settingUp.message
                default: return (try? DesktopAccessibilityDriver.element("phone-pairing-qr", in: content)) != nil
                }
            }
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("scan a QR code", in: content))
            let pixel = 1 / window.backingScaleFactor
            let viewport = window.convertToScreen(hosting.convert(hosting.bounds, to: nil)).insetBy(dx: -pixel, dy: -pixel)
            phase = .geometry
            let panel = try DesktopAccessibilityDriver.element("phone-pairing-content", in: content).accessibilityFrame()
            XCTAssertGreaterThan(panel.width, 0)
            XCTAssertGreaterThanOrEqual(panel.minX, viewport.minX + DesktopDesignTokens.Layout.wideMargin)
            XCTAssertLessThanOrEqual(panel.maxX, viewport.maxX - DesktopDesignTokens.Layout.wideMargin)
            if scenario == "active" || scenario == "many" {
                let qr = try DesktopAccessibilityDriver.element("phone-pairing-qr", in: content).accessibilityFrame()
                XCTAssertTrue([qr.minX, qr.minY, qr.width, qr.height].allSatisfy(\.isFinite))
                XCTAssertGreaterThanOrEqual(qr.width, 248 - pixel)
                XCTAssertGreaterThanOrEqual(qr.height, 248 - pixel)
                XCTAssertTrue(viewport.contains(qr), "The complete scan code must be visible without scrolling after creation")
                XCTAssertTrue(viewport.contains(try DesktopAccessibilityDriver.element("phone-pairing-completion", in: content).accessibilityFrame()))
            }
            XCTAssertEqual(hosting.bounds.size, NSSize(width: parentWidth, height: 600))
            let done = try DesktopAccessibilityDriver.element("phone-pairing-done", in: content)
            XCTAssertTrue(done.isAccessibilityEnabled())
            XCTAssertTrue(viewport.contains(done.accessibilityFrame()))
            let create = try? DesktopAccessibilityDriver.element("phone-pairing-create", in: content)
            if scenario == "error" {
                let create = try XCTUnwrap(create)
                XCTAssertTrue(viewport.contains(create.accessibilityFrame()))
                XCTAssertEqual(create.accessibilityLabel(), "Try again")
            } else {
                XCTAssertNil(create, "Only a real failure offers a button; the code or its progress stands alone")
            }
            if scenario == "waiting" {
                let waiting = try DesktopAccessibilityDriver.element("phone-pairing-waiting", in: content)
                XCTAssertEqual(
                    waiting.accessibilityTextValue() ?? waiting.accessibilityLabel(),
                    DesktopRelayReadiness.settingUp.message
                )
                XCTAssertTrue(done.accessibilityFrame().minX > viewport.midX, "Done sits at the trailing edge")
            }
            if scenario == "error" {
                let error = try DesktopAccessibilityDriver.element("phone-pairing-error", in: content)
                XCTAssertEqual(error.accessibilityTextValue() ?? error.accessibilityLabel(), message)
                let errorFrame = error.accessibilityFrame()
                XCTAssertGreaterThan(errorFrame.width, 0)
                XCTAssertGreaterThan(errorFrame.height, 0)
                XCTAssertTrue(viewport.intersects(errorFrame), "The error must start inside the visible page")
                XCTAssertFalse(try DesktopAccessibilityDriver.elements(in: content)
                    .contains { $0.accessibilityIdentifier() == "phone-pairing-qr" })
            }
            let output = URL(fileURLWithPath: "/tmp/omnesis-macos-snapshots", isDirectory: true)
            try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
            if captureNativeWindow {
                phase = .capture
                try await DesktopSnapshotRenderer.captureOwnedWindow(
                    window,
                    output: output,
                    name: "phone-pairing-wrapper-" + scenario + "-" + String(Int(parentWidth)),
                    appearance: appearance,
                    requireActive: true, whenUnavailable: .continueWithNote
                )
            } else {
                // Component raster only; the original visual cases still require owned-window capture.
                let bitmap = try XCTUnwrap(content.bitmapImageRepForCachingDisplay(in: content.bounds))
                content.cacheDisplay(in: content.bounds, to: bitmap)
                let png = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
                try png.write(to: output.appendingPathComponent(
                    "phone-pairing-behavior-component-" + scenario + "-" + String(Int(parentWidth)) + "-" + appearance.rawValue + ".png"
                ))
            }
            XCTAssertNil(bridge.selectedRuntime)
            phase = .beforeCloseStatus
            let beforeClose = try await control(fixture.url, "fixture-context-status", session: session)
            let beforeRequests = try XCTUnwrap(beforeClose["requests"] as? [[String: Any]])
            XCTAssertFalse(
                beforeRequests.contains { $0["method"] as? String == "DELETE" },
                "An unrelated roster never consumes or withdraws our code"
            )
            phase = .dismissal
            try DesktopAccessibilityDriver.press("phone-pairing-done", in: content)
            try await wait { (try? DesktopAccessibilityDriver.element("phone-pairing-title", in: hosting)) == nil }
            if scenario == "active" || scenario == "many" {
                phase = .withdrawal
                var started = 0, returned = 0
                var controlFailed = false, payloadFailed = false, deleteSeen = false
                do {
                    try await wait {
                        started = min(4095, started + 1)
                        let status: [String: Any]
                        do { status = try await self.control(fixture.url, "fixture-context-status", session: session) }
                        catch { controlFailed = true
                            throw error
                        }
                        returned = min(4095, returned + 1)
                        let requests: [[String: Any]]
                        do { requests = try XCTUnwrap(status["requests"] as? [[String: Any]]) }
                        catch { payloadFailed = true
                            throw error
                        }
                        deleteSeen = requests.contains {
                            $0["method"] as? String == "DELETE" && $0["path"] as? String == "/admin/devices/pair"
                        }
                        return deleteSeen
                    }
                } catch {
                    let origin = controlFailed ? "control-request" : payloadFailed ? "status-payload" :
                        (error as? URLError)?.code == .timedOut ? "predicate-deadline" : "wait-other"
                    let facts = "phone-pairing-withdrawal origin=\(origin) started=\(started) returned=\(returned) deleteSeen=\(deleteSeen) contextCurrent=\(context.isCurrent) pageClosed=\((try? DesktopAccessibilityDriver.element("phone-pairing-title", in: hosting)) == nil) many=\(scenario == "many") dark=\(appearance == .darkAqua) compact=\(parentWidth == 720)"
                    FileHandle.standardError.write(Data((facts + "\n").utf8))
                    throw error
                }
            }
            phase = .finalStatus
            let status = try await control(fixture.url, "fixture-context-status", session: session)
            let requests = try XCTUnwrap(status["requests"] as? [[String: Any]])
            let writes = requests.filter { $0["method"] as? String != "GET" }
            XCTAssertEqual(
                writes.compactMap { $0["method"] as? String },
                scenario == "waiting" ? [] : scenario == "error" ? ["POST"] : ["POST", "POST", "POST", "DELETE"]
            )
            XCTAssertEqual(
                writes.compactMap { $0["path"] as? String },
                scenario == "waiting" ? [] : scenario == "error" ? ["/admin/devices/pair"] : [
                    "/admin/devices/pair",
                    "/admin/devices/pair-addresses",
                    "/admin/devices/pair-qr",
                    "/admin/devices/pair",
                ]
            )
            if scenario != "waiting" {
                XCTAssertEqual((writes.first?["body"] as? [String: Any])?["kind"] as? String, "ios")
            }
            if scenario == "active" || scenario == "many" {
                let qr = try XCTUnwrap(writes.first { $0["path"] as? String == "/admin/devices/pair-qr" })
                let body = try XCTUnwrap(qr["body"] as? [String: Any])
                XCTAssertEqual(body["pairingCode"] as? String, "fictional-owned-code")
                XCTAssertEqual(body["gatewayUrl"] as? String, "https://library.example.com")
            }
            if let deletion = writes.last, deletion["method"] as? String == "DELETE" {
                XCTAssertEqual((deletion["body"] as? [String: Any])?["pairingCode"] as? String, "fictional-owned-code")
            }
        } catch {
            // Closed stage only: the original error and cleanup remain authoritative.
            FileHandle.standardError.write(Data(("phone-pairing-fixture-phase:" + phase.rawValue + "\n").utf8))
            window.close()
            context.invalidate()
            await context.drain()
            throw error
        }
        window.close()
        context.invalidate()
        await context.drain()
    }
}
