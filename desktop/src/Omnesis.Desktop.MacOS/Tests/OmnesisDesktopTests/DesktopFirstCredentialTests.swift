// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// A new library gives this application its own credential soon after setup, which is when the first
/// source is being added.
@MainActor
final class DesktopFirstCredentialTests: XCTestCase {
    private struct Root: View {
        @Environment(DesktopStore.self) private var store

        var body: some View {
            DesktopLibraryStack {
                DesktopSourcesView(observeHealth: false, context: store.apiContext)
            }.id(store.apiContextEpoch).omnesisTheme()
        }
    }

    private func state(_ url: URL, token: String, device: String?, mode: String = "home") throws -> DesktopState {
        var connection: [String: Any] = ["url": url.absoluteString, "token": token, "collectorDeviceId": "local"]
        connection["deviceId"] = device
        let state: [String: Any] = [
            "phase": "ready", "mode": mode, "encrypted": true, "collecting": true,
            "installationId": "desktop-0000000000000001", "connection": connection,
        ]
        return try JSONDecoder().decode(DesktopState.self, from: JSONSerialization.data(withJSONObject: state))
    }

    private func open(_ library: DesktopAPI, mode: String = "home") throws -> DesktopStore {
        let store = DesktopStore(startRuntime: false, nativeOwnerVerified: true, monitorPrerequisites: false)
        store.makeAPI = { try DesktopAPI(connection: $0, sessionOverride: library.session) }
        store.state = try state(library.connection.url, token: "invented-token", device: nil, mode: mode)
        store.api = library
        store.destination = .sources
        return store
    }

    private func mail() throws -> DesktopDescriptor {
        let all = try JSONDecoder().decode([DesktopDescriptor].self, from: Data(SourceRenderFixtures.descriptorsJSON().utf8))
        return try XCTUnwrap(all.first { $0.id == "mail" })
    }

    func testAnOpenSourceFormGoesOnWithTheNewCredential() async throws {
        let library = try SourceRenderFixtures.library()
        let store = try open(library.api)
        await store.refresh()
        let descriptor = try mail()
        store.sourceCatalog = DesktopSourceCatalogSelection()
        store.sourceCatalog?.chosen = .init(descriptor: descriptor, added: [])

        let host = NSHostingView(rootView: Root().environment(store))
        host.frame = NSRect(x: 0, y: 0, width: 900, height: 700)
        let window = NSWindow(contentRect: host.frame, styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = host
        window.makeKeyAndOrderFront(nil)
        defer {
            window.contentView = nil
            window.close()
            store.api = nil
            library.close()
        }
        let draft = store.sourceDraft(descriptor, api: library.api)
        try await wait("the form", draft) { draft.pages == 1 && draft.descriptorDeviceId == "local" }
        draft.params["folders"] = "Unfinished folder"
        draft.credentials = ["key": "fictional-value"]

        store.state = try state(library.api.connection.url, token: "own-token", device: "app")
        let next = try XCTUnwrap(store.api)
        XCTAssertFalse(next === library.api)
        XCTAssertEqual(next.connection.token, "own-token")
        XCTAssertTrue(draft.api === next)
        // The page that is replaced goes away and the new one opens, in either order.
        try await Task.sleep(for: .milliseconds(200))
        try await wait("the form on the new credential", draft) { draft.pages == 1 }
        // The page that was replaced has gone by now, and it must not have ended the setup.
        try await Task.sleep(for: .milliseconds(2500))
        XCTAssertEqual(draft.pages, 1)
        XCTAssertTrue(store.sourceDraft(descriptor, api: next) === draft)
        XCTAssertEqual(store.sourceCatalog?.chosen?.id, "mail")
        XCTAssertEqual(draft.params["folders"], "Unfinished folder")
        XCTAssertEqual(draft.credentials, ["key": "fictional-value"])
        XCTAssertEqual(draft.isCurrentAPI?(), true)
        await store.refresh()
        let used = SourceRenderLibrary.received(library.api.connection.url.host ?? "").compactMap(\.authorization)
        XCTAssertEqual(used.last, "Bearer own-token")
    }

    func testASourceStartedFromTheSourcesPageStaysOpenToo() throws {
        let library = try SourceRenderFixtures.library()
        let store = try open(library.api)
        defer {
            // The new credential starts a read of the library, which must not outlive its session.
            store.api = nil
            library.close()
        }
        store.startingSource = try mail()
        store.state = try state(library.api.connection.url, token: "own-token", device: "app")
        XCTAssertEqual(store.startingSource?.id, "mail")
        store.destination = .ask
        XCTAssertNil(store.startingSource)
    }

    func testAnotherCredentialLaterStillClosesTheForm() throws {
        let library = try SourceRenderFixtures.library()
        defer { library.close() }
        for mode in ["home", "joined"] {
            let store = try open(library.api, mode: mode)
            if mode == "home" {
                store.state = try state(library.api.connection.url, token: "own-token", device: "app")
            }
            let api = try XCTUnwrap(store.api)
            let descriptor = try mail()
            store.startingSource = descriptor
            let draft = store.sourceDraft(descriptor, api: api)
            draft.credentials = ["key": "fictional-value"]
            store.state = try state(library.api.connection.url, token: "third-token", device: "app", mode: mode)
            XCTAssertNil(store.api)
            XCTAssertNil(store.startingSource)
            XCTAssertTrue(draft.credentials.isEmpty)
            XCTAssertEqual(draft.isCurrentAPI?(), false)
        }
    }

    private func wait(_ what: String, _ draft: DesktopSourceFlow, _ condition: () -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(5)
        while !condition() {
            guard ContinuousClock.now < deadline else {
                return XCTFail(
                    "Timed out waiting for \(what): \(draft.pages) pages, computer \(draft.descriptorDeviceId ?? "none"), \(draft.error ?? "no error")"
                )
            }
            try await Task.sleep(for: .milliseconds(20))
        }
    }
}
