// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
import Omnesis
@testable import OmnesisDesktop
import XCTest

/// Pictures of the whole window on the two kinds of AI work that read pictures: finding them by what they show, and
/// describing them.
@MainActor
final class DesktopGalleryModelPicturesTests: XCTestCase {
    private typealias Models = DesktopGalleryModelsAnswers

    /// A library that has pictures, with a server of its own that can do `role`'s work.
    private func photograph(
        _ name: String, _ role: String, model: String, assigned: Bool = true, services: [String] = ["studio"], status: Models.Json,
        prepare: @MainActor (DesktopGalleryPage) async throws -> Void
    ) async throws {
        let servers: Models.Json = [
            "studio": Models.server("http://127.0.0.1:9001/v1", [model: [role]]),
            "acme": Models.server("https://ai.example.com/v1", [model: [role]], preset: "acme"),
        ].filter { services.contains($0.key) }
        var assignments: Models.Json = ["embedder": Models.search]
        var displays: Models.Json = ["embedder": Models.display("local", "Private model", "small-embed")]
        if assigned {
            assignments[role] = ["kind": "http", "available": true, "backendKey": "studio", "model": model] as Models.Json
            displays[role] = Models.display("http", "studio", model)
        }
        let overview = Models.models(["backends": servers, "assignments": assignments], [
            "assignmentDisplays": displays,
            "capabilities": ["agent", "embedder", "image-embedder", "image-captioner"].map { Models.capability($0) },
        ])
        let off = Models.json(["state": "off"])
        try await DesktopGalleryModelsTests.photograph(name, overview, [
            "GET /status": .json(#"{"lab":{"imageUnderstanding":true}}"#),
            "GET /admin/image-search": role == "image-embedder" ? Models.json(status) : off,
            "GET /admin/image-captions": role == "image-captioner" ? Models.json(status) : off,
            "GET /admin/models/recent/" + role: Models.nothingRecent,
        ]) { page, _ in
            try await page.press("model-capability-" + role)
            try await prepare(page)
        }
    }

    // MARK: Image search

    private static func copies(_ state: String, _ more: Models.Json = [:]) -> Models.Json {
        [
            "state": state, "model": "studio/picture-embed", "images": 1240, "embedded": 1240, "bytes": 96_000_000,
            "sources": [
                ["sourceId": "files:projects", "images": 980, "bytes": 78_000_000],
                ["sourceId": "mail:maya", "images": 260, "bytes": 18_000_000],
            ] as [Models.Json],
        ].merging(more) { $1 }
    }

    private func search(
        _ name: String, assigned: Bool = true, services: [String] = ["studio"], _ status: Models.Json,
        prepare: @MainActor (DesktopGalleryPage) async throws -> Void
    ) async throws {
        try await photograph(
            "image-search-" + name, "image-embedder", model: "picture-embed", assigned: assigned, services: services, status: status,
            prepare: prepare
        )
    }

    func testImageSearch() async throws {
        try await search("off", assigned: false, ["state": "off"]) { page in
            try await page.shows("Your pictures are found by their text only")
        }
        try await search("indexing", Self.copies("indexing", ["embedded": 310, "failed": 2, "servingPrevious": true])) { page in
            try await page.shows("Search keeps using the previous model until then.")
        }
        try await search("stopped", Self.copies("unavailable", ["reason": "The model server is not answering."])) { page in
            try await page.shows("The model server is not answering.")
        }
        try await search("again-question", Self.copies("ready")) { page in
            try await page.press("image-search-reembed")
            try await page.shows("Text search is unaffected.")
        }
        try await search("send-question", assigned: false, services: ["studio", "acme"], ["state": "off"]) { page in
            try await page.press("model-choice-image-embedder-acme/picture-embed")
            try await page.shows("Originals are not sent.")
        }
    }

    // MARK: Descriptions

    private func descriptions(
        _ name: String, assigned: Bool = true, _ status: Models.Json, prepare: @MainActor (DesktopGalleryPage) async throws -> Void
    ) async throws {
        let whole: Models.Json = [
            "model": "studio/see", "images": 1240, "described": 1240, "describeExisting": true, "sources": ["files:projects", "mail:maya"],
        ]
        try await photograph(
            "descriptions-" + name, "image-captioner", model: "see", assigned: assigned, status: whole.merging(status) { $1 },
            prepare: prepare
        )
    }

    func testDescriptions() async throws {
        try await descriptions("off", assigned: false, ["state": "off", "described": 0]) { page in
            try await page.shows("Not set up")
        }
        try await descriptions("describing", ["state": "describing", "described": 310, "waiting": 930]) { page in
            try await page.shows("310 of 1,240 pictures described")
        }
        try await descriptions("stopped", [
            "state": "unavailable", "described": 310, "waiting": 930, "reason": "The model server is not answering.",
        ]) { page in
            try await page.shows("The model server is not answering.")
        }
        try await descriptions("service-gone", [
            "state": "unavailable", "described": 310, "waiting": 930, "reason": "Unknown backend.", "reasonCode": "service_removed",
        ]) { page in
            try await page.shows("The service this used was removed. Choose another model.")
            try await page.hides("try again by itself")
        }
        try await descriptions("question", assigned: false, ["state": "off", "described": 0]) { page in
            try await page.press("model-choice-image-captioner-studio/see")
            try await page.shows(id: "image-descriptions-existing")
        }
        try await descriptions("again-question", ["state": "ready"]) { page in
            try await page.press("image-descriptions-again")
            try await page.shows(id: "image-descriptions-again-confirm")
        }
    }
}
