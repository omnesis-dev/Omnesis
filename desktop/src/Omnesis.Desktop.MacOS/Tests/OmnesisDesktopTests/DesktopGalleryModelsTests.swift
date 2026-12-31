// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

/// Pictures of the whole window on Settings › AI, and on choosing the model for one kind of work.
@MainActor
final class DesktopGalleryModelsTests: XCTestCase {
    private typealias Models = DesktopGalleryModelsAnswers

    private static let none = "A private model needs 3 GB free on this computer; it has 1 GB."

    /// Settings › AI of a library that answers with `models`.
    static func photograph(
        _ name: String,
        _ models: PortalFixture.Reply,
        _ extra: DesktopGalleryLibrary.Answers = [:],
        mode: String = "home",
        set: @MainActor (DesktopStore) -> Void = { _ in },
        prepare: @MainActor (DesktopGalleryPage, DesktopGalleryLibrary) async throws -> Void
    ) async throws {
        var library: DesktopGalleryLibrary?
        try await DesktopGallery.photograph("gallery-models-" + name) {
            let opened = try await DesktopGalleryLibrary(
                DesktopGalleryModelsAnswers.usual.merging([DesktopGalleryModelsAnswers.overview: models]) { $1 }.merging(extra) { $1 },
                mode: mode
            )
            opened.store.openURL = { _ in true }
            opened.store.settingsTab = "ai"
            set(opened.store)
            library = opened
            return opened.at(.settings)
        } prepare: { page in
            try await prepare(page, XCTUnwrap(library))
        }
    }

    // MARK: The list

