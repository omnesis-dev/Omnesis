// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

private typealias Gallery = DesktopGallerySources

/// Pictures of the whole window with a source that another app sends: its guide, and capture from Safari.
@MainActor
final class DesktopGallerySourceGuideTests: XCTestCase {
    /// Steps, which a phone sends by itself.
    static func steps() -> DesktopGallerySources.Object {
        guided("steps", "Steps", [
            "title": "Install the phone app", "paragraphs": ["Your phone sends its steps by itself."],
            "note": "It can only add what it collects.", "links": [["label": "Get the app", "url": "https://phone.example.com/"]],
            "pairing": ["deviceKind": "ios", "label": "Connect the phone"],
        ])
    }

    /// Pages, which a browser's extension sends.
    static func pages() -> DesktopGallerySources.Object {
        guided("pages", "Pages", [
            "title": "Install the extension", "paragraphs": ["Add it to your browser."],
            "links": [["label": "Install", "url": "https://browser.example.com/"]],
            "pairing": ["deviceKind": "browser", "label": "Pair it"],
        ])
    }

    private static func guided(_ id: String, _ name: String, _ content: Gallery.Object?) -> Gallery.Object {
        var more: Gallery.Object = ["pushBased": true, "setupGuide": id]
        more["setupGuideContent"] = content?.merging(["version": 1]) { $1 }
        return Gallery.kind(id, name, on: [], more)
    }

    // MARK: Guides

    func testTheBrowserExtension() async throws {
        try await photograph("guide-extension", Self.pages()) { page in
            try await page.shows("Install the extension")
        }
    }

    func testAPairingCode() async throws {
        let expires = Int64((Date().timeIntervalSince1970 + 600) * 1000)
        try await photograph("guide-pairing", Self.pages(), [
            "POST /admin/devices/pair": .json(#"{"pairingCode":"ABCD-1234","expiresAt":\#(expires)}"#),
            "DELETE /admin/devices/pair": .json(#"{"revoked":true}"#),
            "GET /admin/cloud-relay": .json(
                #"{"enabled":true,"publicMcp":{"ready":true,"url":"https://library.example.com/mcp"}}"#
            ),
            "GET /admin/access": .json(
                #"{"principals":[],"sources":[],"policyFamilies":[],"oauth":{"resource":"https://localhost:17601/mcp","#
                    + #""resources":[{"resource":"https://library.example.com/mcp","publiclyTrusted":true}]}}"#
            ),
        ]) { page in
            try await page.press("inline-pairing-create")
            try await page.shows("ABCD-1234")
            try await page.shows("library.example.com")
        }
    }

    func testAnAppThatSendsItsData() async throws {
        try await photograph("guide-app", Self.steps()) { page in
            try await page.shows("It can only add what it collects.")
        }
    }

    func testAGuideThisAppCannotShow() async throws {
        try await photograph("guide-browser", Self.guided("pages", "Pages", nil)) { page in
            try await page.shows("Set this up from your browser")
        }
    }

    // MARK: Safari

    func testSafariIsOfferedBesideTheExtension() async throws {
        try await photograph("safari-offered", Self.pages(), safari: .init(extensionState: .off)) { page in
            try await page.shows(id: "safari-capture-tile")
        }
        try await photograph("safari-skipped", Self.pages(), safari: .init(extensionState: .off, skipped: true)) { page in
            try await page.shows("Optional. Turn it on any time.")
        }
    }

    func testTurningSafariOn() async throws {
        try await photographSafari("safari-not-started", .init(extensionState: .off), says: "Open Safari’s extension settings")
        try await photographSafari(
            "safari-on", .init(extensionState: .on, pageSeen: true, credential: .ready), says: "Safari capture is on"
        )
        try await photographSafari(
            "safari-approval", .init(extensionState: .on, credential: .needsApproval), says: "Allow Omnesis in the background"
        )
        try await photographSafari("safari-passkey", .init(extensionState: .on, credential: .needsPasskey), says: "Confirm it’s you")
        try await photographSafari(
            "safari-helper", .init(extensionState: .on, credential: .unavailable), says: "Safari can’t save pages yet"
        )
    }

    private func photographSafari(_ state: String, _ progress: DesktopSafariCaptureProgress, says text: String) async throws {
        try await photograph(state, Self.pages(), safari: progress) { page in
            try await page.press("safari-capture-tile")
            try await page.shows(text)
        }
    }

    private func photograph(
        _ state: String, _ kind: Gallery.Object, _ extra: Gallery.Answers = [:], safari: DesktopSafariCaptureProgress? = nil,
        prepare: @MainActor (DesktopGalleryPage) async throws -> Void
    ) async throws {
        try await Gallery.photograph(state) {
            try await Gallery.library(kinds: [kind], safari: safari, extra)
        } prepare: { page, library in
            try await Gallery.connect(XCTUnwrap(kind["id"] as? String), in: library, page)
            try await prepare(page)
        }
    }
}
