// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Omnesis
@testable import OmnesisDesktop
import XCTest

/// What the Search page says when it finds less than it could, and how it asks for more results.
@MainActor
final class DesktopSearchReadinessTests: XCTestCase {
    private typealias Answers = DesktopGallerySearchAnswers

    func testEachStateOfTheLibrary() {
        XCTAssertNil(DesktopSearchReadiness(nil), "A library that does not say")
        XCTAssertNil(DesktopSearchReadiness(IndexerReadiness(status: "ready")))
        XCTAssertEqual(DesktopSearchReadiness(IndexerReadiness(status: "spawning"))?.state, .starting(progress: nil))
        XCTAssertEqual(DesktopSearchReadiness(IndexerReadiness(status: "loading-model", progress: 0.4))?.state, .starting(progress: 0.4))
        XCTAssertEqual(DesktopSearchReadiness(IndexerReadiness(status: "loading-model", progress: 1.7))?.state, .starting(progress: 1))
        let failed = DesktopSearchReadiness(IndexerReadiness(status: "failed", reason: "The model file could not be read"))
        XCTAssertEqual(failed?.state, .failed)
        XCTAssertEqual(failed?.reason, "The model file could not be read")
        let none = DesktopSearchReadiness(IndexerReadiness(status: "disabled", reason: ""))
        XCTAssertEqual(none?.state, .noModel)
        XCTAssertNil(none?.reason)
        XCTAssertEqual(none?.title, failed?.title)
        XCTAssertNotEqual(none?.message, failed?.message)
    }

    func testItAsksUntilSearchIsReady() async throws {
        let library = try await DesktopGalleryLibrary([
            "GET /search/readiness": Answers.readiness(#"{"status":"loading-model","progress":0.4}"#),
        ])
        let context = try XCTUnwrap(library.store.apiContext)
        var seen: [DesktopSearchReadiness.State?] = []
        await DesktopSearchReadiness.follow(context, every: .milliseconds(10)) { readiness in
            seen.append(readiness?.state)
            guard seen.count == 1 else { return }
            library.answer("GET /search/readiness", .status(500))
            Task {
                try await Task.sleep(for: .milliseconds(60))
                library.answer("GET /search/readiness", Answers.readiness(#"{"status":"ready"}"#))
            }
        }
        XCTAssertEqual(seen, [.starting(progress: 0.4), nil], "A failure in between changes nothing")
    }

    func testALibraryWithoutTheAnswerIsAskedOnce() async throws {
        let library = try await DesktopGalleryLibrary()
        let context = try XCTUnwrap(library.store.apiContext)
        await DesktopSearchReadiness.follow(context, every: .milliseconds(10)) { _ in XCTFail("Nothing to say") }
        XCTAssertEqual(library.fixture.requests.count { $0.url?.path == "/search/readiness" }, 1)
    }

    func testChoosingAModelOpensItsSettings() async throws {
        let library = try await DesktopGalleryLibrary(["GET /search/readiness": Answers.readiness(#"{"status":"disabled"}"#)])
        let store = library.store
        try await DrawnPage.press(DesktopSearchView(context: store.apiContext), store, "search-choose-model") {
            store.destination == .settings && store.settingsTab == "ai"
        }
    }

    func testASearchSaysWhichTimeZoneItsDatesAreIn() throws {
        func zone(_ zone: TimeZone?) throws -> String? {
            let zone = try XCTUnwrap(zone)
            return DesktopSearchView.requestBody(
                "last week", limit: 30, imagesOnly: false, detailed: false, timeZone: zone
            )["timeZone"] as? String
        }
        XCTAssertEqual(try zone(TimeZone(identifier: "Asia/Tokyo")), "Asia/Tokyo")
        XCTAssertNil(try zone(TimeZone(secondsFromGMT: 7200)), "The gateway refuses a search over a bare offset")
    }

    func testMoreResultsKeepTheirPlace() throws {
        let first = try results(["a", "b"])
        var paging = DesktopSearchPaging(text: "budget", imagesOnly: false, found: 30)
        XCTAssertFalse(paging.complete)
        paging.more = .loading
        // The longer list may rank what is already shown differently.
        let more = try paging.adding(results(["c", "b", "a"]), to: first, limit: 3)
        XCTAssertEqual(more.map(\.documentId), ["a", "b", "c"])
        XCTAssertEqual(paging.more, .idle)
        XCTAssertFalse(paging.complete)
        _ = try paging.adding(results(["c", "b", "a"]), to: more, limit: 60)
        XCTAssertTrue(paging.complete, "Fewer came than were asked for")

        XCTAssertTrue(DesktopSearchPaging(text: "budget", imagesOnly: false, found: 29).complete)
        var longest = DesktopSearchPaging(text: "budget", imagesOnly: false, found: 30)
        _ = try longest.adding(results((0 ..< 210).map { "\($0)" }), to: first, limit: 210)
        XCTAssertTrue(longest.complete)
    }

    func testTheCountSaysWhenThereMayBeMore() {
        XCTAssertEqual(DesktopSearchPaging.title(count: 1, complete: true), "1 result")
        XCTAssertEqual(DesktopSearchPaging.title(count: 35, complete: true), "35 results")
        XCTAssertEqual(DesktopSearchPaging.title(count: 30, complete: false), "First 30 results")
    }

    func testAdviceNamesTheOwnerOnlyWhenTheLibraryCouldNotReadMe() {
        let unknown = "Omnesis doesn’t know which person is you yet. Tell it in People."
        func advice(_ filter: String?, _ level: String, _ token: String?, filtered: Bool = false) -> String {
            let notice = DesktopSearchAnswer.Notice(level: level, message: "x", filter: filter, token: token)
            return DesktopSearchView.nothingAdvice([notice], filtered: filtered)
        }
        for token in ["from:me", "to:me", "With:Me"] {
            XCTAssertEqual(advice("person", "error", token), unknown, token)
        }
        XCTAssertNotEqual(advice("person", "info", "from:me"), unknown, "The owner is known and has no such items")
        XCTAssertNotEqual(advice("person", "error", "from:merida"), unknown)
        XCTAssertNotEqual(advice("date", "error", "after:someday"), unknown)
        XCTAssertNotEqual(advice(nil, "error", nil), unknown)
        XCTAssertEqual(DesktopSearchView.nothingAdvice([], filtered: true), "Try fewer words, or search every source.")
    }

    private func results(_ ids: [String]) throws -> [SearchResultItem] {
        let hits = ids.map { DesktopGallerySearchAnswers.hit($0, "mail:maya", "email", "Budget", "The budget.", day: "2026-10-02") }
        return try JSONDecoder().decode(SearchResponse.self, from: Data(#"{"results":[\#(hits.joined(separator: ","))]}"#.utf8)).results
    }
}
