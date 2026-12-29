// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// The line the Sources page opens with: indexing first, then the pictures.
final class SourcesOverviewStatusTests: XCTestCase {
    private func index(_ indexed: Int, errors: Int = 0, enabled: Bool = true, state: String = "running") -> IndexStats {
        IndexStats(
            enabled: enabled,
            state: state,
            totalIndexed: indexed,
            totalIndexErrors: errors,
            totalChunks: nil,
            watermark: nil,
            model: nil,
            bySource: nil
        )
    }

    /// `GET /status` of a gateway with 200 documents.
    private func status(_ extra: String = "") throws -> StatusSnapshot {
        try JSONDecoder().decode(StatusSnapshot.self, from: Data(#"{"documents":{"total":200,"bySource":{}}\#(extra)}"#.utf8))
    }

    private func text(_ index: IndexStats?, _ extra: String = "") throws -> String {
        try SourcesOverviewStatus(index: index, status: status(extra)).text
    }

    private let reading = #","imageSearch":{"state":"indexing","images":300,"embedded":190,"failed":9}"#
    private let read = #","imageSearch":{"state":"ready","images":300,"embedded":291,"failed":9}"#

    func testAGatewayWithoutPicturesSaysHowIndexingIs() throws {
        XCTAssertEqual(try text(nil), "Indexer off")
        XCTAssertEqual(try text(index(200, enabled: false)), "Indexer off")
        XCTAssertEqual(try text(index(200, state: "disabled")), "Indexer off")
        XCTAssertEqual(try text(index(199)), "Indexing 99%")
        XCTAssertEqual(try text(index(0)), "Indexing 0%")
        XCTAssertEqual(try text(index(198, errors: 2)), "Up to date")
    }

    func testPicturesAreReportedOnceEveryTextIsIndexed() throws {
        XCTAssertEqual(try text(index(100), reading), "Indexing 50%")
        XCTAssertEqual(try text(index(200, enabled: false), reading), "Indexer off")
        XCTAssertEqual(try text(index(200), reading), "Reading pictures 66%")
        XCTAssertEqual(try text(index(200), #","imageSearch":{"state":"indexing"}"#), "Reading pictures 0%")
        XCTAssertEqual(try text(index(200), read), "Up to date")
        for state in ["off", "unavailable"] {
            XCTAssertEqual(
                try text(
                    index(200),
                    #","imageSearch":{"state":"\#(state)","images":300},"imageCaptions":{"state":"\#(state)","images":300}"#
                ),
                "Up to date"
            )
        }
    }

    func testDescribingFollowsReading() throws {
        let describing = #","imageCaptions":{"state":"describing","images":300,"described":40,"nothing":5,"failed":5,"waiting":50}"#
        XCTAssertEqual(try text(index(200), reading + describing), "Reading pictures 66%")
        XCTAssertEqual(try text(index(200), read + describing), "Describing pictures 50%")
        // A gateway that says neither what failed nor what waits.
        XCTAssertEqual(
            try text(index(200), #","imageCaptions":{"state":"describing","images":300,"described":40,"nothing":5}"#),
            "Describing pictures 15%"
        )
        XCTAssertEqual(try text(index(200), read + #","imageCaptions":{"state":"ready","images":300,"described":300}"#), "Up to date")
    }
}
