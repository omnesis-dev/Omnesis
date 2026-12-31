// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

private typealias Gallery = DesktopGallerySources

/// Pictures of the whole window with how current a source is, and what the library answers when the person says
/// whether to go on waiting for a device.
@MainActor
final class DesktopGallerySourceCurrencyTests: XCTestCase {
    private static let day: TimeInterval = 86400
    private static let answered = "POST /admin/sources/steps:local/devices/old/waiting"

    // MARK: One device

    func testASourceKnownToBeComplete() async throws {
        let report = Gallery.report("notes:local", ago: 300, ["currency": Self.vouched(300)])
        try await photographNotes("currency-complete", report) { page in
            try await page.shows("Up to date")
            try await page.shows("Everything through ")
        }
    }

    func testASourceThatCanOnlyBeLookedAt() async throws {
        let report = Gallery.report("notes:local", ago: 300, ["currency": Self.looked(300)])
        try await photographNotes("currency-looked", report) { page in
            try await page.shows("Last looked ")
            try await page.shows("it can’t prove that nothing is missing")
            try await page.hides("Everything through")
        }
    }

    func testAStoppedSourceThatHoldsUpWatches() async throws {
        let report = Gallery.report("notes:local", ago: 3 * Self.day, [
            "currency": Self.looked(3 * Self.day, ["stopped": true]), "notices": [Self.stopped, Self.holding],
        ])
        try await photographNotes("currency-stopped", report) { page in
            try await page.shows("May be behind")
            try await page.shows("It has stopped reporting · Holding up 2 watches")
        }
        try await photographNotes("currency-stopped-notes", report) { page in
            try await page.press("source-health-details-notes:local")
            try await page.shows("“Invoice from Stellar Sound”")
        }
    }

    func testItemsWaitOnTheDeviceAndAPartWasNotRead() async throws {
        let report = Gallery.report("notes:local", ago: 300, [
            "currency": Self.vouched(2 * Self.day, ["checkedThrough": SourceRenderFixtures.stamp(300)]),
            "notices": [Self.unread, Self.queued],
        ])
        try await photographNotes("currency-gaps", report) { page in
            try await page.shows("Last looked ")
            try await page.shows("One part could not be read · 12 items are waiting on the device")
        }
        try await photographNotes("currency-gaps-notes", report) { page in
            try await page.press("source-health-details-notes:local")
            try await page.shows("The notebook “Garden plan”.")
        }
    }

    func testTheListNamesASourceThatStopped() async throws {
        try await Gallery.photograph("currency-list") {
            try await Gallery.library(
                kinds: [Gallery.mail(), Gallery.kind("notes", "Notes")],
                sources: [Gallery.source("mail:jamie", account: "jamie.lopez@example.com"), Gallery.source("notes:local")],
                reports: [
                    Gallery.report("mail:jamie", ago: 300, ["currency": Self.vouched(300)]),
                    Gallery.report("notes:local", ago: 3 * Self.day, [
                        "currency": Self.looked(3 * Self.day, ["stopped": true]), "notices": [Self.stopped, Self.holding],
                    ]),
                ],
                items: ["mail:jamie": 2130, "notes:local": 412]
            )
        } prepare: { page, _ in
            try await page.shows("May be behind")
            try await page.shows("Up to date")
        }
    }

    // MARK: Two phones, one of them quiet

    func testAQuietPhoneAsksWhetherToWait() async throws {
        try await photographPhones("currency-quiet", Self.quiet) { page, _ in
            try await Self.asks(page)
        }
    }

    func testAPhoneSetAside() async throws {
        try await photographPhones("currency-set-aside", Self.setAside) { page, _ in
            try await page.reveal(text: "Not waiting for this device")
            try await page.shows("Wait for it again")
            try await page.hides("Omnesis is not waiting for this device.")
        }
    }

    func testKeepWaiting() async throws {
        try await photographPhones("currency-kept", Self.quiet, then: Self.kept) { page, library in
            try await Self.asks(page)
            try await page.press("source-settings-keep-waiting-old")
            try await page.hides("Is this device still in use?")
            try await page.hides("Keep waiting")
            try await page.reveal(text: "Everything through ")
            XCTAssertEqual(Self.decisions(library), ["keep-waiting"])
        }
    }

