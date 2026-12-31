// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Omnesis
@testable import OmnesisDesktop
import XCTest

/// Claude Code as a way to get answers, a server the person runs, and a model that is still loading.
@MainActor
final class DesktopClaudeCodeTests: XCTestCase {
    private typealias Models = DesktopGalleryModelsAnswers

    private static let signedIn: Models.Json = [
        "installed": true, "status": "ok", "loggedIn": true, "models": ["claude-example", "claude-small"],
        "modelDetails": [["id": "claude-example", "name": "Claude Example"], ["id": "claude-small", "name": "Claude Small"]],
        "modelRoles": ["claude-example": ["agent"], "claude-small": ["privacy-reviewer"]],
    ]

    private static func overview(_ reply: PortalFixture.Reply) throws -> ModelsOverview {
        guard case .json(let text) = reply else { throw DesktopAPIError.message("No overview") }
        return try JSONDecoder().decode(ModelsOverview.self, from: Data(text.utf8))
    }

    private func library(_ models: PortalFixture.Reply) async throws -> (DesktopGalleryLibrary, DesktopAISettingsModel) {
        let library = try await DesktopGalleryLibrary(Models.usual.merging([
            Models.overview: models, "POST /admin/inference/claude-code/refresh": .json("{}"), "POST /admin/models/activate": .json("{}"),
        ]) { $1 }, mode: "joined")
        let model = DesktopAISettingsModel(context: library.store.apiContext)
        await model.load()
        return (library, model)
    }

    func testItIsOfferedOnlyForALibraryOnAnotherComputer() throws {
        let overview = try Self.overview(Models.models())
        func offered(home: Bool) -> [String] {
            DesktopAIProviderCatalog.featured(overview, credentials: [], libraryOnThisMac: home).map(\.name)
        }
        XCTAssertTrue(offered(home: false).contains("Claude Code"))
        XCTAssertFalse(offered(home: true).contains("Claude Code"))
        let connectable = { (role: String) in
            DesktopAIProviderCatalog.connectable(for: role, overview: overview, credentials: [], libraryOnThisMac: false).map(\.name)
        }
        XCTAssertTrue(connectable("agent").contains("Claude Code"))
        XCTAssertFalse(connectable("transcriber").contains("Claude Code"))
    }

    func testItsModelsAreOfferedForTheWorkTheyCanDoOnceItIsSignedIn() throws {
        let waiting = try Self.overview(Models.models())
        XCTAssertEqual(DesktopModelSelection.claudeCodeChoices(for: "agent", overview: waiting), [])
        let overview = try Self.overview(Models.models(["claudeCode": Self.signedIn]))
        let choices = DesktopModelSelection.choices(for: "agent", overview: overview).filter { $0.provider == "Claude Code" }
        XCTAssertEqual(choices.map(\.id), ["claude-code/claude-example"])
        XCTAssertEqual(choices.first?.apply, .assign("claude-code/claude-example"))
        XCTAssertEqual(choices.first?.onHost, false, "Claude receives the questions, so the person is asked first")
    }

    func testCheckingAgainFindsTheSignInAndThenItAnswers() async throws {
        let (library, model) = try await library(Models.answering())
        XCTAssertNil(model.claudeCodeChoice)
        library.answer(Models.overview, Models.answering(["claudeCode": Self.signedIn]))
        try await model.checkClaudeCode()
        XCTAssertTrue(library.wasAsked("POST /admin/inference/claude-code/refresh"))
        let choice = try XCTUnwrap(model.claudeCodeChoice)
        XCTAssertNil(model.claudeCodeAnswerModel, "Signing in replaces no model")

        library.answer(Models.overview, Models.answering([
            "claudeCode": Self.signedIn,
            "assignments": ["agent": ["kind": "claude-code", "available": true, "model": "claude-example"] as Models.Json],
        ], ["assignmentDisplays": ["agent": Models.display("claude-code", "Claude Code", "Claude Example")]]))
        try await model.apply(choice, for: "agent")
        let sent = try library.fixture.requests.filter { $0.httpMethod == "PATCH" }.map { request in
            try JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? NSDictionary
        }
        XCTAssertEqual(sent, [["inference": ["assignments": ["agent": "claude-code/claude-example"]]]])
        XCTAssertEqual(model.claudeCodeAnswerModel, "Claude Example")
    }

    func testAModelJustChosenIsStartingUntilItLoads() async throws {
        let (library, model) = try await library(Models.models())
        let silent = Models.models([:], [
            "assignmentDisplays": ["embedder": Models.display("local", "Private model", "small-embed", available: false)],
        ])
        library.answer(Models.overview, silent)
        await model.load()
        XCTAssertFalse(model.starting("embedder"), "A model that stops by itself is not starting")
        let choice = DesktopModelChoice(
            id: "local/small-embed",
            title: "small-embed",
            onHost: true,
            apply: .activate("small-embed", "embed")
        )
        try await model.apply(choice, for: "embedder")
        XCTAssertTrue(model.starting("embedder"))
        XCTAssertFalse(model.starting("agent"))
        XCTAssertEqual(model.refreshInterval, .seconds(1), "The page follows it closely")
        library.answer(Models.overview, Models.models())
        await model.load()
        XCTAssertFalse(model.starting("embedder"))
        XCTAssertEqual(model.refreshInterval, .seconds(30))
    }
}
