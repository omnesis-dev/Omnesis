// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

/// Pictures of the whole window while a new version of Omnesis is offered, installed and finished.
@MainActor
final class DesktopGalleryUpdatesTests: XCTestCase {
    private typealias Service = DesktopGalleryService
    private static let installation = "desktop-0000000000000001"
    private static let held = #"{"phase":"waiting","mode":"home","pending":"update","installationId":"\#(installation)"}"#

    /// Where an update from 1.2.0 stands, as the service says it.
    private static func update(
        _ phase: String, message: String = "A new version.", token: Bool = true, current: String = "1.2.0", _ more: String = ""
    )
        -> String {
        let confirmation = token ? #","confirmationId":"\#(DesktopGallerySettingsTests.confirmation)""# : ""
        return #"{"kind":"desktopUpdate","phase":"\#(phase)","currentVersion":"\#(current)","targetVersion":"1.3.0","message":"\#(message)""# +
            confirmation + more + "}"
    }

    private static func schedule(_ store: DesktopStore) throws {
        let defaults = try XCTUnwrap(UserDefaults(suiteName: "dev.omnesis.gallery.updates." + UUID().uuidString))
        store.updateSchedule = DesktopUpdateSchedule(installation: installation, defaults: defaults)
    }

    private func photograph(
        _ name: String, _ open: @MainActor () async throws -> DesktopGallery.Scene,
        prepare: @MainActor (DesktopGalleryPage) async throws -> Void
    ) async throws {
        try await DesktopGallery.photograph("gallery-lifecycle-update-" + name, open: open, prepare: prepare)
    }

    // MARK: While the library is open

    func testTheNoticeOfANewVersion() async throws {
        try await photograph("notice") {
            let library = try await DesktopGalleryLibrary()
            try Self.schedule(library.store)
            library.store.update = try JSONDecoder().decode(DesktopUpdatePresentation.self, from: Data(Self.update("available").utf8))
            return library.at(.ask)
        } prepare: { try await $0.shows(id: "available-update") }
    }

    /// Settings › Updates of an open library.
    private func settings(
        _ name: String, _ answers: [String: Service.Answer], automatic: Bool = false,
        prepare: @MainActor (DesktopGalleryPage, Service) async throws -> Void
    ) async throws {
        var service: Service?
        try await photograph(name) {
            let open = try await Service(answers)
            service = open
            let scene = try await DesktopGalleryLibrary.scene(open, tab: .updates)
            if automatic { try Self.schedule(scene.store) }
            return scene
        } prepare: { try await prepare($0, XCTUnwrap(service)) }
    }