    func testGettingAnswers() async throws {
        try await Self.photograph("none", Models.models()) { page, _ in
            try await page.shows("Search works without one.")
        }
        try await Self.photograph("chatgpt-first", Models.models(["codex": Models.chatGPT()])) { page, _ in
            try await page.shows(id: "ai-hero-sign-in")
        }
        try await Self
            .photograph("restored", Models.models(["codex": Models.chatGPT()]), set: { $0.reviewModelsAfterRestore = true }) { page, _ in
                try await page.shows("kept after restoring")
            }
        try await Self.photograph("ready", Models.answering()) { page, _ in
            try await page.shows("acme-large · Acme AI")
        }
        try await Self.photograph("unreadable", .status(500, #"{"error":"unavailable"}"#)) { page, _ in
            try await page.shows("AI settings aren’t available right now")
        }
    }

    func testWhatTheListSaysOfEachWork() async throws {
        try await Self.photograph("reviewer-row", Models.reviewing(nil)) { page, _ in
            try await page.shows("Uses the Agent model")
        }
        try await Self.photograph("reviewer-own-row", Models.reviewing("acme/acme-large")) { page, _ in
            try await page.shows("Checks answers before other apps receive them.")
        }
        try await Self.photograph("setting-up-rows", Models.models([:], [
            "localSetup": [
                "transcriber": [
                    "state": "downloading", "modelId": "small-speech", "name": "small-speech", "sizeBytes": 1_600_000_000,
                ] as Models.Json,
                "agent": ["state": "unavailable", "reason": Self.none],
            ] as Models.Json,
            "activeDownloads": [Self.download("small-speech", 400_000_000, of: 1_600_000_000)],
        ])) { page, _ in
            try await page.shows("Setting up")
            try await page.shows(Self.none)
        }
    }

    private static func download(_ model: String, _ done: Int, of total: Int) -> Models.Json {
        [
            "downloadId": "d1", "modelId": model, "filename": model + ".gguf", "startedAt": "2026-12-01T09:00:00Z",
            "progress": ["downloadedBytes": done, "totalBytes": total, "speedBytesPerSec": 20_000_000, "etaMs": 60000],
        ]
    }

    // MARK: One kind of work

    private func work(
        _ role: String, _ name: String, _ models: PortalFixture.Reply, _ extra: DesktopGalleryLibrary.Answers = [:],
        prepare: @MainActor (DesktopGalleryPage, DesktopGalleryLibrary) async throws -> Void
    ) async throws {
        try await Self.photograph(name, models, extra) { page, library in
            try await page.press("model-capability-" + role)
            try await prepare(page, library)
        }
    }

    func testAnswers() async throws {
        try await work("agent", "answers", Models.answering()) { page, _ in
            try await page.shows("Recently used")
            try await page.shows("Using acme-large")
        }
        let unavailable = Models.models([:], ["localSetup": ["agent": ["state": "unavailable", "reason": Self.none]]])
        try await work("agent", "no-private", unavailable) { page, _ in
            try await page.shows(Self.none)
            try await page.shows("Recently used")
        }
        try await work("agent", "send-question", Models.models()) { page, _ in
            try await page.press("model-choice-agent-acme/acme-large")
            try await page.shows("receives what Omnesis needs for this work.")
        }
        let failing: DesktopGalleryLibrary.Answers = ["PATCH /admin/config": .status(502, #"{"error":"unavailable"}"#)]
        try await work("agent", "not-changed", Models.models(), failing) { page, _ in
            try await page.press("model-choice-agent-acme/acme-large")
            try await page.press(titled: "Use acme-large")
            try await page.shows("couldn’t change this model")
        }
    }

    func testModelsBuiltIntoTheSystem() async throws {
        func speech(_ more: Models.Json) -> Models.Json {
            ["nativeRuntimes": [["id": "apple-speech", "role": "transcriber", "name": "Apple Speech"].merging(more) { $1 }]]
        }
        try await work("transcriber", "built-in", Models.models(speech(["available": true]))) { page, _ in
            try await page.shows("Apple Speech")
        }
        let missing = Models.models(speech(["available": false, "issue": "tools-missing"]))
        try await work("transcriber", "built-in-setup", missing) { page, _ in
            try await page.shows("xcode-select --install")
            try await page.shows("Copy Command")
        }
        let old = speech(["available": false, "issue": "macos-too-old"]).merging([
            "assignments": ["transcriber": ["kind": "local", "available": false, "nativeRuntime": "apple-speech"] as Models.Json],
        ]) { $1 }
        let stopped = Models.models(old, ["assignmentDisplays": [
            "transcriber": Models.display("local", "Local", "Apple Speech", available: false),
        ]])
        try await work("transcriber", "built-in-stopped", stopped) { page, _ in
            try await page.shows("can’t run yet")
        }
    }

    func testTheReviewer() async throws {
        let role = "privacy-reviewer"
        try await work(role, "reviewer", Models.reviewing(nil)) { page, _ in
            try await page.shows("Using acme-large")
            try await page.shows("Uses the Agent model")
        }
        try await work(role, "reviewer-own", Models.reviewing("acme/acme-large")) { page, _ in
            try await page.shows("Using acme-large")
        }
        try await work(role, "reviewer-default-question", Models.reviewing("acme/acme-large")) { page, _ in
            try await page.press("model-choice-privacy-reviewer-none")
            try await page.shows("will also receive the information needed for this task.")
        }
        let gone = Models.reviewing("gone/model", ["kind": "unresolved", "reason": "Unknown service: gone"])
        try await work(role, "reviewer-cannot", gone) { page, _ in
            try await page.shows("Unknown service: gone")
        }
        try await work(role, "reviewer-no-agent", Models.reviewing(nil, ["kind": "disabled"])) { page, _ in
            try await page.shows("Choose a model for answers, or select one here for this task.")
        }
    }

    // MARK: Private models

    func testPrivateModels() async throws {
        let both: Models.Json = ["installed": [["id": "small-embed"], ["id": "large-embed"]]]
        try await work("embedder", "prepare-question", Models.models([:], both)) { page, _ in
            try await page.press("model-choice-embedder-local/large-embed")
            try await page.shows("Omnesis prepares everything in your library again")
        }
        let nothing: Models.Json = ["installed": [Models.Json](), "catalog": [Models.claude], "assignmentDisplays": Models.Json()]
        try await work("embedder", "prepare-service-question", Models.models(["assignments": Models.Json()], nothing)) { page, _ in
            try await page.press("model-others-toggle-embedder")
            try await page.press("model-use-anyway-embedder-acme/acme-large")
            try await page.shows("receives your documents")
        }
        let downloading: Models.Json = [
            "catalog": [Models.smallSearch, Models.claude, Models.privateAnswers],
            "activeDownloads": [Self.download("northstar-1b", 400_000_000, of: 1_600_000_000)],
        ]
        try await Self.photograph("downloading", Models.models([:], downloading)) { page, _ in
            try await page.press("ai-provider-more")
            try await page.press("ai-provider-local")
            try await page.shows("Northstar 1B")
        }
    }

    func testAModelJustChosenIsStarting() async throws {
        let both: Models.Json = ["installed": [["id": "small-embed"], ["id": "large-embed"]]]
        let loading = both.merging(["assignmentDisplays": [
            "embedder": Models.display("local", "Private model", "large-embed", available: false),
        ]]) { $1 }
        let chosen = Models.models(
            ["assignments": ["embedder": ["kind": "local", "available": false, "model": "large-embed"] as Models.Json]],
            loading
        )
        try await work("embedder", "starting", Models.models([:], both), ["POST /admin/models/activate": .json("{}")]) { page, library in
            try await page.press("model-choice-embedder-local/large-embed")
            library.answer(Models.overview, chosen)
            try await page.press(titled: "Use large-embed")
            try await page.shows("Starting large-embed")
            try await page.hides("Now using large-embed")
        }
    }
}
