// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Foundation
import SwiftUI
@testable import OmnesisDesktop
import XCTest

private final class StatusMenuMetadataProtocol: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool {
        true
    }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest {
        request
    }

    override func startLoading() {
        guard let url = request.url, url.host == "status.example.test", request.httpMethod == "GET",
              request.value(forHTTPHeaderField: "Authorization") == "Bearer invented-menu-token",
              ["/admin/sources", "/admin/devices", "/admin/source-descriptors"].contains(url.path),
              let response = HTTPURLResponse(
                  url: url,
                  statusCode: 200,
                  httpVersion: nil,
                  headerFields: ["Content-Type": "application/json"]
              )
        else { client?.urlProtocol(self, didFailWithError: URLError(.badURL))
            return
        }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(#"{"items":[]}"#.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

@MainActor
final class DesktopStatusMenuTests: XCTestCase {
    private final class Probe {
        var main = 0
        var settings = 0
        var quit = 0
        var startup = DesktopAutomaticStartup.Status.enabled
        var actions: DesktopStatusMenu.Actions {
            .init(openMain: { self.main += 1 }, openSettings: { self.settings += 1 }, quit: { self.quit += 1 })
        }
    }

    /// A pause that remembers nothing outside this test, never the person's own paused sources.
    private func isolatedPause() throws -> DesktopCollectionPause {
        let suite = "omnesis-pause-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        addTeardownBlock { UserDefaults().removePersistentDomain(forName: suite) }
        return DesktopCollectionPause(defaults: defaults)
    }

    private func readyStore(_ probe: Probe) async throws -> (DesktopStore, URLSession) {
        let startup = DesktopAutomaticStartup(read: { probe.startup }, register: {})
        let store = DesktopStore(startRuntime: false, automaticStartup: startup, nativeOwnerVerified: true, monitorPrerequisites: false)
        store.state = try JSONDecoder().decode(DesktopState.self, from: Data(
            #"{"phase":"ready","mode":"joined","collecting":false,"encrypted":true,"installationId":"desktop-0000000000000001","connection":{"url":"https://status.example.test","token":"invented-menu-token"}}"#
                .utf8
        ))
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StatusMenuMetadataProtocol.self]
        let session = URLSession(configuration: configuration)
        store.api = try DesktopAPI(connection: XCTUnwrap(store.state.connection), sessionOverride: session)
        await store.refreshPrerequisiteMetadata()
        startup.refresh()
        XCTAssertTrue(store.sourcesLoaded)
        XCTAssertTrue(store.requiredSetupReady)
        return (store, session)
    }

    private func press(_ title: String, in controller: DesktopStatusMenu) throws {
        let index = controller.menu.indexOfItem(withTitle: title)
        XCTAssertGreaterThanOrEqual(index, 0)
        guard index >= 0 else { return }
        controller.menu.performActionForItem(at: index)
    }

    func testRealStatusButtonHasApplicationSemanticsAndOwnRemovalIsIdempotent() throws {
        let controller = try DesktopStatusMenu(store: .preview(), actions: Probe().actions, pause: isolatedPause())
        defer { controller.invalidate() }
        controller.install()
        let item = try XCTUnwrap(controller.statusItem)
        let button = try XCTUnwrap(item.button)
        XCTAssertEqual(button.accessibilityLabel(), "Omnesis")
        XCTAssertEqual(item.autosaveName, DesktopStatusMenu.autosaveName)
        XCTAssertTrue(item.isVisible)
        XCTAssertEqual(button.accessibilityIdentifier(), "Omnesis")
        XCTAssertEqual(button.image?.size, NSSize(width: 18, height: 18))
        XCTAssertEqual(button.imagePosition, .imageOnly)
        XCTAssertNil(item.menu, "The status button handles primary and secondary clicks")
        XCTAssertTrue(button.target === controller)
        XCTAssertNotNil(button.action)
        XCTAssertEqual(controller.popover.behavior, .transient)
        controller.install()
        XCTAssertTrue(controller.statusItem === item)
        controller.invalidate()
        controller.invalidate()
        XCTAssertNil(controller.statusItem)
        XCTAssertNil(item.menu)
        XCTAssertNil(button.action)
        XCTAssertFalse(controller.popover.isShown)
        XCTAssertNil(controller.popover.contentViewController)
        controller.install()
        XCTAssertNil(controller.statusItem, "An invalidated owner cannot recreate its status item")
    }

    func testNativeCommandTitlesAndAccessibilityLabelsMatch() throws {
        let controller = try DesktopStatusMenu(store: .preview(), actions: Probe().actions, pause: isolatedPause())
        controller.install()
        defer { controller.invalidate() }
        for title in ["Tell Omnesis…", "Ask Omnesis…", "Search anything…", "Sync Now", "Open Omnesis", "Settings…", "Quit Omnesis"] {
            let matches = controller.menu.items.filter { $0.title == title }
            XCTAssertEqual(matches.count, 1)
            let item = try XCTUnwrap(matches.first)
            XCTAssertEqual(item.title, title)
            XCTAssertEqual(item.accessibilityLabel(), title)
            XCTAssertNotNil(item.action)
            XCTAssertTrue(item.target === controller)
        }
    }

    func testMenuOpeningProjectsCurrentReadinessWithoutAWindowOrAnOSGrant() async throws {
        let probe = Probe()
        let (store, session) = try await readyStore(probe)
        defer { session.invalidateAndCancel() }
        let controller = try DesktopStatusMenu(store: store, actions: probe.actions, pause: isolatedPause())
        controller.install()
        defer { controller.invalidate() }
        XCTAssertNil(controller.menu.item(withTitle: "Sources"))
        XCTAssertNil(controller.menu.item(withTitle: "Review setup"))
        controller.menuWillOpen(controller.menu)
        let status = try XCTUnwrap(controller.menu.item(at: 0))
        XCTAssertEqual(status.title, "Library ready")
        XCTAssertNotNil(status.image, "The status item carries a coloured dot")
        XCTAssertFalse(status.isEnabled, "A ready library is information only")
        probe.startup = .disabled
        store.automaticStartup.refresh()
        controller.menuWillOpen(controller.menu)
        XCTAssertEqual(status.title, "Needs you: Turn on Open at Login")
        XCTAssertEqual(status.accessibilityLabel(), "Needs you: Turn on Open at Login")
        XCTAssertEqual(controller.statusItem?.button?.accessibilityValue() as? String, "Needs you")
        XCTAssertTrue(status.isEnabled)
        controller.menu.performActionForItem(at: 0)
        XCTAssertEqual(store.destination, .setup)
        XCTAssertEqual(probe.main, 1)
        store.state = DesktopState(phase: .waiting, message: "An invented library is unavailable.")
        controller.menuNeedsUpdate(controller.menu)
        XCTAssertEqual(status.title, "Connecting…")
        XCTAssertFalse(status.isEnabled)
        XCTAssertFalse(controller.menu.items.contains { $0.title.contains("invented library") },
                       "Raw runtime messages stay in the window and the log")
        XCTAssertEqual(controller.menu.item(withTitle: "Ask Omnesis…")?.isEnabled, false)
        XCTAssertEqual(controller.menu.item(withTitle: "Sync Now")?.isEnabled, false)
        XCTAssertEqual(controller.menu.item(withTitle: "Open Omnesis")?.isEnabled, true)
    }

    func testQuitOnAMacThatOnlyUsesTheLibraryNeverClaimsToCollect() async throws {
        let (store, session) = try await readyStore(Probe())
        defer { session.invalidateAndCancel() }
        store.state = DesktopState(
            phase: .ready, mode: "joined", connection: store.state.connection, encrypted: true,
            installationId: store.state.installationId, collecting: false
        )
        let controller = try DesktopStatusMenu(store: store, actions: Probe().actions, pause: isolatedPause())
        controller.install()
        defer { controller.invalidate() }
        controller.menuNeedsUpdate(controller.menu)
        let labels = controller.menu.items.compactMap { $0.accessibilityLabel() }
        XCTAssertTrue(labels.contains("Your library stays on the other computer."))
        XCTAssertFalse(labels.contains("Collecting keeps running after you quit."))
    }

    func testActualMenuActionsUseTheirCallbacksAndRecheckAvailabilityAtDispatch() async throws {
        let router = DesktopActionRouter.shared
        let previous = router.pending
        defer { router.pending = previous }
        router.pending = nil
        let probe = Probe()
        let (store, session) = try await readyStore(probe)
        defer { session.invalidateAndCancel() }
        let controller = try DesktopStatusMenu(store: store, actions: probe.actions, pause: isolatedPause())
        controller.install()
        defer { controller.invalidate() }
        for (title, destination) in [("Ask Omnesis…", DesktopStore.Destination.ask), ("Tell Omnesis…", .notes)] {
            try press(title, in: controller)
            XCTAssertEqual(store.destination, destination)
            if destination == .ask {
                let request = try XCTUnwrap(router.pending)
                XCTAssertNil(request.question)
                XCTAssertFalse(request.sends)
                XCTAssertTrue(router.consume(request))
            } else {
                XCTAssertNil(router.pending)
            }
        }
        XCTAssertEqual(probe.main, 2)
        try press("Settings…", in: controller)
        XCTAssertEqual(probe.settings, 1)
        try press("Quit Omnesis", in: controller)
        XCTAssertEqual(probe.quit, 1)
        // Simulate a queued menu action after its earlier enabled projection became stale.
        store.state = DesktopState(phase: .waiting)
        try press("Ask Omnesis…", in: controller)
        XCTAssertEqual(probe.main, 2)
        XCTAssertEqual(store.destination, .notes)
        XCTAssertNil(router.pending)
        try press("Open Omnesis", in: controller)
        XCTAssertEqual(probe.main, 3)
        let queuedItem = try XCTUnwrap(controller.menu.item(withTitle: "Open Omnesis"))
        let queuedAction = try XCTUnwrap(queuedItem.action)
        controller.invalidate()
        XCTAssertNil(queuedItem.action)
        XCTAssertTrue(NSApp.sendAction(queuedAction, to: controller, from: queuedItem))
        XCTAssertEqual(probe.main, 3, "A queued owned action cannot dispatch after its controller is invalidated")
    }

    func testPopoverExposesLibraryScopeAndRoutesSearchThroughTheSameWindow() async throws {
        let probe = Probe()
        let (store, session) = try await readyStore(probe)
        defer { session.invalidateAndCancel() }
        let controller = try DesktopStatusMenu(store: store, actions: probe.actions, pause: isolatedPause())
        controller.install()
        defer { controller.invalidate() }
        let panel = try DesktopStatusPopover(model: XCTUnwrap(controller.model), perform: controller.perform)
        try await DesktopSnapshotRenderer.render(panel, name: "status-popover-joined", size: CGSize(width: 336, height: 400)) { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Connected to remote library", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("No sources added", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Your library stays on the other computer.", in: view))
            XCTAssertFalse(try DesktopAccessibilityDriver.element("menu-sync", in: view).isAccessibilityEnabled())
            for id in ["ask", "tell", "open", "settings", "quit"] {
                XCTAssertTrue(try DesktopAccessibilityDriver.element("menu-" + id, in: view).isAccessibilityEnabled())
            }
            let before = probe.main
            try DesktopAccessibilityDriver.press("menu-search", in: view)
            XCTAssertEqual(store.destination, .search)
            XCTAssertEqual(probe.main, before + 1)
        }
        store.state = DesktopState(phase: .waiting)
        let before = probe.main
        controller.perform(.search)
        XCTAssertEqual(probe.main, before, "A stale popover cannot navigate into a closed library")
    }

    func testPopoverShowsLocalSourceHealthAndOnlyOffersPauseWhereSupported() async throws {
        let model = DesktopStatusMenuModel(.init(
            library: DesktopLibraryStatus(kind: .ready, label: "Ready"), libraryOpen: true,
            itemCount: 128, sourceCount: 4, enabledCount: 3, synced: true, localSources: 2
        ))
        let panel = DesktopStatusPopover(model: model) { _ in }
        try await DesktopSnapshotRenderer.render(panel, name: "status-popover-local", size: CGSize(width: 336, height: 430)) { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Running locally", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Last sync complete", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("4 sources · 3 enabled", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.element("menu-sync", in: view).isAccessibilityEnabled())
            XCTAssertTrue(try DesktopAccessibilityDriver.element("menu-pause", in: view).isAccessibilityEnabled())
        }
    }

    func testDelegateInstallsOnceForEitherConfigurationLaunchOrderWithoutRootAppearance() throws {
        for configuredFirst in [false, true] {
            let delegate = DesktopApplicationDelegate()
            delegate.collectionPause = try isolatedPause()
            let store = DesktopStore.preview()
            let probe = Probe()
            let router = DesktopActionRouter(), laterRouter = DesktopActionRouter()
            let notification = Notification(name: NSApplication.didFinishLaunchingNotification)
            if configuredFirst { delegate.configure(store: store, actions: probe.actions, router: router) }
            delegate.applicationDidFinishLaunching(notification)
            if !configuredFirst { delegate.configure(store: store, actions: probe.actions, router: router) }
            let controller = try XCTUnwrap(delegate.statusMenu)
            defer { controller.invalidate() }
            let item = try XCTUnwrap(controller.statusItem)
            XCTAssertTrue(controller.pause === delegate.collectionPause)
            delegate.configure(store: store, actions: Probe().actions, router: laterRouter)
            delegate.applicationDidFinishLaunching(notification)
            XCTAssertNil(laterRouter.presentMain, "Only the first configuration installs the router's window action")
            router.presentMain?()
            XCTAssertEqual(probe.main, 1, "A question from Spotlight or Siri opens the window through the first scene actions")
            XCTAssertTrue(delegate.statusMenu === controller)
            XCTAssertTrue(controller.statusItem === item)
            XCTAssertTrue(delegate.store === store)
            try press("Open Omnesis", in: controller)
            XCTAssertEqual(probe.main, 2, "Repeated App.body evaluation must retain the first immutable scene actions")
            XCTAssertFalse(delegate.applicationShouldTerminateAfterLastWindowClosed(NSApp))
        }
    }
}