    func testSettings() async throws {
        let current = #"{"kind":"desktopUpdate","phase":"idle","currentVersion":"1.2.0","message":"Omnesis is up to date."}"#
        try await settings("none", ["updateStatus": .result(current)], automatic: true) { page, _ in
            try await page.shows("Omnesis is up to date.")
            try await page.shows(id: "update-check-automatically")
        }
        try await settings("available", ["updateStatus": .result(Self.update("available"))]) { page, _ in
            try await page.shows("Omnesis 1.3.0 is available")
        }
        try await settings("unavailable", ["updateStatus": .fails("The update service did not answer.")]) { page, _ in
            try await page.shows("Update status unavailable")
        }
        try await settings("verified", ["updateStatus": .result(Self.update("verified"))]) { page, _ in
            try await page.shows("Omnesis 1.3.0 is ready")
        }
        try await settings("installer", [
            "updateStatus": .result(Self.update("installer-opened", #","recovery":"snapshot""#)),
        ]) { page, _ in try await page.shows("Finish installing in Finder") }
        try await settings("finishing", [
            "updateStatus": .result(Self.update("installer-opened", token: false, current: "1.3.0")),
        ]) { page, _ in try await page.shows("Finishing the update") }
    }

    func testDownloading() async throws {
        try await settings("downloading", ["updateStatus": .result(Self.update("available"))]) { page, service in
            try await page.press("update-primary")
            try await page.waits(for: "the update to start") { try service.received("updateApply") }
            try service.asks(#"{"id":"p1","kind":"desktopUpdateProgress","stage":"download","bytes":5000000,"totalBytes":20000000}"#)
            try await page.shows("Downloading the new version")
            try await page.shows("5 MB of 20 MB")
            XCTAssertTrue(try page.enabled("update-cancel"))
        }
    }

    func testRemovingOlderFiles() async throws {
        let cleanup = #"""
        ,"codeCleanup":{"phase":"preview","confirmationId":"\#(DesktopGallerySettingsTests.confirmation)","reclaimableBytes":5000000,
         "removedBytes":0,"removedEpochs":0,"retainedEpochs":1}
        """#
        for asks in [false, true] {
            try await settings(asks ? "older-files-question" : "older-files", [
                "updateStatus": .result(Self.update("complete", token: false, cleanup)),
            ]) { page, _ in
                try await page.shows("Updated to 1.3.0")
                try await page.shows("5 MB of older app files can be removed")
                guard asks else { return }
                try await page.press(titled: "Remove…")
                try await page.shows("Remove older app files?")
            }
        }
    }

    // MARK: While an update holds the library

    private func whileHeld(
        _ name: String, _ answers: [String: Service.Answer], settings: Bool = false,
        prepare: @MainActor (DesktopGalleryPage) async throws -> Void
    ) async throws {
        try await photograph(name) {
            try await DesktopGalleryBackground.scene(Service(answers), Self.held, setUp: true) { store in
                if settings { store.openSettings("updates") }
            }
        } prepare: { page in
            if !settings { page.store.commandAutomatically("status") }
            try await prepare(page)
        }
    }

    private static let status = Service.Answer.result(held)

    func testSettingsWhileTheUpdateIsFinished() async throws {
        for (name, answer, text) in [
            ("by-hand", Self.update("candidate-started", #","recovery":"none""#), "Omnesis finishes once your library is ready."),
            (
                "finish-or-back",
                Self.update("candidate-started", #","recovery":"snapshot""#),
                "Omnesis finishes once your library is ready."
            ),
            ("waits", Self.update("candidate-started", token: false), "Omnesis finishes once your library is ready."),
            ("replaced", Self.update("application-replaced", token: false), "Finish updating Omnesis"),
        ] {
            try await whileHeld(name, [
                "updateStatus": .result(answer), "updateApplyCurrent": .fails("The installed app could not be checked."),
            ], settings: true) { page in
                try await page.shows(text)
            }
        }
        let failed = Self.update("recovery-required", #","recovery":"snapshot""#)
        for asks in [false, true] {
            try await whileHeld(asks ? "back-question" : "back", ["updateStatus": .result(failed)], settings: true) { page in
                try await page.shows("The update didn’t finish")
                guard asks else { return }
                try await page.press("update-primary")
                try await page.shows("Go back to Omnesis 1.2.0?")
            }
        }
    }

    func testTheWholeWindowWhileTheUpdateIsFinished() async throws {
        try await whileHeld("held", ["status": Self.status]) { try await $0.shows("Omnesis is finishing an update") }
        try await whileHeld("held-failed", ["status": Self.status, "updateStatus": .fails("The new version did not start.")]) { page in
            try await page.shows("The new version did not start.")
        }
        try await whileHeld("held-finishing", [
            "status": Self.status, "updateStatus": .result(Self.update("application-replaced", token: false)),
        ]) { page in
            try await page.shows("Finishing update…")
            page.store.updateProgress = DesktopUpdateProgress(["stage": .string("prepare")])
            try await page.shows("Preparing the update…")
        }
        let older = "The Omnesis in Applications is older than the version your library uses. " +
            "Install that version or a newer one to keep using your library."
        try await whileHeld("older", [
            "status": Self.status, "updateStatus": .result(Self.update("application-older", message: older, token: false)),
        ]) { try await $0.shows("This Omnesis is older than your library") }
    }

    func testTheNewVersionWaitsForARestart() async throws {
        try await photograph("restart") { try await DesktopGalleryLibrary().at(.ask) } prepare: { page in
            // This window is in use, so Omnesis does not restart by itself.
            page.store.reopenAsNewVersion(automatic: true)
            try await page.shows("Restart Omnesis to finish the update")
        }
    }
}
