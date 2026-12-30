// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

/// What a search in the pictured library answers.
enum DesktopGallerySearchAnswers {
    static func hit(
        _ id: String, _ source: String, _ type: String, _ title: String, _ text: String, author: String? = nil, day: String,
        score: Double = 0.8, extra: String = ""
    )
        -> String {
        let author = author.map { #","author":"\#($0)""# } ?? ""
        return #"{"documentId":"\#(id)","sourceId":"\#(source)","documentType":"\#(type)","title":"\#(title)","#
            + #""sourceCreatedAt":"\#(day)T09:15:00Z","chunkText":"\#(text)","score":\#(score)\#(author)\#(extra)}"#
    }

    static let hits = [
        hit(
            "doc-7",
            "mail:maya",
            "email",
            "Q4 budget review",
            "The planning group agreed the Q4 budget. Maya Reeves owns the first draft.",
            author: "Maya Reeves",
            day: "2026-11-30",
            score: 0.92,
            extra: #","scoreBreakdown":{"bm25Rank":1,"vectorRank":1,"rrfScore":0.0325,"rankBonus":0.05,"typeBoost":1.1,"finalScore":0.0831}"#
        ),
        hit(
            "doc-8",
            "notes:local",
            "note",
            "Budget meeting notes",
            "David Lin reviews the budget on Friday. Travel stays flat next year.",
            day: "2026-11-27",
            score: 0.84,
            extra: #","scoreBreakdown":{"bm25Rank":2,"vectorRank":4,"rrfScore":0.0311,"finalScore":0.0611}"#
        ),
        hit(
            "doc-9",
            "calendar:maya",
            "event",
            "Budget review with the planning group",
            "Meeting room 2, with David Lin and Sarah Mendez.",
            day: "2026-12-04",
            score: 0.71,
            extra: #","scoreBreakdown":{"bm25Rank":3,"rrfScore":0.0158,"finalScore":0.0408}"#
        ),
        hit(
            "doc-10",
            "files:projects",
            "file",
            "budget-2027.xlsx",
            "Budget by quarter: travel, equipment, training and events.",
            day: "2026-11-12",
            score: 0.66,
            extra: #","scoreBreakdown":{"vectorRank":2,"rrfScore":0.0154,"finalScore":0.0354}"#
        ),
        hit(
            "doc-11",
            "mail:maya",
            "email",
            "Marathon entry form",
            "Your entry for the Riverside half marathon is confirmed, within budget.",
            author: "Jamie Lopez",
            day: "2026-10-02",
            score: 0.52,
            extra: #","scoreBreakdown":{"bm25Rank":5,"finalScore":0.0201}"#
        ),
    ]

    static func results(_ hits: [String], extra: String = "") -> PortalFixture.Reply {
        .json(#"{"results":[\#(hits.joined(separator: ","))],"timing":{"totalMs":187}\#(extra)}"#)
    }

    /// What the library says about how it searched.
    static func explained(vector: String) -> String {
        #"""
        ,"query":{"original":"budget last week from:maya","effectiveText":"budget",
          "parsedFilters":{"documentTypes":[],"tags":[],"personFilters":[{"refs":["maya"],"roles":["sender","author","owner"]}]},
          "temporal":{"windows":[{"text":"last week","start":"2026-11-23T00:00:00Z","endExclusive":"2026-11-30T00:00:00Z"}],
           "strippedText":"budget","timeZone":"UTC"}},
         "models":{"embedding":"example-embedder"},
         "stages":{"bm25":{"status":"ran","durationMs":8,"candidates":50},
          "vector":\#(vector),
          "temporal":{"status":"ran","durationMs":3,"candidates":12,"eventDocuments":4,"ranking":"time"},
          "fusion":{"status":"ran","method":"rrf","rrfK":60,"bm25Weight":1,"vectorWeight":1.5,"temporalWeight":0.5,"resultCount":30}}
        """#
    }
}

/// Pictures of the whole window while searching the library.
@MainActor
final class DesktopGallerySearchTests: XCTestCase {
    private typealias Library = DesktopGalleryLibrary
    private typealias Answers = DesktopGallerySearchAnswers

    private func photograph(
        _ name: String, _ extra: DesktopGalleryLibrary.Answers = [:], pictures: Bool = false,
        prepare: @MainActor (DesktopGalleryPage) async throws -> Void
    ) async throws {
        try await DesktopGallery.photograph("gallery-library-" + name) {
            let library = try await Library(extra)
            library.store.approvals.features.imageUnderstanding = pictures
            return library.at(.search)
        } prepare: { page in
            try await page.shows(id: "library-search-input")
            try await prepare(page)
        }
    }

    private func search(_ words: String, on page: DesktopGalleryPage) async throws {
        try await page.type(words, into: "library-search-input")
        try await page.press("library-search-submit")
    }

    // MARK: Before a search

    func testTheStart() async throws {
        try await photograph("search") { try await $0.shows("Find something in your data") }
        try await photograph("search-filters") { page in
            try await page.press("search-guide-toggle")
            try await page.shows("Match an exact email address, phone number or the word me.")
        }
    }

    func testNoSourceYet() async throws {
        try await photograph("search-no-source", [
            "GET /admin/sources": .json(#"{"items":[],"pendingRemovals":[]}"#),
            "GET /admin/sync/status": .json(#"{"items":[]}"#),
        ]) { try await $0.shows("Search your mail, notes and files") }
    }

    func testChoosingSources() async throws {
        try await photograph("search-sources", ["POST /search": Answers.results(Answers.hits)]) { page in
            try await search("budget", on: page)
            try await page.shows(id: "search-document-doc-7")
            try await page.press("library-search-sources")
            try await page.press("search-source-option-mail")
        }
        try await photograph("search-sources-none") { page in
            try await page.press("library-search-sources")
            try await page.type("podcast", into: "search-source-filter")
            try await page.shows("No matching sources")
        }
    }

    // MARK: Results

    func testSearching() async throws {
        try await photograph("searching", ["POST /search": .held]) { page in
            try await search("budget", on: page)
            try await page.shows("Searching")
        }
    }

    func testResults() async throws {
        try await photograph("results", ["POST /search": Answers.results(Answers.hits)]) { page in
            try await search("budget", on: page)
            try await page.shows("5 results")
        }
        try await photograph("results-one-source", ["POST /search": Answers.results([Answers.hits[0], Answers.hits[4]])]) { page in
            try await search("budget", on: page)
            try await page.press("library-search-sources")
            try await page.press("search-source-option-mail")
            try await page.press(titled: "Done")
            try await page.shows("Remove Mail")
            try await page.shows("2 results")
        }
        let subjects = ["travel", "equipment", "training", "events", "office", "studio"]
        let many = (0 ..< 30).map { index in
            Answers.hit(
                "doc-many-\(index)", index.isMultiple(of: 3) ? "notes:local" : "mail:maya", index.isMultiple(of: 3) ? "note" : "email",
                "Budget for \(subjects[index % 6]), \(2026 - index / 6)", "The budget for \(subjects[index % 6]) stays within the plan.",
                author: index.isMultiple(of: 3) ? nil : "David Lin", day: "\(2026 - index / 6)-10-0\(index % 6 + 1)"
            )
        }
        try await photograph("results-many", ["POST /search": Answers.results(many)]) { page in
            try await search("budget", on: page)
            try await page.shows("30 results")
        }
    }

    func testResultsWithPictures() async throws {
        func preview(_ id: String) -> String {
            #","imageMatch":true,"preview":{"url":"/documents/\#(id)/preview","contentType":"image/png","width":480,"height":320,"#
                + #""capturedAt":"2026-09-12T18:30:00Z"}"#
        }
        try await photograph("results-pictures", [
            "GET /status": .json(#"{"lab":{"imageUnderstanding":true}}"#),
            "POST /search": Answers.results([
                Answers.hit(
                    "photo-1",
                    "files:projects",
                    "file",
                    "harbour-evening.png",
                    "Three boats in a harbour at sunset.",
                    day: "2026-09-12",
                    extra: preview("photo-1")
                ),
                Answers.hit(
                    "photo-2",
                    "files:projects",
                    "file",
                    "lake-morning.png",
                    "A lake between hills in the morning.",
                    day: "2026-09-10",
                    extra: preview("photo-2")
                ),
                Answers.hit(
                    "doc-12",
                    "notes:local",
                    "note",
                    "Boats to ask about",
                    "The harbour office rents small boats by the day.",
                    day: "2026-09-08"
                ),
            ], extra: #","imageMatches":6"#),
            "GET /documents/photo-1/preview": .picture(DrawnPicture.harbour.png),
            "GET /documents/photo-2/preview": .picture(DrawnPicture.lake.png),
        ], pictures: true) { page in
            try await search("boats", on: page)
            try await page.shows("6 pictures match")
            try await page.settle()
        }
    }

    // MARK: Nothing, and failures

    func testNothingFound() async throws {
        try await photograph("nothing", ["POST /search": Answers.results([])]) { page in
            try await search("zebra crossing", on: page)
            try await page.shows("No results for “zebra crossing”")
        }
        try await photograph("nothing-in-sources", ["POST /search": Answers.results([])]) { page in
            try await search("zebra crossing", on: page)
            try await page.press("library-search-sources")
            try await page.press("search-source-option-notes")
            try await page.press(titled: "Done")
            try await page.shows("Search every source")
        }
    }

    func testAFailedSearch() async throws {
        try await photograph("search-failed", ["POST /search": .status(500, #"{"error":"unavailable"}"#)]) { page in
            try await search("budget", on: page)
            try await page.shows(id: "library-search-error")
        }
    }

    // MARK: How it searched

    func testDiagnostics() async throws {
        let ran = #"{"status":"ran","durationMs":21,"candidates":50}"#
        let skipped = #"{"status":"skipped","reason":"no embedding model is assigned"}"#
        for (name, vector) in [("diagnostics", ran), ("diagnostics-skipped", skipped)] {
            let answer = Answers.results(Answers.hits, extra: Answers.explained(vector: vector))
            try await photograph(name, ["POST /search": answer]) { page in
                try await page.press("library-search-diagnostics")
                try await search("budget last week from:maya", on: page)
                try await page.shows("187 ms")
            }
        }
    }
}