    func testStopWaiting() async throws {
        try await photographPhones("currency-stopped-waiting", Self.quiet, then: Self.setAside) { page, library in
            try await Self.asks(page)
            try await page.press("source-settings-stop-waiting-old")
            try await page.hides("Is this device still in use?")
            try await page.reveal(text: "Not waiting for this device")
            try await page.shows("Wait for it again")
            XCTAssertEqual(Self.decisions(library), ["stop-waiting"])
        }
    }

    func testWaitAgain() async throws {
        try await photographPhones("currency-waited-again", Self.setAside, then: Self.kept) { page, library in
            try await page.reveal(text: "Not waiting for this device")
            try await page.press("source-settings-keep-waiting-old")
            try await page.hides("Not waiting for this device")
            try await page.hides("Wait for it again")
            XCTAssertEqual(Self.decisions(library), ["keep-waiting"])
        }
    }

    func testAnAnswerIsBeingSaved() async throws {
        try await photographPhones("currency-saving", Self.quiet, answer: .held) { page, _ in
            try await Self.asks(page)
            try await page.press("source-settings-stop-waiting-old")
            try await page.shows("Saving…")
            XCTAssertFalse(try page.enabled("source-settings-keep-waiting-old"), "Two answers cannot be given at once")
            XCTAssertFalse(try page.enabled("source-settings-stop-waiting-old"))
        }
    }

    func testAnAnswerThatWasNotSaved() async throws {
        try await photographPhones("currency-not-saved", Self.quiet, answer: Self.refusal) { page, library in
            try await Self.asks(page)
            try await page.press("source-settings-keep-waiting-old")
            try await page.shows("Your answer wasn’t saved. Try again.")
            try await page.waits(for: "both answers to be offered again") {
                try page.enabled("source-settings-keep-waiting-old") && page.enabled("source-settings-stop-waiting-old")
            }
            try await page.shows("Is this device still in use?")
            XCTAssertEqual(Self.decisions(library), ["keep-waiting"])
        }
    }

