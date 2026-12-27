// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
@testable import Omnesis
import SwiftUI
import UIKit
import XCTest

/// What the Sources screen asks the gateway for while Add a source covers it
/// and no source is listed yet.
@MainActor
final class SourcesViewLoadingTests: XCTestCase {
    /// A gateway with no sources. `/admin/sync/status` is asked only by the
    /// sources read, so counting it counts those reads.
    private actor EmptyGateway: URLSessionLike {
        private(set) var paths: [String] = []
        private(set) var askedWhenCancelled = 0
        private(set) var cancelled = 0
        private(set) var cancelledPaths: [String] = []
        private(set) var answeredPaths: [String] = []
        private let delay: Duration

        init(delay: Duration) {
            self.delay = delay
        }

        var sourceReads: Int {
            paths.count { $0.hasSuffix("/admin/sync/status") }
        }

        func data(for request: URLRequest) async throws -> (Data, URLResponse) {
            paths.append(request.url?.path ?? "")
            if Task.isCancelled { askedWhenCancelled += 1 }
            do {
                try await Task.sleep(for: delay)
            } catch {
                cancelled += 1
                cancelledPaths.append(request.url?.path ?? "")
                throw URLError(.cancelled)
            }
            answeredPaths.append(request.url?.path ?? "")
            let body = #"{"items":[],"removedSourceIds":[],"pageInfo":{"hasMore":false,"limit":0}}"#
            return try (Data(body.utf8), XCTUnwrap(HTTPURLResponse(
                url: XCTUnwrap(request.url), statusCode: 200, httpVersion: nil, headerFields: nil
            )))
        }
    }

    private var window: UIWindow?

    override func tearDown() async throws {
        window?.isHidden = true
        window = nil
        try await super.tearDown()
    }

    private func show(_ gateway: EmptyGateway) async throws -> AppStore {
        let store = AppStore.preview()
        await store.awaitPairingRuntimeForTesting()
        let url = try XCTUnwrap(URL(string: "https://gateway.example.com"))
        store.injectAdminClientForTesting(AdminClient(baseURL: url, token: "omn_test", session: gateway))
        store.adminCoord.injectSearchClientForTesting(SearchClient(baseURL: url, token: "omn_test", session: gateway))
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(
            rootView: SourcesView(menuOpen: .constant(false)).environment(store)
        )
        window.makeKeyAndVisible()
        self.window = window
        return store
    }

    private func navigation(in controller: UIViewController?) -> UINavigationController? {
        if let navigation = controller as? UINavigationController { return navigation }
        return controller?.children.lazy.compactMap { self.navigation(in: $0) }.first
    }

    /// Waits for a step however slow the simulator is; the test's own assertion reports one that never came.
    private func wait(until done: () async -> Bool) async throws {
        for _ in 0 ..< 400 {
            if await done() { return }
            try await Task.sleep(for: .milliseconds(50))
        }
    }

    private func openAddSource() async throws {
        let navigation = try XCTUnwrap(navigation(in: window?.rootViewController))
        let item = try XCTUnwrap(navigation.topViewController?.navigationItem.trailingItemGroups.flatMap(\.barButtonItems).first)
        try UIApplication.shared.sendAction(XCTUnwrap(item.action), to: item.target, from: item, for: nil)
        try await wait { navigation.viewControllers.count == 2 }
        XCTAssertEqual(navigation.viewControllers.count, 2, "Add a source did not open")
    }

    func testAddingASourceWhileTheListLoadsDoesNotReadItAgain() async throws {
        // Slow enough that the list cannot arrive before Add a source has covered the screen.
        let gateway = EmptyGateway(delay: .seconds(60))
        let store = try await show(gateway)
        try await wait { await gateway.paths.count == 3 }
        try await openAddSource()
        try await wait { await gateway.cancelled >= 3 }
        // Time for a restarted load to show itself.
        try await Task.sleep(for: .seconds(1))

        let reads = await gateway.sourceReads
        let cancelled = await gateway.cancelled
        let askedWhenCancelled = await gateway.askedWhenCancelled
        XCTAssertEqual(cancelled, 3, "covering the screen gives up on its sources, devices and sync status")
        XCTAssertEqual(reads, 1)
        XCTAssertEqual(askedWhenCancelled, 0)
        XCTAssertNil(store.sourcesError, "giving up on a read is not a gateway failure")

        navigation(in: window?.rootViewController)?.popViewController(animated: false)
        try await wait { await gateway.sourceReads >= 2 }

        let readsAfterReturning = await gateway.sourceReads
        XCTAssertEqual(readsAfterReturning, 2, "coming back reads the list that never arrived")
        XCTAssertNil(store.sourcesError)
    }

    /// SwiftUI gives up on the page's `.task` when something covers it. Were the load to go with it, the page would
    /// say "Loading…" for as long as SwiftUI does not start it again.
    func testAddASourceKeepsLoadingWhenItIsCovered() async throws {
        let gateway = EmptyGateway(delay: .seconds(3))
        _ = try await show(gateway)
        try await wait { await gateway.paths.count >= 3 }
        try await openAddSource()
        try await wait { await gateway.paths.contains { $0.hasSuffix("/admin/source-descriptors") } }
        let navigation = try XCTUnwrap(navigation(in: window?.rootViewController))
        navigation.pushViewController(UIViewController(), animated: false)
        try await wait { await gateway.answeredPaths.contains { $0.hasSuffix("/admin/source-descriptors") } }

        let answered = await gateway.answeredPaths
        let cancelled = await gateway.cancelledPaths
        XCTAssertTrue(answered.contains { $0.hasSuffix("/admin/source-descriptors") }, "the catalogue was never read")
        XCTAssertFalse(cancelled.contains { $0.hasSuffix("/admin/source-descriptors") }, "covering the page gave up on its catalogue")
    }

    func testARefreshBehindAddASourceReadsTheListOnce() async throws {
        let gateway = EmptyGateway(delay: .milliseconds(50))
        let store = try await show(gateway)
        // The sources read asks three things and the gateway's figures two.
        try await wait { await gateway.answeredPaths.count == 5 }
        try await openAddSource()
        try await wait { await gateway.paths.contains { $0.hasSuffix("/admin/source-descriptors") } }
        // The screen underneath counts as gone only once the opening animation ends.
        try await Task.sleep(for: .seconds(1))
        let before = await gateway.sourceReads
        await store.refreshSources()
        try await Task.sleep(for: .seconds(1))

        let reads = await gateway.sourceReads
        let askedWhenCancelled = await gateway.askedWhenCancelled
        XCTAssertEqual(before, 1)
        XCTAssertEqual(reads, 2)
        XCTAssertEqual(askedWhenCancelled, 0)
        XCTAssertNil(store.sourcesError)
    }
}
#endif
