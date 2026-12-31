// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// How a search asks for more results, and what the page says about them.
final class SearchPagingTests: XCTestCase {
    private func results(_ ids: [String], type: String = "email") throws -> [SearchResultItem] {
        try ids.map {
            try JSONDecoder().decode(SearchResultItem.self, from: Data("""
            {"documentId":"\($0)","sourceId":"mail:maya","documentType":"\(type)","title":"Budget",
             "sourceCreatedAt":"2026-01-01T12:00:00Z","chunkText":"The budget.","score":0.5}
            """.utf8))
        }
    }

    private func paging(found: Int, limit: Int = 30) -> SearchPaging {
        SearchPaging(round: 1, text: "budget", imagesOnly: false, found: found, limit: limit)
    }

    func testTheFirstRequestAsksForTheUsualNumber() {
        XCTAssertEqual(SearchPaging.firstLimit(imagesOnly: false), 30)
        XCTAssertEqual(SearchPaging.firstLimit(imagesOnly: true), 50)
        XCTAssertTrue(paging(found: 29).complete)
        XCTAssertFalse(paging(found: 30).complete)
        XCTAssertTrue(paging(found: 49, limit: 50).complete)
    }

    func testMoreResultsKeepTheirPlace() throws {
        let first = try results(["a", "b"])
        var paging = paging(found: 30)
        paging.more = .loading
        // The longer list may rank what is already shown differently.
        let more = try paging.adding(results(["c", "b", "a"]), to: first, limit: 3)
        XCTAssertEqual(more.map(\.documentId), ["a", "b", "c"])
        XCTAssertEqual(paging.more, .idle)
        XCTAssertFalse(paging.complete)
    }

    func testTheListEnds() throws {
        let shown = try results(["a", "b", "c"])
        var fewer = paging(found: 30)
        _ = try fewer.adding(results(["a", "b", "c", "d"]), to: shown, limit: 60)
        XCTAssertTrue(fewer.complete, "Fewer came than were asked for")
        var nothingNew = paging(found: 30)
        _ = nothingNew.adding(shown, to: shown, limit: 3)
        XCTAssertTrue(nothingNew.complete)
        var longest = paging(found: 30)
        _ = try longest.adding(results((0 ..< 210).map { "\($0)" }), to: shown, limit: 210)
        XCTAssertTrue(longest.complete)
    }

    func testTheCountSaysWhenThereMayBeMore() {
        XCTAssertEqual(SearchPaging.title(count: 1, complete: true), "1 result")
        XCTAssertEqual(SearchPaging.title(count: 35, complete: true), "35 results")
        XCTAssertEqual(SearchPaging.title(count: 30, complete: false), "First 30 results")
    }

    func testMoreResultsAddNoLineOfFiltersAboveThem() throws {
        let first = try results(["a", "b"])
        let all = try first + results(["c"], type: "note")
        XCTAssertEqual(SearchFacets(all).keepingLines(of: SearchFacets(first)).types, [])
        XCTAssertEqual(SearchFacets(all).keepingLines(of: SearchFacets(all)).types.map(\.count), [2, 1])
    }

    func testOnlyAGatewayThatCannotTellWhoMeIsMakesThePageSaySo() throws {
        func unknown(_ notices: String) throws -> Bool {
            try JSONDecoder().decode(SearchResponse.self, from: Data("{\"results\":[]\(notices)}".utf8)).ownerUnknown
        }
        XCTAssertTrue(try unknown(#","notices":[{"filter":"person","level":"error","token":"with:me","message":"m"}]"#))
        XCTAssertFalse(try unknown(#","notices":[{"filter":"person","level":"info","token":"from:me","message":"m"}]"#))
        XCTAssertFalse(try unknown(#","notices":[{"filter":"person","level":"error","token":"from:merida","message":"m"}]"#))
        XCTAssertFalse(try unknown(#","notices":[{"filter":"date","level":"error","message":"m"}]"#))
        XCTAssertFalse(try unknown(""), "A gateway that sends no notices")
    }
}
