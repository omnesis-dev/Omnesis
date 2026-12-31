// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
import Omnesis
@testable import OmnesisDesktop
import XCTest

/// Pictures of the whole window on trying a model before it is used, private models still to be downloaded, and services
/// that are private or do not answer.
@MainActor
final class DesktopGalleryModelCheckTests: XCTestCase {
    private typealias Models = DesktopGalleryModelsAnswers
    private typealias Gallery = DesktopGalleryModelsTests

    private func work(
        _ role: String, _ name: String, _ models: PortalFixture.Reply, _ extra: DesktopGalleryLibrary.Answers = [:],
        prepare: @MainActor (DesktopGalleryPage, DesktopGalleryLibrary) async throws -> Void
    ) async throws {
        try await Gallery.photograph(name, models, extra) { page, library in
            try await page.press("model-capability-" + role)
            try await prepare(page, library)
        }
    }

    private static func changes(_ library: DesktopGalleryLibrary) -> [Models.Json] {
        library.fixture.requests.filter { $0.httpMethod == "PATCH" && $0.url?.path == "/admin/config" }.compactMap { request in
            let body = request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? Models.Json
            return body?["inference"] as? Models.Json
        }
    }

    // MARK: Trying a model

    private static let small = "model-choice-agent-acme/acme-small"
    private static let failing: DesktopGalleryLibrary.Answers = [Models.verify: Models.json(["supported": false])]

    private func choosesSmall(_ page: DesktopGalleryPage) async throws {
        try await page.press(Self.small)
        try await page.press(titled: "Use acme-small")
    }

    func testAModelThatFailsItsCheckIsUsedOnlyOnRequest() async throws {
        try await work("agent", "check-failed", Models.answering(), Self.failing) { page, library in
            try await self.choosesSmall(page)
            try await page.shows("acme-small didn’t pass the check")
            XCTAssertEqual(Self.changes(library).count, 0)
        }
        try await work("agent", "check-use-anyway", Models.answering(), Self.failing) { page, library in
            library.answer([Models.overview: Models.answering(
                ["assignments": ["embedder": Models.search, "agent": Models.agent.merging(["model": "acme-small"]) { $1 }]],
                ["assignmentDisplays": [
                    "embedder": Models.display("local", "Private model", "small-embed"),
                    "agent": Models.display("acme", "Acme AI", "acme-small"),
                ]]
            )], onceAsked: "PATCH /admin/config")
            try await self.choosesSmall(page)
            try await page.press(titled: "Use Anyway")
            try await page.shows("Now using acme-small.")
            XCTAssertEqual(Self.changes(library).last?["assignments"] as? [String: String], ["agent": "acme/acme-small"])
        }
        try await work("agent", "check-silent", Models.answering(), [Models.verify: .status(
            502,
            #"{"error":"unavailable"}"#
        )]) { page, library in
            try await self.choosesSmall(page)
            try await page.shows("acme-small didn’t answer.")
            XCTAssertEqual(Self.changes(library).count, 0)
        }
    }

    /// The permission a check needs is taken back when the model does not pass, so nothing changed.
    func testAFailedCheckTakesItsPermissionBack() async throws {
        let library = try await DesktopGalleryLibrary(
            Models.usual.merging([Models.overview: Models.models()]) { $1 }.merging(Self.failing) { $1 }
        )
        let model = try DesktopAISettingsModel(context: XCTUnwrap(library.store.apiContext))
        await model.load()
        let overview = try XCTUnwrap(model.overview)
        let choice = try XCTUnwrap(DesktopModelSelection.choices(for: "agent", overview: overview).first { $0.id == "acme/acme-small" })
        let found = try await model.tryOut(choice, for: "agent")
        XCTAssertTrue(found.refused)
        XCTAssertEqual(Self.changes(library).compactMap { $0["allowRemoteInference"] as? Bool }, [true, false])
        XCTAssertFalse(DesktopModelCheck(supported: false, inconclusive: true).refused, "A check that could not tell stops nothing")
    }

    func testTheModelInUseCanBeChecked() async throws {
        try await work("agent", "checked", Models.answering()) { page, _ in
            try await page.press("model-check")
            try await page.shows("It answered the check.")
        }
        try await work("agent", "check-cannot", Models.answering(), Self.failing) { page, _ in
            try await page.press("model-check")
            try await page.shows("acme-large answered, but it can’t do this work.")
        }
    }

    // MARK: Private models

    private static let installing = "POST /admin/models/install"

    func testPrivateModelsToDownload() async throws {
        try await work("embedder", "download-offered", Models.models()) { page, _ in
            try await page.shows("large-embed")
            try await page.shows("2 GB to download")
        }
        let both: Models.Json = ["installed": [["id": "small-embed"], ["id": "large-embed"]]]
        try await work("embedder", "download-delete", Models.models([:], both)) { page, _ in
            try await page.choose("Delete Download…", from: "model-actions-local/large-embed")
            try await page.shows("Delete large-embed?")
        }
    }

    func testADownloadedModelIsUsedOnceItIsHere() async throws {
        let library = try await DesktopGalleryLibrary(Models.usual.merging([
            Models.overview: Models.models(), Self.installing: .json(#"{"downloadId":"d1"}"#), "POST /admin/models/activate": .json("{}"),
        ]) { $1 })
        let model = try DesktopAISettingsModel(context: XCTUnwrap(library.store.apiContext))
        await model.load()
        let choice = try XCTUnwrap(
            DesktopModelSelection.downloadable(for: "embedder", overview: XCTUnwrap(model.overview)).first { $0.id == "local/large-embed" }
        )
        XCTAssertEqual(choice.download, 2_000_000_000)
        try await model.download(choice, for: "embedder")
        XCTAssertTrue(model.awaits("large-embed", for: "embedder"))
        XCTAssertFalse(library.wasAsked("POST /admin/models/activate"))
        library.answer(Models.overview, Models.models([:], ["installed": [["id": "small-embed"], ["id": "large-embed"]]]))
        await model.load()
        XCTAssertTrue(library.wasAsked("POST /admin/models/activate"))
        XCTAssertFalse(model.awaits("large-embed", for: "embedder"))
    }

    // MARK: Services

    func testAServiceThatDoesNotRespond() async throws {
        let silent = Models.acme.merging(["status": "unreachable", "models": [String](), "modelRoles": Models.Json()]) { $1 }
        let overview = Models.answering(["backends": ["acme": silent]], ["assignmentDisplays": [
            "embedder": Models.display("local", "Private model", "small-embed"),
            "agent": Models.display("acme", "Acme AI", "acme-large", available: false),
        ]])
        try await work("agent", "silent", overview) { page, _ in
            try await page.shows(id: "model-group-silent-agent-acme")
        }
        try await Gallery.photograph("silent-service", overview) { page, _ in
            try await page.press("ai-provider-more")
            try await page.press("ai-provider-preset-acme")
            try await page.shows("it isn’t responding")
        }
    }

    func testAPrivateService() async throws {
        let sealed = Models.acme.merging(["confidential": ["provider": "example", "state": "verified"] as Models.Json]) { $1 }
        let overview = Models.answering(["backends": ["acme": sealed]])
        try await work("agent", "private", overview) { page, _ in
            try await page.shows("Private")
        }
    }
}
