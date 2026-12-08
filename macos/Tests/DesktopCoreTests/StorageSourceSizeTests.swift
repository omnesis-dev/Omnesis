// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
import XCTest

/// Storage reads what each source takes the way the web page does: its documents, its vectors, its
/// indexed text, and a share of the keyword index in proportion to that text.
final class StorageSourceSizeTests: XCTestCase {
    private func snapshot(_ extra: String) throws -> DesktopStorageSnapshot {
        let json = """
        {"pressure":{"state":"normal","volumes":[{"id":"root","totalBytes":1000000000,"availableBytes":250000000}],
          "policy":{"maxDiskUsedPercent":95,"minFreeBytes":2147483648}},
         "policy":{"maxBytes":null},"cleanupJobs":[],"retention":[]\(extra)}
        """
        return try JSONDecoder().decode(DesktopStorageSnapshot.self, from: Data(json.utf8))
    }

    func testEachSourceAddsItsDocumentsVectorsTextAndShareOfTheKeywordIndex() throws {
        let measured = try snapshot("""
        ,"logical":{"sources":[{"sourceId":"mail","documents":3,"payloadBytes":1000,"months":[]},
                               {"sourceId":"notes","documents":1,"payloadBytes":200,"months":[]}]},
         "index":{"lexicalBytes":400,"embeddingBytes":0,"tables":null,"sources":[
           {"sourceId":"mail","month":"2026-01","chunkCount":2,"textBytes":300,"embeddingBytes":50},
           {"sourceId":"mail","month":"2026-02","chunkCount":1,"textBytes":100,"embeddingBytes":10},
           {"sourceId":"notes","month":"2026-02","chunkCount":1,"textBytes":100,"embeddingBytes":5}]}
        """)
        let sizes = try XCTUnwrap(measured.sourceBytes())
        // mail: 1000 + (50 + 300 + 240) + (10 + 100 + 80); notes: 200 + 5 + 100 + 80.
        XCTAssertEqual(sizes["mail"], 1780)
        XCTAssertEqual(sizes["notes"], 385)
    }

    func testSizesWaitForTheDocumentMeasurementAndAnUnmeasuredKeywordIndexAddsNothing() throws {
        XCTAssertNil(try snapshot("").sourceBytes(), "Nothing is shown before documents have been measured")
        let partial = try snapshot("""
        ,"logical":{"sources":[{"sourceId":"mail","documents":1,"payloadBytes":1000,"months":[]}]},
         "index":{"lexicalBytes":null,"embeddingBytes":0,"tables":null,"sources":[
           {"sourceId":"mail","month":"2026-01","chunkCount":1,"textBytes":300,"embeddingBytes":50}]}
        """)
        XCTAssertEqual(partial.sourceBytes()?["mail"], 1350)
    }

    func testTheDiskRuleNamesTheLibrarysOwnThresholds() throws {
        let measured = try snapshot("")
        let rule = try XCTUnwrap(measured.diskRule)
        XCTAssertTrue(rule.contains("95% full"), rule)
        XCTAssertTrue(rule.contains(ByteCountFormatter.string(fromByteCount: 2_147_483_648, countStyle: .file)), rule)
        XCTAssertEqual(measured.pressure.volumes?.first?.availableBytes, 250_000_000)
    }
}