    func testAnAnswerIsGivenAgainAfterAFailure() async throws {
        try await photographPhones("currency-answered-again", Self.quiet, answer: Self.refusal) { page, library in
            try await Self.asks(page)
            try await page.press("source-settings-stop-waiting-old")
            try await page.shows("Your answer wasn’t saved. Try again.")
            library.answer([
                Self.answered: .json(#"{"ok":true}"#), "GET /admin/sync/status": Gallery.reply(["items": [Self.setAside]]),
            ], onceAsked: Self.answered)
            try await page.press("source-settings-stop-waiting-old")
            try await page.shows("Wait for it again")
            try await page.hides("Your answer wasn’t saved")
            XCTAssertEqual(Self.decisions(library), ["stop-waiting", "stop-waiting"])
        }
    }

    // MARK: What the library says

    private static let refusal = PortalFixture.Reply.status(500, #"{"error":"The answer could not be stored"}"#)

    private static func vouched(_ ago: TimeInterval, _ more: Gallery.Object = [:]) -> Gallery.Object {
        let stamp = SourceRenderFixtures.stamp(ago)
        return ["standard": "vouched", "checkedThrough": stamp, "vouchedThrough": stamp].merging(more) { $1 }
    }

    private static func looked(_ ago: TimeInterval, _ more: Gallery.Object = [:]) -> Gallery.Object {
        ["standard": "read", "checkedThrough": SourceRenderFixtures.stamp(ago)].merging(more) { $1 }
    }

    private static let stopped: Gallery.Object = [
        "kind": "stopped", "severity": "warning", "title": "It has stopped reporting",
        "detail": "Nothing has been read from it for much longer than is usual, so newer data may be missing.",
    ]
    private static let holding: Gallery.Object = [
        "kind": "holding-watches", "severity": "warning", "title": "Holding up 2 watches",
        "detail": "“Invoice from Stellar Sound” and “Marathon entry confirmed” have passed a deadline and wait to hear from "
            + "this source before deciding.",
    ]
    private static let unread: Gallery.Object = [
        "kind": "unread-parts", "severity": "warning", "title": "One part could not be read", "detail": "The notebook “Garden plan”.",
    ]
    private static let queued: Gallery.Object = [
        "kind": "waiting-to-send", "severity": "info", "title": "12 items are waiting on the device",
        "detail": "They are sent the next time it can reach the gateway.",
    ]
    private static let asking: Gallery.Object = [
        "kind": "quiet-device", "severity": "warning", "title": "Is this device still in use?",
        "detail": "It has sent nothing for two weeks. Omnesis still waits for it, so nothing that depends on this source can be "
            + "sure that everything has arrived.",
        "steps": [
            "Open Omnesis on the device to let it catch up.",
            "Or choose in Sources to stop waiting for it. Unpairing the device does the same.",
        ],
        "actions": ["keep-waiting", "stop-waiting"],
    ]
    private static let aside: Gallery.Object = [
        "kind": "set-aside", "severity": "info", "title": "Not waiting for this device",
        "detail": "It counts again as soon as it reports.", "actions": ["keep-waiting"],
    ]

    /// Steps from Jamie Lopez's phone, which reports, and an old one, last heard from 16 days ago.
    private static func steps(whole: Gallery.Object, old: Gallery.Object, notices: [Gallery.Object]) -> Gallery.Object {
        Gallery.report("steps:local", ago: 300, ["currency": whole, "unitName": "days", "members": [
            Gallery.report("steps:local", on: "phone", ["currency": vouched(300), "notices": [Gallery.Object]()]),
            Gallery.report("steps:local", on: "old", ago: 16 * day, ["currency": old, "notices": notices]),
        ]])
    }

    private static let late: Gallery.Object = ["stopped": true, "quiet": true]
    private static let quiet = steps(whole: vouched(16 * day, late), old: vouched(16 * day, late), notices: [asking])
    private static let kept = steps(
        whole: vouched(16 * day, ["stopped": true]), old: vouched(16 * day, ["stopped": true]), notices: [stopped]
    )
    private static let setAside = steps(whole: vouched(300), old: vouched(16 * day, ["setAside": true]), notices: [aside])

    /// What the library was told, in order.
    private static func decisions(_ library: DesktopGalleryLibrary) -> [String] {
        library.fixture.requests.compactMap { request in
            guard answered == "\(request.httpMethod ?? "GET") \(request.url?.path ?? "")", let body = request.httpBody else { return nil }
            return (try? JSONSerialization.jsonObject(with: body) as? [String: String])?["decision"]
        }
    }

    // MARK: The pages

    /// The question about the old phone, with both answers.
    private static func asks(_ page: DesktopGalleryPage) async throws {
        try await page.reveal(text: "Is this device still in use?")
        XCTAssertTrue(try page.enabled("source-settings-keep-waiting-old"))
        XCTAssertTrue(try page.enabled("source-settings-stop-waiting-old"))
    }

    private func photographNotes(
        _ state: String, _ report: Gallery.Object, prepare: @MainActor (DesktopGalleryPage) async throws -> Void
    ) async throws {
        try await Gallery.photograph(state) {
            try await Gallery.library(sources: [Gallery.source("notes:local")], reports: [report], items: ["notes:local": 412])
        } prepare: { page, library in
            try await Gallery.open("notes:local", in: library, page)
            try await page.shows("How current it is")
            try await prepare(page)
        }
    }

    /// The page of Steps. The library reports `next` once it was told whether to wait.
    private func photographPhones(
        _ state: String, _ report: Gallery.Object, then next: Gallery.Object? = nil,
        answer: PortalFixture.Reply = .json(#"{"ok":true}"#),
        prepare: @MainActor (DesktopGalleryPage, DesktopGalleryLibrary) async throws -> Void
    ) async throws {
        try await Gallery.photograph(state) {
            let library = try await Gallery.library(
                kinds: [Gallery.kind("steps", "Steps", on: [], ["pushBased": true])],
                sources: [Gallery.source("steps:local", on: ["phone", "old"], ["pushBased": true, "multiDeviceMode": "partitioned"])],
                reports: [report], items: ["steps:local": 214],
                devices: [
                    Gallery.device("local"), Gallery.device("phone", "Jamie’s iPhone", kind: "ios"),
                    Gallery.device("old", "Jamie’s old iPhone", kind: "ios", online: false),
                ],
                [Self.answered: answer]
            )
            if let next {
                library.answer(["GET /admin/sync/status": Gallery.reply(["items": [next]])], onceAsked: Self.answered)
            }
            return library
        } prepare: { page, library in
            try await Gallery.open("steps:local", in: library, page)
            try await page.shows("How current it is")
            try await prepare(page, library)
        }
    }
}
