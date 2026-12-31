// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// The one line a source has in the list.
final class SourceRowStatusTests: XCTestCase {
    private let note = SourceNotice(kind: "coverage-partial", severity: .info, title: "Only recent history is reachable")
    private let folder = SourceNotice(kind: "sync-issue", severity: .warning, title: "One folder could not be read")
    private let failed = SourceNotice(kind: "error", severity: .error, title: "The last sync failed")

    private func text(
        _ state: String,
        ago: String? = "3h ago",
        notices: [SourceNotice] = [],
        percent: Double? = nil
    )
        -> String {
        SourceRowStatus(state: state, ago: ago, notices: notices, percentIndexed: percent).text
    }

    func testASourceThatWorksSaysWhenItLastSynced() {
        XCTAssertEqual(text("synced"), "Synced 3h ago")
        XCTAssertEqual(text("idle", ago: nil), "Not synced yet")
        XCTAssertEqual(text("syncing"), "Syncing")
        XCTAssertEqual(text("historical"), "Past data only")
    }

    func testWhatIsWrongComesBeforeHowItIsDoing() {
        XCTAssertEqual(text("error", notices: [failed]), "Sync failed")
        XCTAssertEqual(text("needs-auth"), "Sign-in needed")
        XCTAssertEqual(text("auth-expiring"), "Sign-in expires soon")
        XCTAssertEqual(text("stale"), "No new data")
        let line = SourceRowStatus(state: "synced", ago: "3h ago", notices: [note, folder], percentIndexed: nil)
        XCTAssertEqual(line.text, "One folder could not be read")
        XCTAssertEqual(line.noticeSeverity, .warning)
    }

    func testPairingADeviceAgainComesBeforeAnythingElse() {
        let line = SourceRowStatus(state: "error", ago: nil, notices: [failed], percentIndexed: 40, needsReconnecting: true)
        XCTAssertEqual(line.text, "Needs reconnecting · 40% ready to search")
        XCTAssertEqual(line.noticeSeverity, .warning)
    }

    func testANoteIsLeftToTheSourcePageAndPausingCoversAnyProblem() {
        XCTAssertEqual(text("synced", notices: [note]), "Synced 3h ago")
        XCTAssertEqual(text("paused", notices: [folder]), "Paused")
    }

    func testTheShareThatCanBeSearchedShowsOnlyWhileItIsNotAllOfIt() {
        XCTAssertEqual(text("synced", ago: nil, percent: 98.7), "Synced · 98% ready to search")
        XCTAssertEqual(text("synced", ago: nil, percent: 100), "Synced")
    }

    func testAStateThisBuildDoesNotKnowIsShownAsSent() {
        XCTAssertEqual(text("some-future-state", ago: nil), "some-future-state")
    }
}
