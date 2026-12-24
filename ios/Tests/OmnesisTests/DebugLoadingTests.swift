// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

@MainActor
final class DebugLoadingTests: XCTestCase {
    private struct Row: Decodable, Equatable, Identifiable { let id: Int }
    private typealias Page = DebugListPage<Row>

    private func rows(_ ids: Int...) -> [Row] {
        ids.map { Row(id: $0) }
    }

    func testARefreshThatFailsKeepsTheLastValue() async {
        let loader = DebugLoader<Int>()
        await loader.load { 1 }
        await loader.load { throw URLError(.timedOut) }
        XCTAssertEqual(loader.value, 1)
        XCTAssertTrue(loader.stale)
        await loader.load { throw GatewayClient.Error.notFound }
        XCTAssertFalse(loader.unsupported)
        await loader.load { 2 }
        XCTAssertFalse(loader.stale)
    }

    func testAMissingRouteOnTheFirstReadIsUnsupported() async {
        let loader = DebugLoader<Int>()
        await loader.load { throw GatewayClient.Error.notFound }
        XCTAssertTrue(loader.unsupported)
        XCTAssertFalse(loader.loading)
    }

    func testAScreenThatWentAwayIsNotAFailure() async {
        let loader = DebugLoader<Int>()
        await loader.load { throw URLError(.cancelled) }
        await loader.load { throw CancellationError() }
        XCTAssertNil(loader.error)
        XCTAssertFalse(loader.loading)
    }

    func testTheNewestOfTwoLoadsAnswers() async {
        let loader = DebugLoader<String>()
        await loader.load {
            await loader.load { "new filter" }
            return "old filter"
        }
        XCTAssertEqual(loader.value, "new filter")
        XCTAssertFalse(loader.loading)
    }

    func testPagesAreJoinedWithoutRepeatingAnItem() async {
        let pager = DebugPager<Row>()
        await pager.reload { _ in Page(items: self.rows(1, 2), nextCursor: "a") }
        await pager.loadMore { cursor in
            XCTAssertEqual(cursor, "a")
            return Page(items: self.rows(2, 3), nextCursor: "b")
        }
        XCTAssertEqual(pager.items, rows(1, 2, 3))
        XCTAssertEqual(pager.nextCursor, "b")
        await pager.loadMore { _ in Page(items: self.rows(3), nextCursor: "c") }
        XCTAssertNil(pager.nextCursor)
    }

    func testAPageOfThePreviousFilterNeverLandsUnderTheNewOne() async {
        let pager = DebugPager<Row>()
        await pager.reload { _ in Page(items: self.rows(1), nextCursor: "a") }
        await pager.loadMore { _ in
            await pager.reload(clear: true) { _ in Page(items: self.rows(7)) }
            return Page(items: self.rows(2))
        }
        XCTAssertEqual(pager.items, rows(7))
        XCTAssertFalse(pager.loadingMore)
    }

    func testAFailedNextPageKeepsTheListAndCanBeAskedAgain() async {
        let pager = DebugPager<Row>()
        await pager.reload { _ in Page(items: self.rows(1), nextCursor: "a") }
        await pager.loadMore { _ in throw URLError(.timedOut) }
        XCTAssertTrue(pager.moreFailed)
        XCTAssertEqual(pager.nextCursor, "a")
        XCTAssertEqual(pager.items, rows(1))
    }

    func testOneOwnerActionRunsAtATime() async {
        let action = DebugAction()
        var ran = 0
        await action.run {
            ran += 1
            await action.run { ran += 1 }
        }
        XCTAssertEqual(ran, 1)
        await action.run { throw URLError(.timedOut) }
        XCTAssertNotNil(action.error)
        XCTAssertFalse(action.running)
    }
}
