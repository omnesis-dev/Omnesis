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
            try await page.press("approval-connection-request-1")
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
            try await page.shows("KQ7M-0O1I", in: "assistant-compared-code")
        }
    }

    private func allow(_ page: DesktopGalleryPage, _ library: DesktopGalleryLibrary, then assistant: String) async throws {
        try await page.press("assistant-sources-allow-all")
        try await page.waits(for: "Allow") { try page.enabled("assistant-allow") }
        library.answer("GET /admin/access", Access.overview(assistants: [assistant]))
        try await page.press("assistant-allow")
        try await page.shows("Permission saved")
    }

    func testWhatFollowsAnApproval() async throws {
        try await photograph("allowed") { page, library in
            try await self.allow(page, library, then: Access.assistant(.pending))
            try await page.shows("Assistant sign-in is waiting to finish")
        }
        try await photograph("allowed-chatgpt", "ChatGPT", origin: "https://chatgpt.com") { page, library in
            try await self.allow(page, library, then: Access.assistant(.pending, client: "ChatGPT"))
            try await page.shows("Assistant sign-in is waiting to finish")
            try await page.shows("@Omnesis")
        }
        try await photograph("reached") { page, library in
            try await self.allow(page, library, then: Access.assistant(used: Access.millis(-5)))
            try await page.shows("An assistant has reached Omnesis")
        }
        try await photograph("allowed-older") { page, library in
            try await self.allow(page, library, then: Access.assistant(.unknown))
            try await page.shows("could not be confirmed")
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
