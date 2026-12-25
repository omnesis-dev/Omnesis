// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import CoreGraphics
import DesktopCore
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// Signs in to an invented provider in the real browsers of this Mac, for a source another computer
/// collects, against a real gateway. `scripts/desktop/sign-in-live.mjs` starts the other side and writes
/// the file these tests read; without it they are skipped.
@MainActor
final class DesktopSignInLiveTests: XCTestCase {
    private struct Config: Decodable {
        let connection: DesktopConnection
        let studyDeviceId: String
        /// Serves the provider's page with one of its links pressed.
        let hands: URL
    }

    private enum Browser: String, CaseIterable {
        case safari = "com.apple.Safari"
        case chrome = "com.google.Chrome"
    }

    private enum Press: String { case approve, decline, none }

    private static let source = "example-files"
    private static let returnAddress = "http://localhost:3103/oauth2callback"
    private static let output = URL(fileURLWithPath: "/tmp/omnesis-macos-snapshots", isDirectory: true)

    private var config: Config!
    private var store: DesktopStore!
    private var window: NSWindow!
    private var hosting: NSView!
    private var browser = Browser.safari
    private var press = Press.approve
    /// Provider pages the app asked to open, in order.
    private var opened: [URL] = []
    private var evidence: [String] = []

    override func setUp() async throws {
        let file = URL(fileURLWithPath: "/tmp/omnesis-macos-signin-live.json")
        guard let data = try? Data(contentsOf: file) else { throw XCTSkip("Run through scripts/desktop/sign-in-live.mjs") }
        config = try JSONDecoder().decode(Config.self, from: data)
        store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
        store.state = try JSONDecoder().decode(DesktopState.self, from: JSONSerialization.data(withJSONObject: [
            "phase": "ready", "mode": "home", "encrypted": true,
            "connection": ["url": config.connection.url.absoluteString, "token": config.connection.token],
        ]))
        store.api = try DesktopAPI(connection: config.connection)
        // The invented provider is plain HTTP, which a real one never is.
        store.trustsPage = { _ in true }
        store.openURL = { [unowned self] in open($0) }
        try FileManager.default.createDirectory(at: Self.output, withIntermediateDirectories: true)
        note("screen locked: \(Self.screenLocked)")
    }

    override func tearDown() async throws {
        window?.close()
        window = nil
        hosting = nil
        guard config != nil else { return }
        let name = "sign-in-live-\(self.name.filter(\.isLetter)).txt"
        try evidence.joined(separator: "\n").write(to: Self.output.appendingPathComponent(name), atomically: true, encoding: .utf8)
    }

    func testAddingASourceDeclinedThenApprovedInSafari() async throws {
        store.destination = .sources
        await store.refresh(reportFailure: false)
        try await mount(DesktopRootView())
        try await tap("add-source")
        try await tap("add-source-\(Self.source)")
        press = .decline
        try await tap("source-setup-continue")
        try await tap("source-auth-open")
        try await see("source-recovery-sign-in")
        XCTAssertTrue(try DesktopAccessibilityDriver.contains("declined in the browser", in: hosting))
        try capture("declined")
        press = .approve
        try await tap("source-recovery-sign-in")
        try await tap("source-auth-open")
        try await see("source-setup-added")
        await noteFrontmost("approved in \(browser)")
        try capture("added")
        XCTAssertEqual(opened.count, 2)
        let added = try await store.api?.sources().filter { $0.type == Self.source }
        XCTAssertEqual(added?.count, 1)
    }

    func testSigningInAgainInChromeIgnoresOtherRequestsAndSurvivesACancel() async throws {
        browser = .chrome
        try await mountSignInAgain()
        press = .none
        try await tap("source-setup-continue")
        try await tap("source-auth-open")
        try await see("source-auth-waiting")
        let ignored = [
            "http://localhost:3103/favicon.ico", "http://127.0.0.1:3103/oauth2callback",
            "\(Self.returnAddress)?state=another&code=stolen", "\(Self.returnAddress)?code=stolen",
        ]
        for address in ignored {
            let answered = try await status(address)
            XCTAssertEqual(answered, 404, address)
        }
        try await see("source-auth-waiting")
        try capture("waiting")
        try await tap("source-cancel-sign-in")
        try await see("source-setup-continue")
        do {
            _ = try await status(ignored[0])
            XCTFail("Nothing listens once the sign-in is cancelled")
        } catch is URLError {}
        press = .approve
        try await tap("source-setup-continue")
        try await tap("source-auth-open")
        try await see("source-setup-added")
        await noteFrontmost("approved in \(browser)")
    }

    /// A collector on this Mac holds the address and finishes the sign-in itself.
    func testAnAddressACollectorHoldsIsLeftToIt() async throws {
        browser = .chrome
        try await mountSignInAgain()
        try await tap("source-setup-continue")
        try await see("source-auth-open")
        let auth = try XCTUnwrap(flow?.auth?.pendingChallenge?.challenge.url)
        let plan = try XCTUnwrap(DesktopSignInPlan(authorizationURL: auth.absoluteString))
        let held = await DesktopSignInCatcher.start(plan: plan, pages: DesktopSourceFlow.returnPages)
        let collector = try XCTUnwrap(held)
        defer { collector.close() }
        let answered = Task { await collector.result() }
        try await tap("source-auth-open")
        guard case .code(let code, let scope) = await answered.value else { return XCTFail("The collector never got the code") }
        XCTAssertEqual(flow?.signInReturned, false, "The app did not take the collector's sign-in")
        try await store.api?.mutate(
            "POST", "admin/auth-flows/\(XCTUnwrap(flow?.flowId))/code", body: ["code": code, "scope": scope ?? ""]
        )
        try await see("source-setup-added")
    }

