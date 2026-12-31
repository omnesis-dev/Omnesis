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

    private static func refusal(_ reason: String = "connect ECONNREFUSED") -> PortalFixture.Reply {
        Models.json(["ok": false, "status": "unreachable", "models": [String](), "reason": reason])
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
        let refused: DesktopGalleryLibrary.Answers = [Self.sealedCheck: Self.refusal("401 Unauthorized")]
        try await Gallery.photograph("key-refused", Models.answering(), refused) { page, _ in
            try await page.press("ai-provider-more")
            try await page.press("ai-provider-preset-sealed")
            try await page.type("sk-invented-key-123", into: "model-credential-sealed-apiKey")
            try await page.press("model-credential-save-sealed")
            try await page.shows("didn’t accept that key")
        }
    }

    /// Only a refusal is about the key: a service that does not answer says nothing of it.
    func testAServiceThatDoesNotAnswer() async throws {
        try await Gallery.photograph("service-silent", Models.answering(), [Self.sealedCheck: Self.refusal()]) { page, _ in
            try await self.connectSealed(page)
            try await page.shows("Sealed AI didn’t answer.")
        }
        XCTAssertEqual(DesktopAISettingsModel.failure("HTTP 403"), .keyRefused)
        XCTAssertEqual(DesktopAISettingsModel.failure("Invalid API key"), .keyRefused)
        XCTAssertEqual(DesktopAISettingsModel.failure("fetch failed"), .unreachable)
        XCTAssertEqual(DesktopAISettingsModel.failure(nil), .unreachable)
    }

    private static let sealedCheck = "POST /admin/inference/backends/sealed/probe"

    /// Types a key for Sealed AI and asks to connect it.
    private func connectSealed(_ page: DesktopGalleryPage) async throws {
        try await page.press("ai-provider-more")
        try await page.press("ai-provider-preset-sealed")
        try await page.type("sk-invented-key-123", into: "model-credential-sealed-apiKey")
        try await page.press("model-credential-save-sealed")
    }

    /// What the app asked the library to change in its AI settings, in order.
    private static func changes(_ library: DesktopGalleryLibrary) -> [Models.Json] {
        library.fixture.requests.filter { $0.httpMethod == "PATCH" && $0.url?.path == "/admin/config" }.compactMap { request in
            let body = request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? Models.Json
            return body?["inference"] as? Models.Json
        }
    }

    /// Even checking a key reaches the service, so the library must first be allowed to.
    func testAServiceTheLibraryMayNotReachYet() async throws {
        let works: DesktopGalleryLibrary.Answers = [Self.sealedCheck: Models.json(["ok": true, "status": "ok", "models": ["sealed-1"]])]
        try await Gallery.photograph("allow-question", Models.models(), works) { page, library in
            try await self.connectSealed(page)
            try await page.shows("Let your library use Sealed AI?")
            XCTAssertEqual(Self.changes(library).count, 0, "Nothing is sent before the answer")
            XCTAssertFalse(library.wasAsked(Self.sealedCheck))
        }
        try await Gallery.photograph("allowed", Models.models(), works) { page, library in
            library.answer([Models.overview: Models.models([
                "allowRemoteInference": true,
                "backends": ["sealed": Models.server("https://sealed.example.com/v1", ["sealed-1": ["agent"]], preset: "sealed")],
            ])], onceAsked: Self.sealedCheck)
            try await self.connectSealed(page)
            try await page.press(titled: "Allow and Connect")
            try await page.waits(for: "the model for answers") { Self.changes(library).contains { $0["assignments"] != nil } }
            let changes = Self.changes(library)
            XCTAssertEqual(changes[0]["allowRemoteInference"] as? Bool, true, "The permission comes before the key")
            XCTAssertNotNil(changes[1]["backends"])
        }
    }

    func testConnectingAServiceKeepsTheModelThatAnswers() async throws {
        let works: DesktopGalleryLibrary.Answers = [Self.sealedCheck: Models.json(["ok": true, "status": "ok", "models": ["sealed-1"]])]
        try await Gallery.photograph("connected-second", Models.answering(), works) { page, library in
            try await self.connectSealed(page)
            try await page.waits(for: "the service to be read again") {
                library.wasAsked(Self.sealedCheck) && page.store.busy == false && Self.changes(library).count == 1
            }
            try await page.settle()
            XCTAssertNil(Self.changes(library).first { $0["assignments"] != nil })
        }
    }

    /// Work with no choice saved goes to the model for answers, so removing a service clears no choice.
    func testRemovingAServiceChangesNoChoiceOfAModel() async throws {
        let library = try await DesktopGalleryLibrary(Models.usual.merging([Models.overview: Models.answering()]) { $1 })
        let model = try DesktopAISettingsModel(context: XCTUnwrap(library.store.apiContext))
        await model.load()
        try await model.removeBackend(key: "acme")
        XCTAssertEqual(Self.changes(library).count, 1)
        let change = try XCTUnwrap(Self.changes(library).last)
        XCTAssertEqual(Set(change.keys), ["backends"])
        XCTAssertTrue((change["backends"] as? Models.Json)?["acme"] is NSNull)
    }

    func testWorkWhoseServiceIsGoneSaysSoAndCanBeGivenAnother() async throws {
        let gone: Models.Json = [
            "kind": "unresolved", "available": false, "reasonCode": "service_removed",
            "reason": "Unknown backend \"acme\" in assignment \"acme/acme-large\"",
        ]
        let answers = Models.models(["assignments": ["embedder": Models.search, "agent": gone] as Models.Json])
        try await Gallery.photograph("service-gone", answers) { page, _ in
            try await page.shows("Unavailable")
        }
        try await Gallery.photograph("service-gone-choice", answers) { page, _ in
            try await page.press("model-capability-agent")
            try await page.shows("The service this used was removed. Choose another model.")
            try await page.shows("Don’t use a model for this")
        }
    }

    func testWorkWhoseServiceLostItsKeySaysWhatToDo() async throws {
        let keyless: Models.Json = [
            "kind": "http", "available": false, "backendKey": "acme", "model": "acme-large",
            "reasonCode": "api_key_missing", "reason": "Acme needs an API key. Add it to the \"acme\" backend.",
        ]
        let answers = Models.models(
            ["assignments": ["embedder": Models.search, "agent": keyless] as Models.Json],
            ["assignmentDisplays": ["agent": Models.display("acme", "Acme AI", "acme-large", available: false)] as Models.Json]
        )
        try await Gallery.photograph("service-no-key", answers) { page, _ in
            try await page.press("model-capability-agent")
            try await page.shows("can’t be used right now")
            try await page.shows("The key for this service is missing. Add it again, or choose another model.")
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

    /// A server that does not say which models it has is kept, and the name of one is typed.
    func testAServerWithoutAList() async throws {
        let den = Models.server("http://den.example.com:11434/v1", [:])
        let connected = Models.models(["backends": ["den": den]])
        let check = "POST /admin/inference/backends/den/verify"
        try await Gallery.photograph("server-unlisted", connected, [check: Models.json(["supported": true])]) { page, library in
            try await page.press("model-capability-agent")
            try await page.type("fictional-7b", into: "model-typed-agent")
            try await page.shows("This server doesn’t list its models.")
            try await page.waits(for: "Use") { try page.enabled("model-typed-use-agent") }
            XCTAssertFalse(library.wasAsked(check))
        }
        let adding = try await DesktopGalleryLibrary(Models.usual.merging([
            Models.overview: Models.answering(),
            "POST /admin/inference/backends/den/probe": Models.json(["ok": true, "status": "ok", "models": [String]()]),
        ]) { $1 })
        let model = try DesktopAISettingsModel(context: XCTUnwrap(adding.store.apiContext))
        await model.load()
        try await model.connectServer(name: "den", address: "http://den.example.com:11434", apiKey: "", preset: nil)
        XCTAssertEqual(Self.changes(adding).count, 1, "The server stays")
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

    /// A check that fails says nothing about the sign-in, which goes on in the browser.
    func testChatGPTSignInOutlastsAFailedCheck() async throws {
        let done = Models.json(["flow": Self.signIn.merging(["status": "complete"]) { $1 }])
        let failing = Locked(0)
        let fixture = try PortalFixture { _ in
            let count = failing.withLock { count -> Int in
                count += 1
                return count
            }
            return count < 3 ? .status(502) : done
        }
        defer { fixture.cleanup() }
        let model = DesktopAISettingsModel(context: DesktopAPIContext(api: fixture.api, id: 1))
        let end = try await model.chatGPTSignInEnd("f1", checking: .milliseconds(5))
        XCTAssertEqual(end, .signedIn)
        XCTAssertEqual(failing.withLock { $0 }, 3)
        let other = try await model.chatGPTSignInEnd("f0", checking: .milliseconds(5))
        XCTAssertEqual(other, .replaced)
    }

    func testLeavingTheChatGPTPageEndsItsSignIn() async throws {
        let login = "/admin/inference/codex/login"
        try await Gallery.photograph("chatgpt-left", Models.models(["codex": Models.chatGPT()]), [
            "POST " + login: Models.json(Self.signIn), "GET " + login: Models.json(["flow": Self.signIn]),
            "DELETE " + login: .json(#"{"cancelled":true}"#),
        ]) { page, library in
            try await page.press("ai-hero-sign-in")
            try await page.shows("ABCD-1234")
            page.store.destination = .devices
            try await page.waits(for: "the sign-in to end") { library.wasAsked("DELETE " + login) }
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

    /// The program on the library's computer that signs in to ChatGPT can be too old for it.
    func testAnOldChatGPTProgram() async throws {
        let old = Models.chatGPT().merging(["runtime": ["source": "system", "command": "codex", "supported": false] as Models.Json]) { $1 }
        try await Gallery.photograph("chatgpt-unsupported", Models.answering(["codex": old])) { page, _ in
            try await page.press("ai-provider-chatgpt")
            try await page.shows(id: "chatgpt-unsupported")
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

    func testStandingInstructionsThatCannotBeUsed() async throws {
        try await Gallery.photograph("instructions-unreadable", Models.answering(), [
            "GET /admin/instructions": .status(500, #"{"error":"unavailable"}"#),
        ]) { page, _ in
            try await page.reveal("ai-instructions")
            try await page.press("ai-instructions")
            try await page.shows(id: "instructions-retry")
            XCTAssertFalse(try page.enabled("instructions-editor"), "Nothing can be written over what is there")
        }
        let limited = Models.json(["exists": true, "content": "Keep answers short.", "updatedAt": 5, "maxBytes": 24])
        try await Gallery.photograph("instructions-too-long", Models.answering(), ["GET /admin/instructions": limited], set: { store in
            store.unsentInstructions = .init(text: "Keep answers short. I live in Lisbon.", saved: "Keep answers short.")
        }) { page, _ in
            try await page.reveal("ai-instructions")
            try await page.press("ai-instructions")
            try await page.shows("Shorten it by about 13 characters.")
            XCTAssertFalse(try page.enabled("instructions-save"))
        }
        XCTAssertEqual(DesktopStandingInstructionsPage.excess("é", limit: 1), 1, "The library counts bytes")
        XCTAssertNil(DesktopStandingInstructionsPage.excess("anything", limit: nil))
    }

    func testClearedInstructionsAreDeleted() async throws {
        try await Gallery.photograph(
            "instructions-cleared",
            Models.answering(),
            ["DELETE /admin/instructions": .json("{}")],
            set: { store in
                store.unsentInstructions = .init(text: " ", saved: "Keep answers short.")
            }
        ) { page, library in
            try await page.reveal("ai-instructions")
            try await page.press("ai-instructions")
            try await page.press("instructions-save")
            try await page.shows("Saved. Omnesis uses these from the next answer.")
            XCTAssertTrue(library.wasAsked("DELETE /admin/instructions"))
            XCTAssertFalse(library.wasAsked("PUT /admin/instructions"))
        }
    }
}
