// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

/// Pictures of the whole window with Settings › Storage in front.
@MainActor
final class DesktopGalleryStorageTests: XCTestCase {
    private static let source = "mail:maya"

    /// A month, as the library names it, so many months ago.
    private nonisolated static func month(_ ago: Int) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        let now = Date()
        let middle = calendar.date(from: DateComponents(
            year: calendar.component(.year, from: now), month: calendar.component(.month, from: now) - ago, day: 15
        ))
        return String(DesktopStorageSnapshot.cutoff(middle ?? now).prefix(7))
    }

    private static let roomy = #"""
    "pressure":{"state":"normal","reasons":[],"usageBytes":10000,
      "volumes":[{"totalBytes":4000000000000,"availableBytes":1000000000000}],
      "policy":{"maxDiskUsedPercent":95,"minFreeBytes":500000000}}
    """#

    nonisolated static func measured(
        pressure: String = roomy, limit: Int64? = nil, months keeps: Int? = nil, jobs: String = "", trims: String = ""
    )
        -> PortalFixture.Reply {
        .json(#"""
        {\#(pressure),"policy":{"maxBytes":\#(limit.map(String.init) ?? "null")},
         "logical":{"sources":[
           {"sourceId":"\#(source)","payloadBytes":4000,"months":[
             {"month":"\#(month(8))","payloadBytes":3000,"trimmableDocuments":3},
             {"month":"\#(month(0))","payloadBytes":1000,"trimmableDocuments":1}]},
           {"sourceId":"notes:local","payloadBytes":2000,"months":[]},
           {"sourceId":"calendar:maya","payloadBytes":1000,"months":[]},
           {"sourceId":"files:projects","payloadBytes":3000,"months":[]}]},
         "index":{"lexicalBytes":0,"sources":[]},
         "retention":[\#(keeps.map { #"{"sourceId":"\#(source)","maxAgeDays":\#($0)}"# } ?? "")],
         "cleanupJobs":[\#(jobs)],"trimJobs":[\#(trims)]}
        """#)
    }

    private func photograph(
        _ name: String, _ storage: PortalFixture.Reply = measured(), _ more: DesktopGalleryLibrary.Answers = [:],
        prepare: @MainActor (DesktopGalleryPage) async throws -> Void
    ) async throws {
        try await DesktopGallery.photograph("gallery-settings-storage" + (name.isEmpty ? "" : "-" + name)) {
            try await DesktopGalleryLibrary(["GET /admin/storage": storage].merging(more) { $1 }).settings(.storage)
        } prepare: { page in
            try await prepare(page)
        }
    }

    // MARK: What uses space

    func testRoom() async throws {
        try await photograph("") { page in
            try await page.shows("There’s room for new information")
            try await page.shows("What your library uses")
            try await page.shows(id: "storage-retention-" + Self.source)
        }
        try await photograph("low", Self.measured(
            pressure: #""pressure":{"state":"warning","reasons":["quota"],"usageBytes":19327352832}"#, limit: 21_474_836_480
        )) { try await $0.shows("Using 18 GiB of your 20 GiB limit.") }
        try await photograph("paused", Self.measured(
            pressure: #""pressure":{"state":"blocked","reasons":["quota"],"usageBytes":21474836480}"#, limit: 21_474_836_480
        )) { try await $0.shows("Collection is paused to protect storage") }
    }

    func testStorageThatCannotBeRead() async throws {
        try await photograph("unavailable", .status(503)) { try await $0.shows("Storage details aren’t up to date") }
    }

    func testStorageOnAnotherComputer() async throws {
        try await DesktopGallery.photograph("gallery-settings-storage-joined") {
            let library = try await DesktopGalleryLibrary(["GET /admin/storage": Self.measured()], mode: "joined")
            library.kept(on: "Studio")
            return library.settings(.storage)
        } prepare: { page in
            try await page.shows("There’s room for new information")
            try await page.shows("Remote library · Studio")
        }
    }

    func testRecordingsWaitForAReview() async throws {
        let review = #"""
        {"reviewRequired":true,"hasPendingChunks":false,"keepAudioDays":30,"transcriberAssignment":null,"speakers":"off",
         "version":"\#(String(repeating: "a", count: 64))"}
        """#
        try await DesktopGallery.photograph("gallery-lifecycle-recordings-paused") {
            try await DesktopGalleryLibrary([
                "GET /admin/storage": Self.measured(), "GET /admin/recordings/restore-review": .json(review),
            ]).settings(.storage)
        } prepare: { page in
            try await page.shows("Restored recordings are paused")
            try await page.shows("There’s room for new information")
        }
    }

    /// More sources than have a colour of their own, and space no source accounts for.
    func testWhatUsesTheSpace() async throws {
        let sizes = [
            "mail:maya": 9,
            "files:projects": 7,
            "notes:local": 5,
            "calendar:maya": 3,
            "reminders:local": 2,
            "contacts:local": 2,
            "books:local": 1,
        ].map {
            #"{"sourceId":"\#($0)","payloadBytes":\#($1)000000,"months":[]}"#
        }
        try await photograph("uses", .json(#"""
        {"pressure":{"state":"normal","usageBytes":36000000},"policy":{"maxBytes":null},"retention":[],"cleanupJobs":[],
         "logical":{"sources":[\#(sizes.joined(separator: ","))]},"index":{"lexicalBytes":0,"sources":[]}}
        """#)) { page in
            try await page.reveal(text: "Everything else")
            try await page.shows("Other sources")
        }
        try await photograph("uses-unmeasured", .json(
            #"{"pressure":{"state":"normal","usageBytes":36000000},"policy":{"maxBytes":null},"retention":[],"cleanupJobs":[]}"#
        )) { try await $0.reveal(text: "Not measured by source yet") }
    }

    // MARK: The size limit

    func testLimitingTheSize() async throws {
        for fails in [false, true] {
            try await photograph(fails ? "limit-failed" : "limit", Self.measured(), ["PATCH /admin/storage/policy": .status(500)]) { page in
                try await page.shows("There’s room for new information")
                try await page.press(titled: "Limit")
                try await page.type(fails ? "20" : "50", into: "storage-limit-size")
                try await page.waits(for: "a limit to save") { try page.enabled("storage-save-limit") }
                guard fails else { return }
                try await page.press("storage-save-limit")
                try await page.shows("Omnesis couldn’t save the limit. Try again.")
            }
        }
    }

    // MARK: How long history is kept

    private func choose(_ length: String, on page: DesktopGalleryPage) async throws {
        try await page.shows("There’s room for new information")
        try await page.choose(length, from: "storage-retention-" + Self.source)
        try await page.shows(id: "storage-review-retention")
    }

    func testAShorterHistory() async throws {
        for asks in [false, true] {
            try await photograph(asks ? "history-question" : "history") { page in
                try await self.choose("3 months", on: page)
                try await page.shows("Keep the last 90 days.")
                try await page.reveal(text: "Storage by month")
                guard asks else { return }
                try await page.press("storage-review-retention")
                try await page.shows("Omnesis removes what it saved from")
            }
        }
    }

    func testKeepingEverythingAgain() async throws {
        try await photograph("history-everything", Self.measured(months: 90)) { page in
            try await self.choose("Keep everything", on: page)
            try await page.shows("Keep everything still in the library.")
            try await page.reveal(text: "Storage by month")
        }
    }

    func testAHistoryRuleChangedElsewhere() async throws {
        try await photograph("history-changed", Self.measured(), [
            "PATCH /admin/storage/policy": Self.measured(limit: 21_474_836_480, months: 30),
        ]) { page in
            try await self.choose("3 months", on: page)
            // Any answer of the library brings its rules along: here the one to a new limit.
            try await page.press(titled: "Limit")
            try await page.type("20", into: "storage-limit-size")
            try await page.press("storage-save-limit")
            try await page.shows("This history limit changed elsewhere.")
            try await page.reveal(text: "This history limit changed elsewhere.")
        }
    }

    // MARK: Removing older history

    func testRemovingOlderHistory() async throws {
        try await photograph("cleanup-question") { page in
            try await page.shows("There’s room for new information")
            try await page.reveal("storage-review-cleanup")
            try await page.press("storage-review-cleanup")
            try await page.shows("Removes backups (the newest one stays)")
        }
        try await photograph("cleanup-running", Self.measured(jobs: Self.job("running", removed: 1))) { page in
            try await page.reveal(text: "1 removed, 0 kept for safety")
        }
        try await photograph("cleanup-stopped", Self.measured(jobs: Self.job("failed", removed: 1, pending: true))) { page in
            try await page.reveal(text: "Some items still have to go.")
            try await page.shows("Not finished")
        }
        try await photograph("cleanup-cancelled", Self.measured(jobs: Self.job("cancelled", removed: 1))) { page in
            try await page.reveal(text: "1 removed, 0 kept for safety")
            try await page.shows("Stopped")
        }
    }

    func testHistoryBeingRemovedByItsLimit() async throws {
        try await photograph("history-removing", Self.measured(
            months: 90, trims: #"{"sourceId":"\#(Self.source)","state":"running"}"#
        )) { page in
            try await page.reveal(text: "Removing older history…")
        }
    }

    private static func job(_ state: String, removed: Int, pending: Bool = false) -> String {
        #"{"id":"job-1","target":"backups","state":"\#(state)","removed":\#(removed),"protected":0,"hasPendingRemoval":\#(pending)}"#
    }
}
