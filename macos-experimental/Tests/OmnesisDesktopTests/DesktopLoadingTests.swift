// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Foundation
@testable import OmnesisDesktop
import SwiftUI
import XCTest

@MainActor
final class DesktopLoadingTests: XCTestCase {
    private func makeContext() throws -> DesktopAPIContext {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StoreRefreshFixtureProtocol.self]
        let session = URLSession(configuration: configuration)
        _ = StoreRefreshFixtureProtocol.take()
        addTeardownBlock {
            session.invalidateAndCancel()
            _ = StoreRefreshFixtureProtocol.take()
        }
        let connection = try JSONDecoder().decode(
            DesktopConnection.self,
            from: Data(#"{"url":"http://localhost","token":"fixture-token"}"#.utf8)
        )
        return try DesktopAPIContext(api: DesktopAPI(connection: connection, sessionOverride: session), id: 7)
    }

    private func nextRequest() async throws -> StoreRefreshFixtureProtocol {
        let deadline = ContinuousClock.now + .seconds(3)
        while StoreRefreshFixtureProtocol.count == 0, ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(10))
        }
        return try XCTUnwrap(StoreRefreshFixtureProtocol.take().first)
    }

    func testMergeFilterChangesHideOldRowsImmediatelyAndRetirePendingPagination() async throws {
        let context = try makeContext()
        let model = DesktopMergeRulesModel()
        let all = DesktopPeopleRequest(contextID: context.id, query: "", filter: "all")
        let system = DesktopPeopleRequest(contextID: context.id, query: "", filter: "system")
        let first = Task { await model.load(kind: .all, query: "", context: context) }
        let initial = try await nextRequest()
        initial.reply(#"{"items":[],"pageInfo":{"hasMore":true,"limit":25,"nextCursor":"next"}}"#)
        await first.value
        XCTAssertTrue(model.matches(all))
        XCTAssertTrue(model.hasMore)
        XCTAssertFalse(model.matches(system), "A different segment must not present this page, even before its task starts")
        let pagination = Task { try await model.loadMore(kind: .all, query: "", context: context) }
        let older = try await nextRequest()
        XCTAssertTrue(older.request.url?.query?.contains("cursor=next") == true)
        let change = Task { await model.load(kind: .system, query: "", context: context) }
        let latest = try await nextRequest()
        XCTAssertFalse(model.matches(system))
        latest.reply(#"{"items":[]}"#)
        await change.value
        older.reply(#"{"items":[],"pageInfo":{"hasMore":true,"limit":25,"nextCursor":"obsolete"}}"#)
        try await pagination.value
        XCTAssertTrue(model.matches(system))
        XCTAssertFalse(model.matches(all))
        XCTAssertFalse(model.hasMore)
        XCTAssertNil(model.failure)
    }

    func testLateDuplicateSearchFailureCannotReplaceNewerResults() async throws {
        let context = try makeContext()
        let model = DesktopMergeCandidatesModel()
        let first = Task { await model.load(status: .pending, query: "jam", context: context) }
        let delayed = try await nextRequest()
        let change = Task { await model.load(status: .denied, query: "jamie", context: context) }
        let latest = try await nextRequest()
        latest.reply(#"{"items":[]}"#)
        await change.value
        delayed.reply("{}", status: 500)
        await first.value
        XCTAssertTrue(model.matches(.init(contextID: context.id, query: "jamie", filter: "denied")))
        XCTAssertFalse(model.matches(.init(contextID: 8, query: "jamie", filter: "denied")))
        XCTAssertNil(model.failure)
    }

    func testMergeControlsRemainAvailableWhileResultsLoad() async throws {
        try await DesktopSnapshotRenderer.render(
            NavigationStack { DesktopMergeRulesView() }.environment(DesktopStore.preview()),
            name: "merge-filter-loading", size: CGSize(width: 980, height: 640)
        ) { root in
            for id in ["merge-rules-search", "merge-rules-kind", "merge-cards-loading"] {
                XCTAssertNotNil(try? DesktopAccessibilityDriver.element(id, in: root), id)
            }
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("No merges yet", in: root))
        }
    }

    func testAskSwingInLightAndDark() async throws {
        let url = try XCTUnwrap(Bundle.main.url(forResource: "omnesis-swing", withExtension: "png"))
        let atlas = try XCTUnwrap(NSBitmapImageRep(data: Data(contentsOf: url)))
        XCTAssertEqual(atlas.pixelsWide, 720)
        XCTAssertEqual(atlas.pixelsHigh, 936)
        try await DesktopSnapshotRenderer.render(
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
                AskActivityIndicator(label: "Opening conversation…")
                AskActivityIndicator(size: 24)
            }
            .padding().background(DesktopTheme.canvas),
            name: "ask-swing", size: CGSize(width: 320, height: 160)
        )
    }

    func testLoadingShapesInLightAndDark() async throws {
        try await DesktopSnapshotRenderer.render(
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
                DesktopLoadingRows(count: 2, style: .people)
                DesktopLoadingRows(count: 2, style: .list)
                DesktopLoadingRows(count: 3, style: .detail)
                DesktopLoadingRows(count: 3, style: .chat)
                DesktopLoadingRows(count: 2, style: .compact)
                DesktopActivityIndicator("Saving…")
            }
            .padding().background(DesktopTheme.canvas),
            name: "loading-shapes", size: CGSize(width: 640, height: 720)
        )
    }
}
