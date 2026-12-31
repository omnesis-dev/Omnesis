// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import Omnesis
@testable import OmnesisDesktop
import XCTest

/// Pictures of the choice between a connection, an access level and new permissions for an assistant that asks to connect.
@MainActor
final class DesktopGalleryGrantChoiceTests: XCTestCase {
    private typealias Access = DesktopGalleryAccess

    private static let decision = "POST /admin/access/authorizations/approval-1/decision"
    /// A level that only reads documents, which an assistant that asks questions cannot use.
    private static let reading = Access.level(
        "reading", "Reading only", rules: #"[{"capability":"direct","sources":\#(Access.all)}]"#
    )

    private func photograph(
        _ name: String, _ authorization: PortalFixture.Reply, levels: [String] = [Access.everyday, Access.family],
        assistants: [String] = [Access.assistant(used: Access.millis(-86400))],
        prepare: @escaping (DesktopGalleryPage, DesktopGalleryLibrary) async throws -> Void
    ) async throws {
        let answers: Access.Answers = [
            "GET /admin/access": Access.overview(assistants: assistants, levels: levels, pending: Access.request()),
            Access.requestPath: authorization,
        ]
        try await Access.photograph("assistants-" + name, answers, at: .approvals) { store in
            try store.approvals.apply(connections: [Access.decode(AccessPendingRequest.self, Access.request())])
        } prepare: { page, library in
            try await page.press("approval-connection-approval-1")
            try await page.shows(id: "connection-access")
            try await prepare(page, library)
        }
    }

    private func choose(_ title: String, _ detail: String, on page: DesktopGalleryPage) async throws {
        try await page.press(titled: title + "\n" + detail)
    }

    func testAnAccessLevel() async throws {
        try await photograph("use-level", Access.authorization(proposal: Access.proposal("existing-level"))) { page, _ in
            try await page.shows(id: "connection-terms")
            try await page.reveal("assistant-allow")
            XCTAssertTrue(try page.enabled("assistant-allow"))
        }
        let authorization = Access.authorization(requiresAnswer: true, proposal: Access.proposal("new-level", matches: false))
        try await photograph("use-level-unfit", authorization, levels: [Access.everyday, Self.reading]) { page, _ in
            try await page.shows(DesktopGrantChoice.needsAnswer)
            try await page.reveal("connection-access")
        }
    }

    func testTheSameAsAConnection() async throws {
        try await photograph("use-connection", Access.authorization(proposal: Access.proposal("replace"))) { page, _ in
            try await page.shows("It may do what that connection could")
            try await page.reveal("assistant-allow")
        }
        try await photograph("use-connection-unchosen", Access.authorization(proposal: Access.proposal(
            "new-level",
            matches: false
        ))) { page, _ in
            try await self.choose("The same as a connection you already have", "For an assistant that is signing in again.", on: page)
            try await page.shows("Choose the connection it takes over.", in: "connection-request-problem")
            XCTAssertFalse(try page.enabled("assistant-allow"))
            try await page.reveal("assistant-allow")
        }
    }

    func testANewAccessLevel() async throws {
        let authorization = Access.authorization(proposal: Access.proposal("new-level", matches: false))
        try await photograph("new-level", authorization, levels: [], assistants: []) { page, _ in
            try await page.hides("The same as a connection you already have")
            try await page.shows(id: "connection-level-name")
            try await page.reveal("connection-level-name")
        }
        try await photograph("new-level-taken", authorization) { page, _ in
            try await page.type("Family", into: "connection-level-name")
            try await page.shows(id: "connection-request-problem")
            try await page.reveal("assistant-allow")
        }
    }

    func testTheLevelChangedWhileYouRead() async throws {
        try await photograph("use-level-changed", Access.authorization(proposal: Access.proposal("existing-level"))) { page, library in
            library.answer(Self.decision, .status(409, #"{"error":"stale-level-revision"}"#))
            library.answer(
                "GET /admin/access",
                Access.overview(levels: [Access.level("everyday", "Every day", connections: 1), Access.family])
            )
            try await page.press("assistant-allow")
            try await page.shows("This request changed while you were reading it.")
            try await page.shows("Every day")
            try await page.reveal(text: "This request changed while you were reading it.")
        }
        try await photograph("use-level-failed", Access.authorization(proposal: Access.proposal("existing-level"))) { page, library in
            library.answer(Self.decision, .status(500))
            try await page.press("assistant-allow")
            try await page.reveal(text: "This connection could not be saved. Try again.")
        }
    }
}
