// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

/// Pictures of the whole window while reviewing possible duplicates and the merges already decided.
@MainActor
final class DesktopGalleryMergesTests: XCTestCase {
    private typealias People = DesktopGalleryPeopleAnswers

    private func photograph(
        _ name: String, _ answers: DesktopGalleryLibrary.Answers, prepare: @MainActor (DesktopGalleryPage) async throws -> Void
    ) async throws {
        try await DesktopGallery.photograph("gallery-people-" + name) {
            try await DesktopGalleryLibrary(answers).at(.people)
        } prepare: { page in try await prepare(page) }
    }

    // MARK: Possible duplicates

    private func review(
        _ name: String, _ answers: DesktopGalleryLibrary.Answers = DesktopGalleryPeopleAnswers.duplicates(),
        prepare: @MainActor (DesktopGalleryPage) async throws -> Void
    ) async throws {
        try await photograph("review-" + name, answers) { page in
            try await page.press("people-review-duplicates")
            try await page.shows(id: "merge-candidate-merge-k1")
            try await prepare(page)
        }
    }

    func testPossibleDuplicates() async throws {
        let unsure = People.same + #","adjudicationVerdict":"merge","adjudicationReason":"Same signature.""#
        try await review("unsure", People.duplicates([People.suggestion(unsure)])) { page in
            try await page.shows("Same signature.")
        }
        try await review("ticked") { page in
            try await page.shows("3 of 3 ticked")
        }
        try await review("unticked") { page in
            try await page.press(titled: "Untick All")
            try await page.shows("0 of 3 ticked")
        }
        let unanswered = #""judgement":{"lane":"unavailable","verdict":"unavailable","score":2.5,"threshold":3,"enforced":false,"#
            + #""modelId":"example-judge"}"#
        try await review("technical", People.duplicates([People.suggestion(unanswered)])) { page in
            try await page.press(titled: "Technical details")
            try await page.shows("example-judge")
        }
    }

    func testDecidingPossibleDuplicates() async throws {
        try await review("not-saved", People.duplicates().merging([People.merging: People.refused]) { $1 }) { page in
            try await page.press("merge-candidate-merge-k1")
            try await page.shows("That choice could not be saved. Try again.")
            try await page.reveal(text: "That choice could not be saved. Try again.")
        }
        try await review("merged") { page in
            try await page.press(titled: "Include M. R.")
            try await page.press("merge-candidate-merge-k1")
            try await page.shows("Merged 2 people.")
            try await page.shows("0 to review")
        }
        try await review("dismissed") { page in
            try await page.press(titled: "Not the Same")
            try await page.shows("3 people")
        }
    }

    /// Groups may wait on a later page, after one that shows none or whose groups are all decided.
    func testNothingLeftToShowReadsTheNextPage() async throws {
        let list = "GET /people/merge-candidates", second = list + "?status=pending&clusterLimit=25&cursor=second"
        let later = People.suggestion().replacingOccurrences(of: #""k1""#, with: #""k2""#).replacingOccurrences(of: #""c1""#, with: #""c3""#)
        for first in [[], [People.suggestion()]] {
            let library = try await DesktopGalleryLibrary(People.duplicates().merging([
                list: People.page(first, next: "second", extra: #","counts":{"pending":2,"accepted":0,"denied":0}"#),
                second: People.page([later]),
            ]) { $1 })
            let context = try XCTUnwrap(library.store.apiContext)
            let model = DesktopMergeCandidatesModel()
            await model.load(status: .pending, query: "", context: context)
            if let cluster = model.clusters.first, !first.isEmpty {
                XCTAssertEqual(cluster.id, "k1")
                try await model.decide(cluster, same: true, status: .pending, query: "", context: context)
            }
            XCTAssertEqual(model.clusters.map(\.id), ["k2"])
            XCTAssertNil(model.failure)
            XCTAssertFalse(model.hasMore)
        }
    }

    // MARK: Merge decisions

    private func decisions(
        _ name: String, _ extra: DesktopGalleryLibrary.Answers = [:], prepare: @MainActor (DesktopGalleryPage) async throws -> Void
    ) async throws {
        try await photograph("decisions" + name, People.decisions.merging(extra) { $1 }) { page in
            try await page.choose("Merge Decisions…", from: "people-merges")
            try await prepare(page)
        }
    }

    func testMergeDecisions() async throws {
        try await decisions("-loading", ["GET /people/merge-rule-groups": .held]) { page in
            try await page.shows("People made of several identities")
        }
        try await decisions("") { page in
            try await page.shows(id: "merge-rule-undo-g2")
        }
        try await decisions("-opened") { page in
            try await page.press("merge-rule-expand-g1")
            try await page.shows("Same number")
        }
        try await decisions("-yours") { page in
            try await page.shows(id: "merge-rule-undo-g2")
            try await page.press(titled: "By You")
            try await page.shows(id: "merge-rule-undo-g2")
        }
        try await decisions("-selected") { page in
            try await page.press(titled: "Select Maya Reeves")
            try await page.press(titled: "Select Jamie Lopez")
            try await page.shows(id: "merge-rules-undo-selected")
        }
    }

    func testUndoingAMergeDecision() async throws {
        try await decisions("-undo") { page in
            try await page.press("merge-rule-undo-g1")
            try await page.shows("Undo this merge?")
        }
        try await decisions("-undo-failed", ["DELETE /people/merge-rules/r1": People.refused]) { page in
            try await page.press("merge-rule-undo-g1")
            try await page.press(titled: "Undo")
            try await page.shows("The merge could not be undone. Try again.")
        }
    }
}
