// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import OmnesisDesktop
import XCTest

/// Pictures of the Assistants page and of the steps that connect another assistant.
@MainActor
final class DesktopGalleryAssistantsTests: XCTestCase {
    private typealias Access = DesktopGalleryAccess

    private func photograph(
        _ name: String, _ answers: Access.Answers = [:],
        prepare: @escaping (DesktopGalleryPage, DesktopGalleryLibrary) async throws -> Void
    ) async throws {
        try await Access.photograph("assistants-" + name, answers, at: .assistants, prepare: prepare)
    }

    // MARK: The page

    func testTheAssistantsOfALibrary() async throws {
        try await photograph("none", ["GET /admin/access": Access.overview(assistants: [], levels: [])]) { page, _ in
            try await page.shows("No assistants connected yet")
        }
        try await photograph("list") { page, _ in
            try await page.shows("Everyday")
            try await page.shows("Desk helper")
            try await page.shows("Family")
        }
        try await photograph("signed-out", ["GET /admin/access": Access.overview(assistants: [Access.assistant(.revoked)])]) { page, _ in
            try await page.shows("Signed out")
        }
        try await photograph("failed", ["GET /admin/access": .status(500)]) { page, _ in
            try await page.shows("Try Again")
        }
    }

    func testWhichAssistantToConnect() async throws {
        try await photograph("choose") { page, _ in
            try await page.press("assistant-connect")
            try await page.shows(id: "connect-assistant-chatgpt")
            try await page.shows(id: "connect-assistant-other")
        }
    }

    // MARK: The steps

    private func openSteps(_ kind: DesktopAssistantKind, on page: DesktopGalleryPage) async throws {
        try await page.press("assistant-connect")
        try await page.press("connect-assistant-" + kind.rawValue)
    }

    func testTheStepsShowEverythingToCopy() async throws {
        try await photograph("steps-claude-code") { page, _ in
            try await self.openSteps(.claudeCode, on: page)
            try await page.shows("omnesis_mcp_url=\(Access.address)/mcp")
            try await page.shows(id: "assistant-comparison-code")
        }
        try await photograph("steps-chatgpt") { page, _ in
            try await self.openSteps(.chatgpt, on: page)
            try await page.shows(Access.address + "/mcp")
            try await page.shows(id: "copy-mcp-address")
        }
        try await photograph("steps-claude") { page, _ in
            try await self.openSteps(.claude, on: page)
            try await page.shows(Access.address + "/mcp")
            try await page.shows("open Customize, then Connectors")
        }
    }

    func testTheStepsOfAnAgentWithAPlugin() async throws {
        for kind in [DesktopAssistantKind.openclaw, .hermes] {
            try await photograph("steps-" + kind.rawValue, Access.pairing()) { page, _ in
                try await self.openSteps(kind, on: page)
                try await page.shows("omnesis connect \(kind.rawValue) --gateway-url \(Access.address) --code 0417-9253")
                try await page.shows("Keep this page open")
            }
        }
    }

    func testAnAgentWithAPluginJoined() async throws {
        var answers = Access.pairing()
        answers["GET /admin/devices"] = DesktopGalleryDevicesTests.roster(DesktopGalleryDevicesTests.desk)
        try await photograph("agent-joined", answers) { page, library in
            try await self.openSteps(.openclaw, on: page)
            try await page.shows("Keep this page open")
            library.answer("GET /admin/devices", DesktopGalleryDevicesTests.roster(
                DesktopGalleryDevicesTests.desk, DesktopGalleryDevicesTests.device("agent-1", "OpenClaw on Studio", "agent")
            ))
            try await page.shows("OpenClaw on Studio is connected")
            try await page.shows(id: "connect-done")
        }
    }

    // MARK: What stands in the way

    func testAnAddressThatIsNotThere() async throws {
        try await photograph("address-missing", ["GET /admin/cloud-relay": Access.notConnected]) { page, _ in
            try await self.openSteps(.claude, on: page)
            try await page.shows(id: "assistant-address-setup")
        }
        try await photograph("address-unreachable", ["GET /admin/cloud-relay": Access.unreachable]) { page, _ in
            try await self.openSteps(.claude, on: page)
            try await page.shows("The secure address isn’t responding")
        }
    }

    func testACodeNobodyKnows() async throws {
        try await photograph(
            "code-unknown", ["POST /admin/access/authorizations/lookup": .status(404, #"{"error":"not_found"}"#)]
        ) { page, _ in
            try await self.openSteps(.claudeCode, on: page)
            try await page.type("KQ7M-0O1I", into: "assistant-comparison-code")
            try await page.press("assistant-find-request")
            try await page.shows("No connection request matches this code")
            try await page.reveal(text: "No connection request matches this code")
        }
    }
}
