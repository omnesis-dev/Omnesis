// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

private typealias Gallery = DesktopGallerySources

/// Pictures of the whole window while the person creates a provider's access key and enters it.
@MainActor
final class DesktopGallerySourceKeyTests: XCTestCase {
    private static let credentials: Gallery.Object = [
        "fileKey": "example", "required": true,
        "fields": [
            ["name": "clientId", "label": "Client ID", "pattern": "^id-", "patternHint": "Looks like id-1234"],
            ["name": "clientSecret", "label": "Client secret", "secret": true],
        ],
        "wizard": [
            "intro": "Example needs a key of your own", "why": "It keeps your access yours.", "estMinutes": 3,
            "steps": [
                ["kind": "open-url", "title": "Open the console", "body": "Create a key.", "url": "https://console.example.com"],
                ["kind": "instruction", "title": "Copy it", "body": "Enter `{gatewayOrigin}/back` there."],
            ],
        ] as Gallery.Object,
    ]

    func testTheSteps() async throws {
        try await photograph("key-why") { page, _ in
            try await page.shows("Example needs a key of your own")
            try await page.shows("Step 1 of 2")
        }
        try await photograph("key-step") { page, _ in
            try await page.press("source-credentials-next")
            try await page.shows("Step 2 of 2")
            try await page.shows("https://omnesis.example.com/back")
        }
    }

    func testEnteringTheKey() async throws {
        try await photograph("key-paste") { page, _ in
            try await self.showFields(page)
        }
        try await photograph("key-wrong") { page, flow in
            try await self.showFields(page)
            flow.credentials = ["clientId": "wrong", "clientSecret": "invented-secret"]
            try await page.shows("wrong")
        }
    }

    func testTheKeyIsRefused() async throws {
        let refused = Gallery.reply(["state": "error", "errorMessage": "Example doesn’t know this Client ID", "errorDetail": [
            "code": "credential-rejected", "remedy": "Copy it from the console again.",
        ]])
        try await photograph("key-refused", [
            "GET /admin/auth-flows/f1": refused, "POST /admin/credentials/example": .json("{}"),
        ]) { page, flow in
            try await self.showFields(page)
            flow.credentials = ["clientId": "id-1234", "clientSecret": "invented-secret"]
            try await page.press(titled: "Connect")
            try await page.shows("Copy it from the console again.")
            try await page.shows(id: "source-recovery-credentials")
        }
    }

    private func showFields(_ page: DesktopGalleryPage) async throws {
        try await page.press("source-credentials-next")
        try await page.press("source-credentials-next")
        try await page.shows("Paste your Client ID and Client secret")
    }

    private func photograph(
        _ state: String, _ extra: Gallery.Answers = [:],
        prepare: @MainActor (DesktopGalleryPage, DesktopSourceFlow) async throws -> Void
    ) async throws {
        try await Gallery.photograph(state) {
            try await Gallery.library(kinds: [Gallery.mail(["credentials": Self.credentials])], [
                "GET /admin/credentials": .json(#"{"items":[{"fileKey":"example","configured":false}]}"#),
                "GET /admin/config": .json(#"{"config":{"gateway":{"publicBaseUrl":"https://omnesis.example.com"}}}"#),
            ].merging(extra) { $1 })
        } prepare: { page, library in
            let flow = try await Gallery.connect("mail", in: library, page)
            try await page.press("source-setup-continue")
            try await page.shows(id: "source-credentials-step")
            try await prepare(page, flow)
        }
    }
}
