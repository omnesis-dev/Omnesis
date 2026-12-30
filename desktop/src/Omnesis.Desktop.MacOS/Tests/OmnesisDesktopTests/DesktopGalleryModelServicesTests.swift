// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

/// Pictures of the whole window on connecting an AI service, signing in to a plan, and the standing instructions.
@MainActor
final class DesktopGalleryModelServicesTests: XCTestCase {
    private typealias Models = DesktopGalleryModelsAnswers
    private typealias Gallery = DesktopGalleryModelsTests

    // MARK: Services with a key

    private static func refusal(_ models: [String] = []) -> PortalFixture.Reply {
        Models.json(["ok": false, "status": "unreachable", "models": models])
    }

    func testEveryService() async throws {
        try await Gallery.photograph("services", Models.answering()) { page, _ in
            try await page.press("ai-provider-more")
            try await page.shows("Another server")
        }
    }

    func testAKey() async throws {
        let claude = "ai-provider-credential-claude-key", field = "model-credential-claude-key-apiKey"
        try await Gallery.photograph("key", Models.answering()) { page, _ in
            try await page.press(claude)
            try await page.shows("Connect Claude")
        }
        try await Gallery.photograph("not-a-key", Models.answering()) { page, _ in
            try await page.press(claude)
            try await page.type("not a key", into: field)
            try await page.press("model-credential-save-claude-key")
            try await page.shows("That doesn’t look like a Claude key")
        }
        let failing: DesktopGalleryLibrary.Answers = ["POST /admin/model-credentials/claude-key": .status(500, #"{"error":"unavailable"}"#)]
        try await Gallery.photograph("not-connected", Models.answering(), failing) { page, _ in
            try await page.press(claude)
            try await page.type("sk-invented-key-123", into: field)
            try await page.press("model-credential-save-claude-key")
            try await page.shows("couldn’t connect Claude")
        }
        let refused: DesktopGalleryLibrary.Answers = ["POST /admin/inference/backends/sealed/probe": Self.refusal()]
        try await Gallery.photograph("key-refused", Models.answering(), refused) { page, _ in
            try await page.press("ai-provider-more")
            try await page.press("ai-provider-preset-sealed")
            try await page.type("sk-invented-key-123", into: "model-credential-sealed-apiKey")
            try await page.press("model-credential-save-sealed")
            try await page.shows("didn’t accept that key")
        }
    }

    func testAConnectedService() async throws {
        func acme(_ name: String, prepare: @MainActor (DesktopGalleryPage) async throws -> Void) async throws {
            try await Gallery.photograph(name, Models.answering()) { page, _ in
                try await page.press("ai-provider-more")
                try await page.press("ai-provider-preset-acme")
                try await page.shows("Acme AI is connected")
                try await prepare(page)
            }
        }
        try await acme("connected") { try await $0.shows("Answering with acme-large.") }
        try await acme("replace-key") { page in
            try await page.choose("Replace Key…", from: "ai-provider-actions-acme")
            try await page.shows("Replace the key")
        }
        try await acme("remove-question") { page in
            try await page.choose("Remove Acme AI…", from: "ai-provider-actions-acme")
            try await page.shows("Omnesis forgets the key.")
        }
    }

    func testAnotherServer() async throws {
        try await Gallery.photograph("server", Models.answering()) { page, _ in
            try await page.press("ai-provider-more")
            try await page.press("ai-provider-server")
            try await page.shows("Connect another server")
        }
        let wrong: DesktopGalleryLibrary.Answers = ["POST /admin/inference/backends/den/probe": Self.refusal()]
        try await Gallery.photograph("server-wrong", Models.answering(), wrong) { page, _ in
            try await page.press("ai-provider-more")
            try await page.press("ai-provider-server")
            try await page.type("den", into: "server-name")
            try await page.type("http://den.example.com:11434", into: "server-address")
            try await page.press("server-save")
            try await page.shows("couldn’t use this address")
        }
    }

    // MARK: Plans

    private static let signIn: Models.Json = [
        "id": "f1", "status": "pending", "verificationUri": "https://chat.example.com/device", "userCode": "ABCD-1234",
    ]

    func testChatGPT() async throws {
        func signedIn(_ name: String, _ models: PortalFixture.Reply, says text: String) async throws {
            try await Gallery.photograph(name, models) { page, _ in
                try await page.press("ai-provider-chatgpt")
                try await page.shows(text)
            }
        }
        try await signedIn("chatgpt", Models.answering(), says: "Not signed in")
        try await signedIn(
            "chatgpt-signed-in",
            Models.models(["codex": Models.chatGPT(models: ["chat-1"])]),
            says: "ChatGPT is ready to use."
        )
        try await signedIn("chatgpt-answers", Models.answering(
            [
                "codex": Models.chatGPT(models: ["chat-1"]),
                "assignments": ["embedder": Models.search, "agent": ["kind": "codex", "available": true, "model": "chat-1"] as Models.Json],
            ],
            ["assignmentDisplays": [
                "embedder": Models.display("local", "Private model", "small-embed"), "agent": Models.display("codex", "ChatGPT", "chat-1"),
            ]]
        ), says: "Answering with chat-1.")
        try await signedIn("chatgpt-no-model", Models.models(["codex": Models.chatGPT(models: [])]), says: "No ChatGPT model is available")

        let login = "/admin/inference/codex/login"
        try await Gallery.photograph("chatgpt-waiting", Models.models(["codex": Models.chatGPT()]), [
            "POST " + login: Models.json(Self.signIn), "GET " + login: Models.json(["flow": Self.signIn]),
        ]) { page, _ in
            try await page.press("ai-hero-sign-in")
            try await page.shows("ABCD-1234")
        }
    }

    /// Claude Code is offered for a library on another computer: the one the app keeps itself never runs it.
    func testClaudeCode() async throws {
        let refreshed: DesktopGalleryLibrary.Answers = ["POST /admin/inference/claude-code/refresh": .json("{}")]
        try await Gallery.photograph("claude-code", Models.answering(), refreshed, mode: "joined") { page, _ in
            try await page.press("ai-provider-claude-code")
            try await page.shows("claude auth login")
        }
        try await Gallery.photograph("claude-code-not-yet", Models.answering(), refreshed, mode: "joined") { page, _ in
            try await page.press("ai-provider-claude-code")
            try await page.press("claude-code-check")
            try await page.shows("isn’t signed in there yet")
        }
    }

    // MARK: Standing instructions

    func testStandingInstructions() async throws {
        let written = "Keep answers short. I live in Lisbon."
        func instructions(
            _ name: String, _ answers: DesktopGalleryLibrary.Answers = [:], unsaved: Bool = true,
            prepare: @MainActor (DesktopGalleryPage, DesktopGalleryLibrary) async throws -> Void
        ) async throws {
            try await Gallery.photograph(name, Models.answering(), answers, set: { store in
                if unsaved { store.unsentInstructions = .init(text: written, saved: "Keep answers short.") }
            }) { page, library in
                try await page.reveal("ai-instructions")
                try await page.press("ai-instructions")
                try await page.shows(id: "instructions-editor")
                try await prepare(page, library)
            }
        }
        try await instructions("instructions", unsaved: false) { page, _ in
            try await page.shows("Keep answers short.", in: "instructions-editor")
        }
        try await instructions("instructions-saved", ["PUT /admin/instructions": Models.instructions(written, at: 6)]) { page, _ in
            try await page.press("instructions-save")
            try await page.shows("Saved. Omnesis uses these from the next answer.")
        }
        try await instructions("instructions-changed", [
            "PUT /admin/instructions": .status(409, #"{"error":"changed"}"#),
        ]) { page, library in
            library.answer("GET /admin/instructions", Models.instructions("Answer in French.", at: 7))
            try await page.press("instructions-save")
            try await page.shows("changed somewhere else")
        }
    }
}
