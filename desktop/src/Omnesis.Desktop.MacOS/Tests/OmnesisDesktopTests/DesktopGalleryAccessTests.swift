// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import OmnesisDesktop
import XCTest

/// Pictures of one connected assistant, and of the access levels that say what assistants may use.
@MainActor
final class DesktopGalleryAccessTests: XCTestCase {
    private typealias Access = DesktopGalleryAccess

    private func photograph(
        _ name: String, _ answers: Access.Answers = [:],
        prepare: @escaping (DesktopGalleryPage, DesktopGalleryLibrary) async throws -> Void
    ) async throws {
        try await Access.photograph("access-" + name, answers, at: .assistants, prepare: prepare)
    }

    private func withLevel(_ rules: String) -> Access.Answers {
        ["GET /admin/access": Access.overview(
            levels: [Access.level("everyday", "Everyday", connections: 1, rules: rules), Access.family]
        )]
    }

    // MARK: One assistant

    private func openAssistant(_ page: DesktopGalleryPage) async throws {
        try await page.press(titled: "Desk helper")
        try await page.shows(id: "assistant-access-move")
    }

    func testOneAssistant() async throws {
        try await photograph("assistant") { page, _ in
            try await self.openAssistant(page)
            try await page.shows(id: "assistant-disconnect")
            try await page.shows("Signed in from claude-code")
            try await page.shows(id: "assistant-sign-in-s1")
        }
        try await photograph("rename") { page, library in
            library.answer("PATCH /admin/access/principals/c1", .status(500))
            try await self.openAssistant(page)
            try await page.press("assistant-rename")
            try await page.press(titled: "Rename")
            try await page.shows("This assistant could not be renamed. Try again.")
        }
        let policy = "GET /admin/privacy/policies/balanced"
        try await photograph("assistant-policy", [
            policy: .json(#"""
            {"policy":"Share plans. Ask about health.","revision":"r1","generation":2,"familyId":"balanced","familyName":"Balanced",
             "familyVersion":2,"updatedAt":\#(Access.millis(-172_800))}
            """#),
            policy + "/history": .json(#"{"versions":[],"nextBefore":null}"#),
        ]) { page, _ in
            try await self.openAssistant(page)
            try await page.press("assistant-policy-open")
            try await page.shows("Ask about health.")
        }
        try await photograph("assistant-policy-gone", [policy: .status(404, #"{"error":"not_found"}"#)]) { page, _ in
            try await self.openAssistant(page)
            try await page.press("assistant-policy-open")
            try await page.shows("This policy could not be opened.")
        }
        try await photograph("disconnect-question") { page, _ in
            try await self.openAssistant(page)
            try await page.press("assistant-disconnect")
            try await page.shows("Disconnect Desk helper?")
        }
        try await photograph("disconnect-failed", ["POST /portal/api/access/revoke": .status(500)]) { page, _ in
            try await self.openAssistant(page)
            try await page.press("assistant-disconnect")
            try await page.press(titled: "Disconnect, Keep the Access Level")
            try await page.shows("This assistant could not be disconnected. Try again.")
        }
        try await photograph("move") { page, _ in
            try await self.openAssistant(page)
            try await page.press("assistant-access-move")
            try await page.press(titled: "Family (0 assistants)")
            try await page.waits(for: "Move") { try page.enabled("assistant-move-confirm") }
        }
    }

    // MARK: Levels

    private func editLevel(_ page: DesktopGalleryPage, _ id: String = "everyday") async throws {
        try await page.press("access-level-" + id)
        try await page.shows(id: "access-level-review")
    }

    func testCreatingAndNamingALevel() async throws {
        try await photograph("level-new") { page, _ in
            try await page.press("access-level-create")
            try await page.shows("New access level")
            try await page.shows(id: "access-level-save")
        }
        try await photograph("level-name-taken") { page, _ in
            try await page.press("access-level-create")
            try await page.type("everyday", into: "access-level-name")
            try await page.shows("already")
        }
    }

    func testEditingALevel() async throws {
        try await photograph("level-edit") { page, _ in
            try await self.editLevel(page)
            try await page.press("assistant-access-notes")
            try await page.waits(for: "Review Changes…") { try page.enabled("access-level-review") }
        }
        try await photograph(
            "level-changed", ["PATCH /admin/access/levels/everyday": .status(
                409,
                #"{"error":"The level changed.","code":"stale-level-revision"}"#
            )]
        ) { page, _ in
            try await self.editLevel(page)
            try await page.press("assistant-access-notes")
            try await page.press("access-level-review")
            try await page.press("access-level-save")
            try await page.shows("nothing was saved. Your changes are kept")
        }
        try await photograph("level-delete") { page, _ in
            try await page.choose("Delete Level…", fromMenu: "Actions for access level Family")
            try await page.shows("Delete the access level “Family”?")
        }
    }

    private static let elsewhere = Access.overview(levels: [
        Access.level("everyday", "Every day", connections: 1).replacingOccurrences(of: #""revision":1,"rules":[{"#, with: #""revision":2,"rules":[{"#),
        Access.family,
    ])

    func testALevelThatChangesWhileItsPageIsOpen() async throws {
        let usual = DesktopLevelEditor.rereads
        DesktopLevelEditor.rereads = .milliseconds(200)
        defer { DesktopLevelEditor.rereads = usual }
        try await photograph("level-followed") { page, library in
            try await self.editLevel(page)
            library.answer("GET /admin/access", Self.elsewhere)
            try await page.shows("Every day")
            try await page.hides("This access level changed elsewhere")
        }
        try await photograph("level-moved") { page, library in
            try await self.editLevel(page)
            try await page.type("Workdays", into: "access-level-name")
            library.answer("GET /admin/access", Self.elsewhere)
            try await page.shows(id: "access-level-moved")
            XCTAssertFalse(try page.enabled("access-level-review"))
        }
        try await photograph("level-latest") { page, library in
            try await self.editLevel(page)
            try await page.type("Workdays", into: "access-level-name")
            library.answer("GET /admin/access", Self.elsewhere)
            try await page.press("access-level-latest")
            try await page.shows("Every day")
            try await page.hides("This access level changed elsewhere")
        }
        try await photograph("level-gone") { page, library in
            try await self.editLevel(page)
            library.answer("GET /admin/access", Access.overview(levels: [Access.family]))
            try await page.shows("This access level was deleted on another device.")
        }
    }

    private func reviewLevel(
        _ name: String, _ answers: Access.Answers = [:], level: String = "everyday",
        prepare: @escaping (DesktopGalleryPage, DesktopGalleryLibrary) async throws -> Void
    ) async throws {
        try await photograph(name, answers) { page, library in
            try await self.editLevel(page, level)
            try await page.press("assistant-access-notes")
            try await prepare(page, library)
        }
    }

    func testReviewingAChangedLevel() async throws {
        try await reviewLevel("level-review") { page, _ in
            try await page.type("Every day", into: "access-level-name")
            try await page.press("access-level-review")
            try await page.shows("Ask questions, Add notes")
            try await page.shows("They receive the new permissions by themselves.")
            XCTAssertTrue(try page.enabled("access-level-save"))
        }
        try await reviewLevel("level-review-unused", level: "family") { page, _ in
            try await page.press("access-level-review")
            try await page.shows("Nothing uses this access level yet.")
        }
        try await reviewLevel("level-review-moved") { page, library in
            let changed = Access.everyday.replacingOccurrences(of: #""revision":1,"rules":[{"capability""#, with: #""revision":2,"rules":[{"capability""#)
            library.answer("GET /admin/access", Access.overview(levels: [changed, Access.family]))
            try await page.press("access-level-review")
            try await page.shows(id: "access-level-review-moved")
            XCTAssertFalse(try page.enabled("access-level-save"))
        }
        try await reviewLevel("level-review-failed", ["PATCH /admin/access/levels/everyday": .status(500)]) { page, _ in
            try await page.press("access-level-review")
            try await page.press("access-level-save")
            try await page.shows(id: "access-level-save-failure")
        }
    }

    func testSavingAReviewedLevelReturnsToTheList() async throws {
        try await reviewLevel("level-saved", ["PATCH /admin/access/levels/everyday": .json("{}")]) { page, _ in
            try await page.press("access-level-review")
            try await page.press("access-level-save")
            try await page.shows(id: "access-level-create")
            try await page.hides("Review changes")
        }
    }

    func testApprovingInTheAssistantsApp() async throws {
        for (name, approvals) in [
            ("approve-cards", #"{"cards":true,"terminal":false,"show":"answer"}"#),
            ("approve-off", #"{"cards":false,"terminal":false,"show":"answer"}"#),
            ("approve-link", #"{"cards":true,"terminal":true,"show":"link"}"#),
        ] {
            try await photograph(name, withLevel(Access.rules(approvals: approvals))) { page, _ in
                try await self.editLevel(page)
                try await page.reveal("assistant-access-approval-terminal")
            }
        }
    }

    // MARK: Sources and filters

    private static let entry = #"{"capability":"membership","field":"labels","id":"travel"}"#
    private static let saved = #"""
    {"sourceId":"mail:maya","audience":{"accessLevel":"everyday","capability":"answer"},
     "rules":[{"match":[\#(entry)],"action":"share"}],"otherwise":"hide"}
    """#
    /// Two rules, which only the portal's own policy text can hold.
    private static let advanced = saved.replacingOccurrences(of: #""rules":["#, with: #""rules":[{"match":[],"action":"hide"},"#)

    private func filterAnswers(state: String = #"{"status":"ready"}"#) -> Access.Answers {
        let path = "/admin/access/source-filters/mail:maya"
        let options = [("travel", "Travel", 12), ("receipts", "Receipts", 31), ("marathon", "Marathon", 8), ("house", "House", 17)]
            .map { id, label, count in
                #"{"ref":{"capability":"membership","field":"labels","id":"\#(id)"},"label":"\#(label)","shortLabel":"\#(label)","count":\#(count)}"#
            }.joined(separator: ",")
        return [
            "GET " + path: .json(#"""
            {"sourceId":"mail:maya","sourceType":"mail","devices":[],"connected":true,"fields":[{"field":"labels","capability":"membership",
              "noun":{"one":"label","many":"labels"},"picker":"list","scope":"global","state":\#(state),
              "counts":{"status":"ready","tooOld":0,"unmatched":0}}]}
            """#),
            "GET " + path + "/options": .json(#"{"sourceId":"mail:maya","field":"labels","items":[\#(options)]}"#),
            "POST " + path + "/preview": .json(#"""
            {"status":"ready","sourceId":"mail:maya","total":42,"visible":12,"hidden":30,"tooOld":2,"unmatched":0,
             "items":[{"ref":\#(Self.entry),"label":"Travel","count":12}]}
            """#),
        ]
    }

    private func openFilter(_ page: DesktopGalleryPage) async throws {
        try await editLevel(page)
        try await page.reveal("assistant-access-sources-filter-mail:maya")
        try await page.press("assistant-access-sources-filter-mail:maya")
    }

    func testWhichSourcesALevelMayUse() async throws {
        let some = #"{"mode":"allowlist","sourceIds":["mail:maya","notes:local"]}"#
        try await photograph("sources", withLevel(Access.rules(sources: some))) { page, _ in
            try await self.editLevel(page)
            try await page.shows("2 of 4 allowed")
            try await page.reveal("assistant-access-sources-notes:local")
        }
    }

    func testFilteringOneSource() async throws {
        try await photograph("filter-mode", filterAnswers()) { page, _ in
            try await self.openFilter(page)
            try await page.press(titled: "Only matching content")
        }
        try await photograph("filter-matches", filterAnswers()) { page, _ in
            try await self.openFilter(page)
            try await page.press(titled: "Only matching content")
            try await page.press(titled: "Continue")
            try await page.tick("Travel")
            try await page.shows("Selected (1)")
        }
        try await photograph("filter-review", filterAnswers()) { page, _ in
            try await self.openFilter(page)
            try await page.press(titled: "Only matching content")
            try await page.press(titled: "Continue")
            try await page.tick("Travel")
            try await page.press(titled: "Review Filter")
            try await page.shows("12 shared · 30 hidden")
        }
        let stale = #"{"status":"needs-resync","text":"Resync this account to choose labels."}"#
        try await photograph("filter-resync", filterAnswers(state: stale)) { page, _ in
            try await self.openFilter(page)
            try await page.press(titled: "Resync Account")
            try await page.shows("Resync this account?")
        }
    }

    func testAFilterThatCannotBeChangedHere() async throws {
        let answers = filterAnswers().merging(withLevel(Access.rules(filters: Self.advanced))) { $1 }
        try await photograph("filter-locked", answers) { page, _ in
            try await self.openFilter(page)
            try await page.shows("This filter uses settings this editor cannot change")
        }
    }
}
