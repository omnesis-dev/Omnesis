// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

/// Pictures of the whole window on People: the list, who the owner is, and one person's page.
@MainActor
final class DesktopGalleryPeopleTests: XCTestCase {
    private typealias People = DesktopGalleryPeopleAnswers

    private func photograph(
        _ name: String, _ answers: DesktopGalleryLibrary.Answers = DesktopGalleryPeopleAnswers.people,
        prepare: @MainActor (DesktopGalleryPage) async throws -> Void
    ) async throws {
        try await DesktopGallery.photograph("gallery-people-" + name) {
            try await DesktopGalleryLibrary(answers).at(.people)
        } prepare: { page in try await prepare(page) }
    }

    // MARK: The list

    func testTheList() async throws {
        try await photograph("list") { page in
            try await page.shows(id: "person-p2")
        }
        try await photograph("duplicates", People.duplicates()) { page in
            try await page.shows("2 possible duplicates")
        }
        try await photograph("none", ["GET /people": People.page([]), "GET /people/stats": People.stats(people: 0)]) { page in
            try await page.shows("No people yet")
        }
        try await photograph("failed", ["GET /people": People.refused, "GET /people/stats": People.stats()]) { page in
            try await page.shows("People could not be loaded.")
        }
    }

    func testSearching() async throws {
        let search: (String, PortalFixture.Reply) -> DesktopGalleryLibrary.Answers = { typed, reply in
            People.people.merging(["GET /people?limit=60&q=\(typed)": reply]) { $1 }
        }
        try await photograph("searching", search("ma", .held)) { page in
            try await page.shows(id: "person-p2")
            try await page.type("ma", into: "people-search")
            try await page.hides("Jamie Lopez")
        }
        try await photograph("found", search("maya", People.page([People.maya]))) { page in
            try await page.type("maya", into: "people-search")
            try await page.shows(id: "person-p1")
            try await page.hides("Jamie Lopez")
        }
        try await photograph("nobody", search("zz", People.page([]))) { page in
            try await page.type("zz", into: "people-search")
            try await page.shows("No one matches “zz”")
        }
    }

    func testTheRestOfTheListCanBeAskedForAgain() async throws {
        let first: DesktopGalleryLibrary.Answers = [
            "GET /people": People.page([People.maya], next: "next"), "GET /people/stats": People.stats(),
            "GET /people?limit=60&cursor=next": People.refused,
        ]
        try await photograph("more-failed", first) { page in
            try await page.shows("The rest could not be loaded.")
            try await page.shows(id: "person-p1")
        }
        var library: DesktopGalleryLibrary?
        try await DesktopGallery.photograph("people-tried-again") {
            let opened = try await DesktopGalleryLibrary(first)
            library = opened
            return opened.at(.people)
        } prepare: { page in
            try await page.shows("The rest could not be loaded.")
            library?.answer("GET /people?limit=60&cursor=next", People.page([People.jamie]))
            try await page.press(titled: "Try Again")
            try await page.shows(id: "person-p2")
            try await page.hides("The rest could not be loaded.")
        }
    }

    func testAListThatDidNotLoadIsReadAgain() async throws {
        var library: DesktopGalleryLibrary?
        try await DesktopGallery.photograph("people-list-tried-again") {
            let opened = try await DesktopGalleryLibrary(["GET /people": People.refused, "GET /people/stats": People.stats()])
            library = opened
            return opened.at(.people)
        } prepare: { page in
            try await page.shows("People could not be loaded.")
            library?.answer("GET /people", People.page([People.maya]))
            try await page.press(titled: "Try Again")
            try await page.shows(id: "person-p1")
        }
    }

    // MARK: Who the owner is

    func testWhoTheOwnerIs() async throws {
        let suggested = People.ownerless(suggesting: "maya@example.com")
        try await photograph("owner-suggested", suggested) { page in
            try await page.shows("Is maya@example.com you?")
        }
        try await photograph("owner-unknown", People.ownerless(suggesting: nil)) { page in
            try await page.shows("Who are you in your library?")
        }
        try await photograph("owner-saved", suggested) { page in
            try await page.press("owner-question-yes")
            try await page.shows("Saved: you are Maya Reeves")
        }
        try await photograph("owner-not-saved", suggested.merging(["PUT /admin/self": People.refused]) { $1 }) { page in
            try await page.press("owner-question-yes")
            try await page.shows("That could not be saved. Try again.")
        }
    }

    func testChoosingTheOwner() async throws {
        func choose(_ page: DesktopGalleryPage) async throws {
            try await page.press("owner-question-choose")
            try await page.shows("Or choose yourself")
            try await page.shows(id: "person-p2")
        }
        let answers = People.ownerless(suggesting: nil)
        try await photograph("owner-choose", answers) { page in
            try await choose(page)
        }
        try await photograph("owner-typed-wrong", answers) { page in
            try await choose(page)
            try await page.type("maya@", into: "owner-typed")
            try await page.shows("Enter a complete email address")
        }
        try await photograph("owner-confirm", answers) { page in
            try await choose(page)
            try await page.press("person-p1")
            try await page.shows("Are you Maya Reeves?")
        }
        let refusal = PortalFixture.Reply.status(400, #"{"error":"invalid_phone"}"#)
        try await photograph("owner-refused", answers.merging(["PUT /admin/self": refusal]) { $1 }) { page in
            try await choose(page)
            try await page.type("555 010 0100", into: "owner-typed")
            try await page.press("owner-typed-use")
            try await page.shows("Check the phone number and include the country code.")
        }
    }
}