    func testTheAddressCanStillBePasted() async throws {
        try await mountSignInAgain()
        store.openURL = { [unowned self] in opened.append($0) }
        try await tap("source-setup-continue")
        try await tap("source-auth-open")
        try await tap("source-auth-paste-instead")
        try await see("source-auth-answer")
        press = .none
        let (page, _) = try await URLSession.shared.data(from: pressed(XCTUnwrap(opened.last)))
        let approve = try XCTUnwrap(String(bytes: page, encoding: .utf8)?.firstMatch(of: #/id="approve" href="([^"]+)"/#)?.1)
        try capture("paste")
        try DesktopAccessibilityDriver.type(
            approve.replacingOccurrences(of: "&#38;", with: "&"), into: "source-auth-answer", in: hosting
        )
        try await wait("submit") { try DesktopAccessibilityDriver.element("source-auth-submit", in: self.hosting).isAccessibilityEnabled() }
        try await tap("source-auth-submit")
        try await see("source-setup-added")
    }

    // MARK: - The app

    private var flow: DesktopSourceFlow?

    /// The page that signs in again to the account, which is the one `Sources` pushes for a lapsed source.
    private func mountSignInAgain() async throws {
        let api = try XCTUnwrap(store.api)
        let descriptors = try await api.descriptors()
        let sources = try await api.sources()
        let descriptor = try XCTUnwrap(descriptors.first { $0.id == Self.source })
        let host = sources.first { $0.type == Self.source }?.deviceId ?? config.studyDeviceId
        let flow = DesktopSourceFlow(
            descriptor: descriptor, api: api, accountId: "maya.files@example.com", hostId: host
        )
        self.flow = flow
        try await mount(SourceSetupView(flow: flow))
    }

    private func mount(_ view: some View) async throws {
        let hosting = NSHostingView(rootView: view.environment(store).omnesisTheme())
        hosting.frame = NSRect(x: 0, y: 0, width: 1080, height: 740)
        let window = NSWindow(
            contentRect: hosting.frame, styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = hosting
        NSApp.activate()
        window.makeKeyAndOrderFront(nil)
        self.window = window
        self.hosting = hosting
        try await DesktopAccessibilityDriver.materializeOwnedApplication()
    }

    private func find(_ identifier: String) throws -> DesktopAccessibilityDriver.Element? {
        try DesktopAccessibilityDriver.elements(in: hosting).first { $0.accessibilityIdentifier() == identifier }
    }

    private func see(_ identifier: String) async throws {
        try await wait(identifier) { try self.find(identifier) != nil }
    }

    private func tap(_ identifier: String) async throws {
        try await wait(identifier) { try self.find(identifier)?.isAccessibilityEnabled() == true }
        try DesktopAccessibilityDriver.press(identifier, in: hosting)
    }

    private func wait(_ what: String, _ condition: () throws -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(45)
        while ContinuousClock.now < deadline {
            if try condition() { return }
            try await Task.sleep(for: .milliseconds(100))
        }
        try? capture("failure-\(name.filter(\.isLetter))")
        try DesktopAccessibilityDriver.writeDiagnostics(hosting)
        throw DesktopAPIError.message("The app never showed \(what)")
    }

    /// Drawn offscreen, so it works on a Mac whose screen is locked.
    private func capture(_ name: String) throws {
        let bitmap = try XCTUnwrap(hosting.bitmapImageRepForCachingDisplay(in: hosting.bounds))
        hosting.cacheDisplay(in: hosting.bounds, to: bitmap)
        DesktopSnapshotRenderer.drawListRows(of: hosting, into: bitmap)
        try bitmap.representation(using: .png, properties: [:])?
            .write(to: Self.output.appendingPathComponent("sign-in-live-\(name).png"))
    }

    // MARK: - The browser

    private func open(_ page: URL) {
        opened.append(page)
        guard let application = NSWorkspace.shared.urlForApplication(withBundleIdentifier: browser.rawValue) else {
            return XCTFail("\(browser) is not installed")
        }
        NSWorkspace.shared.open([pressed(page)], withApplicationAt: application, configuration: .init()) { _, error in
            if let error { XCTFail("The browser did not open: \(error)") }
        }
    }

    /// The provider's page behind the proxy that presses `press` on it.
    private func pressed(_ page: URL) -> URL {
        let origin = "\(page.scheme ?? "")://\(page.host() ?? ""):\(page.port ?? 0)"
        let encoded = origin.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
        return URL(string: "\(config.hands.absoluteString)/\(press.rawValue)/\(encoded)\(page.absoluteString.dropFirst(origin.count))")!
    }

    private func status(_ address: String) async throws -> Int {
        let session = URLSession(configuration: .ephemeral)
        defer { session.invalidateAndCancel() }
        let (_, response) = try await session.data(from: XCTUnwrap(URL(string: address)))
        return (response as? HTTPURLResponse)?.statusCode ?? 0
    }

    // MARK: - What a test cannot decide

    private static var screenLocked: Bool {
        (CGSessionCopyCurrentDictionary() as? [String: Any])?["CGSSessionScreenIsLocked"] as? Bool ?? false
    }

    private func note(_ line: String) {
        evidence.append(line)
    }

    /// Whether the app is in front of the browser again. A locked screen has nothing in front, so there it is only noted.
    private func noteFrontmost(_ moment: String) async {
        for _ in 0 ..< 30 where !NSApp.isActive {
            try? await Task.sleep(for: .milliseconds(100))
        }
        let front = NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? "none"
        note("\(moment): app active \(NSApp.isActive), frontmost \(front)")
        if !Self.screenLocked { XCTAssertTrue(NSApp.isActive, "The app is in front once the browser is done") }
    }
}
