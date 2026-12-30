// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

/// Pictures of the whole window while Omnesis is removed from this Mac, and while this Mac has to reconnect.
@MainActor
final class DesktopGalleryRemovalTests: XCTestCase {
    private typealias Service = DesktopGalleryService

    private static func plan(_ mode: String) -> Service.Answer {
        let keeps = mode == "keep-data"
        return .result(#"""
        {"available":true,"mode":"\#(mode)","confirmationId":"\#(DesktopGallerySettingsTests
            .confirmation)","summary":"Omnesis stops on this Mac.",
         "dataKept":\#(keeps),"keyKept":\#(keeps)}
        """#)
    }

    private func photograph(
        _ name: String, _ answers: [String: Service.Answer] = [:], joined: Bool = false,
        prepare: @MainActor (DesktopGalleryPage) async throws -> Void
    ) async throws {
        try await DesktopGallery.photograph("gallery-lifecycle-removal" + name) {
            let service = try await Service(answers)
            let library = try await DesktopGalleryLibrary(mode: joined ? "joined" : "home", bridge: service.bridge)
            if joined { library.kept(on: "Studio") }
            library.store.presentRemoval = true
            return library.settings(service: service)
        } prepare: { page in
            try await page.shows(id: "removal-confirm")
            try await prepare(page)
        }
    }

    func testChoosing() async throws {
        try await photograph("") { try await $0.shows("This Mac keeps your library") }
        try await photograph("-joined", joined: true) { try await $0.shows("Your library stays on the other computer.") }
        for asks in [false, true] {
            try await photograph(asks ? "-question" : "-erase", ["removePreview": Self.plan("erase-data")]) { page in
                try await page.press("remove-erase-data")
                try await page.shows("Only a backup can bring it back.")
                guard asks else { return }
                try await page.press("removal-confirm")
                try await page.shows("Erase your library and remove Omnesis?")
            }
        }
    }

    func testAPlanForSomethingElse() async throws {
        try await photograph("-not-prepared", ["removePreview": Self.plan("erase-data")]) { page in
            try await page.press("removal-confirm")
            try await page.shows("Omnesis couldn’t prepare the removal. Try again.")
        }
    }

    func testAfterRemoval() async throws {
        let finished = #"{"status":"retired","data":"erased","keyring":"cleared"}"#
        let pending = #"{"status":"key-cleanup-pending","data":"erased","keyring":"pending"}"#
        for (name, phase, outcome, text) in [
            ("-key-pending", "cleaning-key", pending, "One removal step needs attention"), (
                "-done",
                "complete",
                finished,
                "Ready to remove the app"
            ),
        ] {
            let retired = #"{"phase":"waiting","mode":"home","retired":true,"retirement":{"mode":"erase-data","phase":"\#(phase)"}}"#
            try await photograph(name, [
                "removePreview": Self.plan("erase-data"), "remove": .state(retired, result: outcome),
            ]) { page in
                try await page.press("remove-erase-data")
                try await page.press("removal-confirm")
                try await page.press(titled: "Erase and Remove")
                try await page.shows(text)
            }
        }
    }

    // MARK: A Mac that has to reconnect

    func testReconnecting() async throws {
        let repair = #"""
        {"phase":"error","mode":"joined","pairingRepairRequired":true,"message":"Sign in again to reconnect this Mac to your library."}
        """#
        try await DesktopGallery.photograph("gallery-lifecycle-sign-in-again") {
            try DesktopGalleryBackground.scene(repair, setUp: true)
        } prepare: { try await $0.shows(id: "pairing-repair-sign-in") }
        try await DesktopGallery.photograph("gallery-lifecycle-background-lost") {
            let background = try DesktopGalleryBackground(repair, setUp: true)
            background.store.failure = "Omnesis lost its background connection. Your library stays on disk."
            return background.scene
        } prepare: { try await $0.shows("Omnesis lost its background connection.") }
        try await DesktopGallery.photograph("gallery-lifecycle-not-reached") {
            try DesktopGalleryBackground.scene(
                #"{"phase":"error","mode":"joined","message":"Your library could not be reached. Try again."}"#, setUp: true
            )
        } prepare: { try await $0.shows("Your library could not be reached.") }
    }
}
