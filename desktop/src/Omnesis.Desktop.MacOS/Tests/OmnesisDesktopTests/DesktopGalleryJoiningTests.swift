// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

/// Pictures of the whole window while this Mac connects to a library by itself, and when it can't go on.
@MainActor
final class DesktopGalleryJoiningTests: XCTestCase {
    private static let found = #"""
    {"id":"q","kind":"chooseGateway","canCreateSeparate":true,"choices":[{"id":"studio","name":"Studio","online":true}]}
    """#

    func testConnectingToTheChosenLibrary() async throws {
        for (name, delay) in [("join-connecting", Duration.seconds(30)), ("join-connecting-slow", .zero)] {
            var service: DesktopGalleryService?
            try await DesktopGallery.photograph("gallery-setup-" + name, helpDelay: delay) {
                let open = try await DesktopGalleryService()
                service = open
                return try DesktopGalleryBackground.scene(open, #"{"phase":"welcome"}"#)
            } prepare: { page in
                let service = try XCTUnwrap(service)
                try await page.press("find-library")
                try await page.press("join-sign-in")
                try await page.waits(for: "the request to connect") { try service.received("connect") }
                try service.asks(Self.found)
                try await page.press("runtime-prompt-choice-studio")
                try await page.shows("Connecting to your library…")
                try await page.shows(id: "connecting-progress")
                guard delay == .zero else { return try await page.hides("Cancel") }
                try await page.press("setup-cancel")
                try await page.waits(for: "the request to stop") { try service.received("cancel") }
            }
        }
    }

    func testASignInThatEndedStaysOnItsPage() async throws {
        try await DesktopGallery.photograph("gallery-setup-join-resume-failed") {
            let background = try DesktopGalleryBackground(#"{"phase":"waiting","mode":"joined","pendingSignIn":"collector"}"#)
            background.store.failure = "This sign-in expired. Try again."
            return background.scene
        } prepare: { page in
            try await page.shows("Finish connecting this Mac")
            try await page.shows(id: "runtime-error")
            try await page.shows(id: "resume-library-sign-in")
        }
    }

    func testAMacThatCannotGoOnStillOffersItsSettings() async throws {
        try await DesktopGallery.photograph("gallery-setup-checking-slow", helpDelay: .zero) {
            try DesktopGalleryBackground.scene(#"{"phase":"ready","mode":"home","encrypted":false}"#, setUp: true)
        } prepare: { page in
            try await page.shows("Checking that your library is protected")
            try await page.press("setup-settings")
            try await page.shows(id: "settings-library-status")
            page.store.presentSettings = false
            try await page.shows(id: "setup-settings")
            try await page.waits(for: "the window's own name") { page.window.title == "Omnesis" }
        }
        try await DesktopGallery.photograph("gallery-setup-did-not-start") {
            let background = try DesktopGalleryBackground(#"{"phase":"waiting","mode":"home"}"#, setUp: true)
            background.store.failure = "The background service did not answer."
            return background.scene
        } prepare: { page in
            try await page.shows("Omnesis couldn’t start")
            try await page.shows(id: "setup-settings")
        }
    }

    func testTheMenusReachTheLibraryFromAnyPage() throws {
        func items(_ menu: NSMenu) -> [NSMenuItem] {
            menu.items.flatMap { [$0] + ($0.submenu.map(items) ?? []) }
        }
        let menus = try items(XCTUnwrap(NSApp.mainMenu))
        for (title, key, modifiers) in [
            ("New Conversation", "n", NSEvent.ModifierFlags.command), ("Tell Omnesis", "n", [.command, .option]),
            ("Search Your Library", "f", .command), ("Refresh", "r", .command), ("Settings…", ",", .command),
        ] {
            let item = try XCTUnwrap(menus.first { $0.title == title }, title)
            XCTAssertEqual(item.keyEquivalent, key, title)
            XCTAssertEqual(item.keyEquivalentModifierMask, modifiers, title)
        }
    }
}
