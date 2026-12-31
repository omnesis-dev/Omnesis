// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

/// Pictures of the whole window on one person's page, and on merging them with someone else.
@MainActor
final class DesktopGalleryPersonTests: XCTestCase {
    private typealias People = DesktopGalleryPeopleAnswers

    private func photograph(
        _ name: String, _ extra: DesktopGalleryLibrary.Answers = [:], prepare: @MainActor (DesktopGalleryPage) async throws -> Void
    ) async throws {
        try await DesktopGallery.photograph("gallery-people-" + name) {
            try await DesktopGalleryLibrary(People.profile.merging(extra) { $1 }).at(.people)
        } prepare: { page in
            try await page.press("person-p1")
            try await prepare(page)
        }
    }

    func testAPersonsPage() async throws {
        try await photograph("person") { page in
            try await page.shows("Lunch on Friday")
        }
        try await photograph("person-learned", ["GET /people/p1/annotations": .json("""
        {"annotations":[{"id":"n1","claimType":"fact","claimText":"Plays the cello","confidence":0.9,"createdAt":"2026-03-01T09:00:00Z",
          "evidenceDocId":"d7"}],"pageInfo":{"hasMore":false,"limit":20}}
        """)]) { page in
            try await page.shows("Plays the cello")
            try await page.shows("Lunch on Friday")
        }
        try await photograph("person-you", ["GET /people/p1": People.record(me: true)]) { page in
            try await page.shows(id: "person-change-owner")
            try await page.shows("Lunch on Friday")
        }
        let many = (0 ..< 20).map { #"{"id":"x\#($0)","alias":"maya\#($0)@example.com","aliasType":"email"}"# }.joined(separator: ",")
        try await photograph("person-aliases", ["GET /people/p1": People.record(aliases: many)]) { page in
            try await page.shows("maya19@example.com")
            try await page.shows("Lunch on Friday")
        }
        try await photograph("person-merged-into", ["GET /people/p1": People.record(
            merges: #","mergedFrom":[],"mergedInto":"p2","mergedIntoCanonicalName":"Jamie Lopez""#
        )]) { page in
            try await page.shows("Now part of Jamie Lopez")
            try await page.shows("Lunch on Friday")
        }
    }

    func testAPersonsDocuments() async throws {
        try await photograph("person-documents-loading", ["GET /people/p1/documents": .held]) { page in
            try await page.shows("Merge decisions")
            try await page.reveal("person-rules")
        }
        try await photograph("person-documents-filtered") { page in
            try await page.press(titled: "Recipient")
            try await page.shows("Documents (1 of 2)")
            try await page.reveal(text: "Documents (1 of 2)")
        }
    }

    func testDocumentsThatDidNotLoadAreReadAgain() async throws {
        try await photograph("person-documents-failed", ["GET /people/p1/documents": People.refused]) { page in
            try await page.shows(id: "person-documents-failure")
            try await page.reveal("person-documents-failure")
        }
    }

    func testAPersonWhoIsGoneOffersTheWayBack() async throws {
        try await photograph("person-gone", ["GET /people/p1": .status(404, #"{"error":"not_found"}"#)]) { page in
            try await page.shows("This person is no longer in your library.")
            try await page.shows("Go Back")
            try await page.hides("Try Again")
        }
    }

    // MARK: Merging

    /// Opens the choice of someone else, and asks to merge with Jamie Lopez.
    private func merge(_ page: DesktopGalleryPage) async throws {
        try await page.press("person-merge")
        try await page.press("person-p2")
        try await page.shows("Merge Maya Reeves and Jamie Lopez?")
    }

    func testMergingWithSomeoneElse() async throws {
        try await photograph("merge") { page in
            try await page.press("person-merge")
            try await page.shows("Merge Maya Reeves with…")
            try await page.shows(id: "person-p2")
        }
        try await photograph("merge-confirm") { page in
            try await merge(page)
        }
        try await photograph("merge-refused", [People.merging: People.refused]) { page in
            try await merge(page)
            try await page.press(titled: "Merge")
            try await page.shows("These two could not be merged. Try again.")
        }
        try await photograph("merge-applying", [People.merging: People.mergeSaved]) { page in
            try await merge(page)
            try await page.press(titled: "Merge")
            try await page.shows("Applying the merge…")
        }
        try await photograph("merge-not-shown", [People.merging: People.mergeSaved]) { page in
            try await merge(page)
            try await page.press(titled: "Merge")
            try await page.shows("Applying the merge…")
            // The page looks for the merge once a second, fifteen times.
            try await Task.sleep(for: .seconds(12))
            try await page.shows("hasn’t shown yet")
            try await page.shows("Lunch on Friday")
        }
    }

    func testUndoingAMerge() async throws {
        let deleting = "DELETE /people/merge-rules/r1"
        try await photograph("unmerge") { page in
            try await page.press("person-rule-remove-r1")
            try await page.shows("Remove this merge?")
        }
        try await photograph("unmerging", [deleting: .json("{}")]) { page in
            try await page.press("person-rule-remove-r1")
            try await page.press(titled: "Remove")
            try await page.shows("Updating who is who…")
        }
        try await photograph("unmerge-failed", [deleting: People.refused, "GET /people/p1/merge-rules": People.rules(kind: "system")]) {
            page in
            try await page.press("person-rule-remove-r1")
            try await page.press(titled: "Veto")
            try await page.shows("This merge could not be undone. Try again.")
        }
    }
}
