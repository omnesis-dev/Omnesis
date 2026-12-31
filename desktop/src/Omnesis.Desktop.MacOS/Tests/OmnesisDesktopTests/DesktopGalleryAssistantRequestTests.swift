// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import Omnesis
@testable import OmnesisDesktop
import XCTest

/// Pictures of an assistant that asks to use the library, until it reached it or was refused.
@MainActor
final class DesktopGalleryAssistantRequestTests: XCTestCase {
    private typealias Access = DesktopGalleryAccess

    private func answers(_ client: String = "claude-code", origin: String = "http://localhost:4100") -> Access.Answers {
        [
            "GET /admin/access": Access.overview(pending: Access.request(client)),
            Access.requestPath: Access.authorization(client, origin: origin),
            "POST /admin/access/authorizations/approval-1/decision": .json(#"{"request":{"status":"approved"}}"#),
        ]
    }

    /// Photographs what follows once the request that waits on the Approvals page is open.
    private func photograph(
        _ name: String, _ client: String = "claude-code", origin: String = "http://localhost:4100",
        prepare: @escaping (DesktopGalleryPage, DesktopGalleryLibrary) async throws -> Void
    ) async throws {
        try await Access.photograph("assistants-" + name, answers(client, origin: origin), at: .approvals) { store in
            try store.approvals.apply(connections: [Access.decode(AccessPendingRequest.self, Access.request(client))])
        } prepare: { page, library in
            try await page.press("approval-connection-approval-1")
            try await page.shows("\(client) wants to use your library")
            try await prepare(page, library)
        }
    }

    func testAnAssistantWaits() async throws {
        try await Access.photograph("assistants-waiting", answers(), at: .assistants) { store in
            try store.approvals.apply(connections: [Access.decode(AccessPendingRequest.self, Access.request())])
        } prepare: { page, _ in
            try await page.shows("claude-code wants to connect")
            try await page.shows("Desk helper")
        }
    }

    func testTheOwnerComparesTheCodeAndChoosesWhatItMayUse() async throws {
        try await photograph("compare") { page, _ in
            try await page.shows("KQ7M-0O1I", in: "connection-code")
        }
    }

    private func allow(_ page: DesktopGalleryPage, _ library: DesktopGalleryLibrary, then assistant: String) async throws {
        try await page.press("assistant-sources-allow-all")
        try await page.waits(for: "Allow") { try page.enabled("assistant-allow") }
        library.answer("GET /admin/access", Access.overview(assistants: [Access.assistant(), assistant]))
        try await page.press("assistant-allow")
    }

    func testWhatFollowsAnApproval() async throws {
        try await photograph("allowed") { page, library in
            try await self.allow(page, library, then: Access.assistant(.pending, id: "c2"))
            try await page.shows("Permission saved. Finish signing in from your assistant.")
            try await page.shows("claude-code may use your library")
        }
        try await photograph("allowed-chatgpt", "ChatGPT", origin: "https://chatgpt.com") { page, library in
            try await self.allow(page, library, then: Access.assistant(.pending, id: "c2", client: "ChatGPT"))
            try await page.shows("@Omnesis")
            try await page.shows(id: "assistant-personal-plugins-link")
        }
        try await photograph("signed-in") { page, library in
            try await self.allow(page, library, then: Access.assistant(id: "c2"))
            try await page.shows("Start a new conversation there and ask it to use Omnesis.")
            try await page.hides("Return to its sign-in window")
        }
        try await photograph("reached") { page, library in
            try await self.allow(page, library, then: Access.assistant(id: "c2", used: Access.millis(30)))
            try await page.shows("It last reached your library")
            try await page.hides("Return to its sign-in window")
        }
        try await photograph("allowed-older") { page, library in
            try await self.allow(page, library, then: Access.assistant(.unknown, id: "c2"))
            try await page.shows("could not confirm whether the assistant signed in")
        }
    }

    func testARequestAnsweredElsewhere() async throws {
        try await photograph("request-gone") { page, library in
            library.store.approvals.apply(connections: [])
            try await page.shows(id: "request-gone")
            try await page.hides("Does the assistant’s sign-in page show this code?")
        }
    }

    func testAnAssistantThatOnlyAddsNotes() async throws {
        try await photograph("notes-only") { page, _ in
            try await page.press("assistant-access-notes")
            XCTAssertFalse(try page.enabled("assistant-allow"), "It may ask questions, with no source to ask about")
            try await page.press(titled: "Ask questions")
            try await page.waits(for: "Allow") { try page.enabled("assistant-allow") }
            try await page.hides("Which sources")
        }
    }

    func testADeniedRequest() async throws {
        try await photograph("denied") { page, library in
            library.answer("POST /admin/access/authorizations/approval-1/decision", .json(#"{"request":{"status":"denied"}}"#))
            try await page.press(titled: "Deny")
            try await page.shows("Connection denied. No access was granted.")
        }
    }
}
