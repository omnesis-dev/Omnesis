// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import DesktopCore
import XCTest

final class StoragePresentationTests: XCTestCase {
    func testMemoryBudgetValidationMatchesMinimumAndRejectsFractions() {
        for value in ["0", "255", "256.5", "inf", "1048577"] {
            XCTAssertNil(DesktopMemorySettings.mebibytes(value))
        }
        XCTAssertEqual(DesktopMemorySettings.mebibytes("256"), 256)
        XCTAssertEqual(DesktopMemorySettings.mebibytes("4096"), 4096)
    }

    func testQuotaRejectsInvalidOverflowAndNonpositiveLimits() {
        for value in ["", "NaN", "inf", "-1", "0", "0.000000000000000001", "1000000000000000"] {
            XCTAssertNil(DesktopStorageSnapshot.quotaBytes(gibibytes: value))
        }
        XCTAssertEqual(DesktopStorageSnapshot.quotaBytes(gibibytes: "1.5"), 1_610_612_736)
    }

    func testRetentionRequiresBoundedWholeDays() {
        for value in ["", "0", "-1", "1.5", "36501"] {
            XCTAssertNil(DesktopStorageSnapshot.retentionDays(value))
        }
        XCTAssertEqual(DesktopStorageSnapshot.retentionDays("30"), 30)
    }

    func testCleanupCutoffMatchesCanonicalUTCWithMilliseconds() {
        XCTAssertEqual(DesktopStorageSnapshot.cutoff(Date(timeIntervalSince1970: 0)), "1970-01-01T00:00:00.000Z")
    }

    func testRemovingHistoryStopsAtTheStartOfTheDayPickedWhateverTimeThePickerHolds() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try XCTUnwrap(TimeZone(identifier: "Europe/Paris"))
        for hour in [0, 9, 23] {
            let picked = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 3, day: 10, hour: hour, minute: 30)))
            XCTAssertEqual(DesktopStorageSnapshot.cleanupCutoff(picked, calendar: calendar), "2026-03-09T23:00:00.000Z")
        }
    }

    func testCancelledAndPendingDeletionNeverClaimCompletion() throws {
        let decoder = JSONDecoder()
        let cancelled = try decoder.decode(
            DesktopStorageSnapshot.CleanupJob.self,
            from: Data(
                #"{"id":"fixture","target":"backups","state":"cancelled","removed":2,"protected":1,"hasPendingRemoval":false,"error":null}"#
                    .utf8
            )
        )
        XCTAssertFalse(cancelled.active)
        XCTAssertFalse(cancelled.finished)
        XCTAssertEqual(cancelled.title, "Backups")
        XCTAssertEqual(cancelled.counts, "2 removed, 1 kept for safety")
        let pending = try decoder.decode(
            DesktopStorageSnapshot.CleanupJob.self,
            from: Data(
                #"{"id":"fixture","target":"backups","state":"failed","removed":2,"protected":1,"hasPendingRemoval":true,"error":"Fixture refusal"}"#
                    .utf8
            )
        )
        XCTAssertFalse(pending.finished)
        XCTAssertEqual(pending.counts, "2 removed, 1 kept for safety. Some items still have to go.")
    }

    func testHistoryBeingTrimmedIsReportedAndAnOlderLibraryThatDoesNotSayIsAtRest() throws {
        func snapshot(_ more: String) throws -> DesktopStorageSnapshot {
            try JSONDecoder().decode(DesktopStorageSnapshot.self, from: Data(#"""
            {"pressure":{"state":"normal","usageBytes":1},"policy":{"maxBytes":null},"cleanupJobs":[],"retention":[],
             "logical":{"sources":[]}\#(more)}
            """#.utf8))
        }
        let older = try snapshot("")
        XCTAssertFalse(older.trims(sourceId: "mail:maya"))
        XCTAssertFalse(older.moving)
        let trimming = try snapshot(#","trimJobs":[{"sourceId":"mail:maya","state":"running"},{"sourceId":"notes:local","state":"completed"}]"#)
        XCTAssertTrue(trimming.trims(sourceId: "mail:maya"))
        XCTAssertFalse(trimming.trims(sourceId: "notes:local"))
        XCTAssertTrue(trimming.moving)
    }

    func testStorageAdviceDistinguishesDiskPressureFromQuota() throws {
        func advice(_ reasons: [String]) throws -> String {
            let data = try JSONSerialization.data(withJSONObject: ["state": "blocked", "reasons": reasons])
            return try JSONDecoder().decode(DesktopStorageSnapshot.Pressure.self, from: data).nextStep
        }
        XCTAssertTrue(try advice(["quota"]).contains("Raise the library limit"))
        XCTAssertTrue(try advice(["disk-used"]).contains("Free up space"))
        XCTAssertTrue(try advice(["disk-reserve", "quota"]).contains("Free up disk space and check the library limit"))
        XCTAssertFalse(try advice([]).contains("Raise"))
    }

    func testUnknownMeasurementNeverBecomesZero() throws {
        let snapshot = try JSONDecoder().decode(
            DesktopStorageSnapshot.self,
            from: Data(
                #"{"pressure":{"state":"unknown","usageBytes":null,"measuredAt":null},"policy":{"maxBytes":null},"cleanupJobs":[],"retention":[]}"#
                    .utf8
            )
        )
        XCTAssertNil(snapshot.pressure.usageBytes)
        XCTAssertTrue(snapshot.pressure.message.contains("not been measured"))
    }
}
