// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Omnesis
@testable import OmnesisDesktop
import SwiftUI
import XCTest

@MainActor
final class DesktopSearchDiagnosticsTests: XCTestCase {
    private func response(_ json: String) throws -> SearchResponse {
        try JSONDecoder().decode(SearchResponse.self, from: Data(json.utf8))
    }

    private let explained = #"""
    {"results":[{"documentId":"doc-1","sourceId":"notes-1","documentType":"note","title":"Q4 budget review",
      "sourceCreatedAt":"2026-10-01T09:15:00Z","chunkText":"The planning group agreed the Q4 budget.","score":0.0325,
      "scoreBreakdown":{"bm25Rank":4,"vectorRank":1,"temporalRank":2,"rrfScore":0.0325,"rankBonus":0.05,"typeBoost":1.1,"finalScore":0.0831}}],
     "query":{"original":"budget last week from:maya","effectiveText":"budget",
      "parsedFilters":{"documentTypes":["note"],"tags":["work"],"dateFrom":"2026-09-01",
       "personFilters":[{"refs":["maya"],"roles":["sender","author","owner"]},{"refs":["david"]}]},
      "temporal":{"windows":[{"text":"last week","start":"2026-09-28T00:00:00Z","endExclusive":"2026-10-05T00:00:00Z"}],
       "strippedText":"budget","timeZone":"UTC"}},
     "models":{"embedding":"example-embedder"},
     "timing":{"totalMs":187},
     "stages":{"bm25":{"status":"ran","durationMs":8,"candidates":50},
      "vector":{"status":"skipped","reason":"no embedding model is assigned"},
      "temporal":{"status":"ran","durationMs":3,"candidates":12,"eventDocuments":4,"ranking":"time"},
      "fusion":{"status":"ran","method":"rrf","rrfK":60,"bm25Weight":1,"vectorWeight":1.5,"temporalWeight":0.5,"resultCount":30}}}
    """#

    func testItSaysHowTheSearchWasReadAndWhyAStageWasLeftOut() throws {
        let shown = try DesktopSearchDiagnostics(response(explained), timeZone: XCTUnwrap(TimeZone(identifier: "UTC")))
        XCTAssertEqual(shown.query.map { "\($0.title): \($0.text)" }, [
            "Original: “budget last week from:maya”",
            "Effective: “budget”",
            "Time: last week → 2026-09-28 – 2026-10-04",
            "Filters: type:note · from:maya · with:david · tag:work · after:2026-09-01",
        ])
        XCTAssertEqual(shown.stages.map { "\($0.title): \($0.text)" }, [
            "BM25: 50 candidates · 8ms",
            "Vector: skipped — no embedding model is assigned",
            "Time window: 12 candidates · 3ms · 4 about the window · listed by time",
            "Fusion: RRF(k=60, bm25=1, vector=1.5, time=0.5) → 30 results",
        ])
        XCTAssertEqual(shown.summary, "Took 187ms")
        XCTAssertEqual(
            try DesktopSearchDiagnostics.scores(response(explained).results[0].scoreBreakdown),
            "BM25: #4 · Vec: #1 · Time: #2 · RRF: 0.0325 · Rank bonus: +0.050 · Type: 1.100x · Final: 0.0831"
        )
    }

    func testItSaysHowPicturesTookPart() throws {
        let found = try response(#"""
        {"results":[{"documentId":"photo-1","sourceId":"photos-1","documentType":"photo","title":"IMG_2041.HEIC",
          "sourceCreatedAt":"2026-10-01T09:15:00Z","chunkText":"Boats at anchor.","score":0.03,
          "scoreBreakdown":{"imageRank":3,"imageStrength":0.8123,"finalScore":0.03}}],
         "stages":{"image":{"status":"ran","durationMs":6,"candidates":12},
          "fusion":{"status":"ran","method":"rrf","rrfK":60,"imageWeight":1.25,"resultCount":12}}}
        """#)
        XCTAssertEqual(DesktopSearchDiagnostics(found).stages.map { "\($0.title): \($0.text)" }, [
            "Image: 12 candidates · 6ms",
            "Fusion: RRF(k=60, image=1.25) → 12 results",
        ])
        XCTAssertEqual(
            DesktopSearchDiagnostics.scores(found.results[0].scoreBreakdown), "Image: #3 · Match strength: 0.81 · Final: 0.0300"
        )
    }

    func testOneResultIsCountedAsOne() throws {
        for (count, candidates, results) in [(1, "1 candidate", "1 result"), (2, "2 candidates", "2 results")] {
            for (method, before) in [("rrf", "RRF() → "), ("bm25-only", "BM25-only → "), ("vector-only", "")] {
                let found = try DesktopSearchDiagnostics(response("""
                {"results":[],"stages":{"bm25":{"status":"ran","candidates":\(count)},
                 "fusion":{"status":"ran","method":"\(method)","resultCount":\(count)}}}
                """))
                XCTAssertEqual(found.stages.map(\.text), [candidates, before + results])
            }
        }
    }

    func testALibraryThatReportsNoStagesStillSaysHowLongItTook() throws {
        let timed = try DesktopSearchDiagnostics(response(
            #"{"results":[],"timing":{"totalMs":12,"bm25Ms":4,"bm25Candidates":0}}"#
        ))
        XCTAssertEqual(timed.query.map(\.text), ["none"])
        XCTAssertEqual(timed.stages.map(\.text), ["0 candidates · 4ms"])
        XCTAssertEqual(timed.summary, "Took 12ms")
        let silent = try DesktopSearchDiagnostics(response(#"{"results":[]}"#))
        XCTAssertEqual(silent.stages.map(\.text), ["no stages ran"])
        XCTAssertNil(silent.summary)
        XCTAssertEqual(DesktopSearchDiagnostics.scores(nil), "")
    }

    func testTheDetailsStandAboveTheResultsAndStayWithNoResults() async throws {
        let found = try response(explained)
        let details = DesktopSearchDiagnostics(found)
        let store = DesktopStore.preview()
        for (name, results) in [("library-search-diagnostics", found.results), ("library-search-diagnostics-none", [])] {
            try await DesktopSnapshotRenderer.render(
                NavigationStack {
                    DesktopSearchView(
                        initialQuery: "budget", initialCompletedQuery: "budget", initialResults: results, initialDiagnostics: details
                    )
                }.environment(store),
                name: name, size: CGSize(width: 860, height: 760)
            ) { view in
                XCTAssertTrue(try DesktopAccessibilityDriver.contains("skipped — no embedding model is assigned", in: view))
                XCTAssertTrue(try DesktopAccessibilityDriver.contains("from:maya", in: view))
                if results.isEmpty {
                    XCTAssertTrue(try DesktopAccessibilityDriver.contains("No results for “budget”", in: view))
                } else {
                    let row = try DesktopAccessibilityDriver.element("search-document-doc-1", in: view)
                    XCTAssertTrue(try XCTUnwrap(row.accessibilityTextValue()).contains("BM25: #4 · Vec: #1"))
                }
            }
        }
    }
}
