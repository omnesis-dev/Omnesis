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

    private func usage(_ used: Int64?, _ sizes: [String: Int64]?, physical: Int64? = nil) throws -> DesktopStorageSnapshot.Usage? {
        let sources = sizes.map { sizes in
            let rows = sizes.map { #"{"sourceId":"\#($0)","payloadBytes":\#($1)}"# }
            return #","logical":{"sources":[\#(rows.joined(separator: ","))]}"#
        }
        let measured = used.map { #","usageBytes":\#($0)"# } ?? "", disk = physical.map { #","physical":{"totalBytes":\#($0)}"# } ?? ""
        return try JSONDecoder().decode(DesktopStorageSnapshot.self, from: Data(
            #"{"pressure":{"state":"normal"\#(measured)},"policy":{},"cleanupJobs":[],"retention":[]\#(sources ?? "")\#(disk)}"#.utf8
        )).usage
    }

    func testTheSpaceIsSplitIntoTheLargestSourcesTheOthersAndTheRest() throws {
        let sizes: [String: Int64] = ["a": 10, "b": 70, "c": 60, "d": 50, "e": 40, "f": 30, "g": 20, "h": 10, "empty": 0]
        let split = try XCTUnwrap(usage(400, sizes))
        XCTAssertEqual(split.parts.map(\.kind), ["b", "c", "d", "e", "f", "g"].map { .source($0) } + [.otherSources, .everythingElse])
        XCTAssertEqual(split.parts.map(\.bytes), [70, 60, 50, 40, 30, 20, 20, 110])
        XCTAssertEqual(split.total, 400)
        // Sizes measured at different moments can add up to more than the files take.
        let more = try XCTUnwrap(usage(50, ["a": 40, "b": 40]))
        XCTAssertEqual(more.parts.map(\.kind), [.source("a"), .source("b")])
        XCTAssertEqual([more.used, more.total], [50, 80])
        XCTAssertEqual(try usage(90, nil)?.parts.map(\.kind), [.unmeasured])
        XCTAssertEqual(try usage(nil, nil, physical: 90)?.used, 90)
        XCTAssertNil(try usage(nil, ["a": 40]), "Nothing is drawn before the library is measured")
    }

    func testRetentionEstimatesWholeMonthsAndIncludesTheLibraryWideIndexShare() throws {
        let measured = try snapshot("""
        ,"logical":{"sources":[{"sourceId":"mail","payloadBytes":1000,"months":[
            {"month":"2026-01","payloadBytes":500,"trimmableDocuments":3},
            {"month":"2026-02","payloadBytes":200,"trimmableDocuments":1},
            {"month":"2026-03","payloadBytes":100},
            {"month":"2025-12","payloadBytes":50,"trimmableDocuments":0},
            {"month":"unknown","payloadBytes":100},
            {"month":"2040-01","payloadBytes":50}]}]},
        "index":{"lexicalBytes":400,"sources":[
            {"sourceId":"mail","month":"2026-01","textBytes":300,"embeddingBytes":50},
            {"sourceId":"notes","month":"2026-01","textBytes":100,"embeddingBytes":20}]}
        """)
        let now = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-03-15T08:30:00Z"))
        let short = try XCTUnwrap(measured.retentionPreview(sourceId: "mail", days: 30, now: now))
        XCTAssertEqual(short.cutoff, now.addingTimeInterval(-30 * 86400))
        XCTAssertEqual(short.removable, 1150)
        XCTAssertEqual(short.kept, 150)
        XCTAssertEqual(short.uncertain, 350)
        XCTAssertFalse(short.partialIndex)
        XCTAssertEqual(short.points.map(\.month), ["2025-12", "2026-01", "2026-02", "2026-03"])
        XCTAssertEqual(short.points.map(\.outcome), [.kept, .removable, .uncertain, .kept])
        let longer = try XCTUnwrap(measured.retentionPreview(sourceId: "mail", days: 90, now: now))
        XCTAssertEqual(longer.removable, 0)
        let all = try XCTUnwrap(measured.retentionPreview(sourceId: "mail", days: nil, now: now))
        XCTAssertEqual(all.kept, 1650)
        XCTAssertEqual(all.removable, 0)
        XCTAssertEqual(all.uncertain, 0)
    }

    func testRetentionNeedsAnActualMonthlyMeasurementAndAValidWindow() throws {
        let legacy = try snapshot(#","logical":{"sources":[{"sourceId":"mail","payloadBytes":100}]}"#)
        let empty = try snapshot(#","logical":{"sources":[{"sourceId":"mail","payloadBytes":0,"months":[]}]}"#)
        let now = Date()
        XCTAssertNil(legacy.retentionPreview(sourceId: "mail", days: 30, now: now))
        XCTAssertNil(empty.retentionPreview(sourceId: "other", days: 30, now: now))
        XCTAssertNil(empty.retentionPreview(sourceId: "mail", days: 0, now: now))
        XCTAssertNil(empty.retentionPreview(sourceId: "mail", days: 36501, now: now))
        let preview = try XCTUnwrap(empty.retentionPreview(sourceId: "mail", days: 30, now: now))
        XCTAssertEqual(preview.removable, 0)
        XCTAssertTrue(preview.partialIndex)
    }

    func testTheDiskRuleNamesTheLibrarysOwnThresholds() throws {
        let measured = try snapshot("")
        let rule = try XCTUnwrap(measured.diskRule)
        XCTAssertTrue(rule.contains("95% full"), rule)
        XCTAssertTrue(rule.contains("less than 2 GiB free"), rule)
        XCTAssertEqual(measured.pressure.volumes?.first?.availableBytes, 250_000_000)
    }

    func testAmountsAreInTheUnitsOfTheSizeLimit() {
        let english = Locale(identifier: "en_GB")
        for (bytes, words) in [
            (0, "0 B"), (1023, "1,023 B"), (1536, "1.5 KiB"), (36_000_000, "34.3 MiB"),
            (53_687_091_200, "50 GiB"), (4_000_000_000_000, "3.6 TiB"),
        ] as [(Int64, String)] {
            XCTAssertEqual(DesktopStorageSnapshot.size(bytes, locale: english), words)
        }
        XCTAssertEqual(DesktopStorageSnapshot.size(1536, locale: Locale(identifier: "de_DE")), "1,5 KiB")
    }
}
