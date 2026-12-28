// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import OmnesisDesktop
import XCTest

@MainActor
final class DesktopStatusMenuModelTests: XCTestCase {
    private let ready = DesktopLibraryStatus(kind: .ready, label: "Ready")

    private func model(_ change: (inout DesktopStatusMenuModel.Facts) -> Void = { _ in }) -> DesktopStatusMenuModel {
        var facts = DesktopStatusMenuModel.Facts(library: ready, libraryOpen: true, sourceCount: 2, enabledCount: 2, synced: true, localSources: 2)
        change(&facts)
        return DesktopStatusMenuModel(facts)
    }

    func testAHealthyLibraryShowsItsLastSyncAndItemCount() {
        let quiet = model()
        XCTAssertEqual(quiet.status, "Last sync complete")
        XCTAssertNil(quiet.statusTarget, "A calm status is information only")
        XCTAssertFalse(quiet.needsYou)
        XCTAssertTrue(quiet.canSync)
        XCTAssertEqual(model { $0.itemCount = 12400 }.status, "Last sync complete · \(12400.formatted()) items")
        XCTAssertEqual(model { $0.itemCount = 1 }.status, "Last sync complete · 1 item")
    }

    func testWhatSyncOrPauseCouldNotDoShowsUntilTheNextChoice() {
        let problem = model { $0.problem = "Some sources couldn’t be paused" }
        XCTAssertEqual(problem.status, "Some sources couldn’t be paused")
        XCTAssertEqual(problem.statusTarget, .sources)
        XCTAssertTrue(problem.needsYou)
    }

    func testAPauseCountsWhatItCouldNotChange() async throws {
        struct Refused: Error {}
        let suite = "omnesis-pause-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { UserDefaults().removePersistentDomain(forName: suite) }
        let pause = DesktopCollectionPause(defaults: defaults)
        let sources = try JSONDecoder().decode([DesktopSource].self, from: Data(#"""
        [{"id":"one","type":"invented","accountId":"a","enabled":true,"deviceId":"local"},
         {"id":"two","type":"invented","accountId":"b","enabled":true,"deviceId":"local"}]
        """#.utf8))
        let failed = await pause.pause(installation: "i", sources: sources, collector: "local") { id, _ in
            if id == "two" { throw Refused() }
        }
        XCTAssertEqual(failed, 1)
        XCTAssertEqual(pause.paused["i"], ["one"])
    }

    func testUnavailableAndPendingMetadataNeverClaimSuccessfulSyncOrZeroSources() {
        let loading = model {
            $0.sourceCount = nil
            $0.enabledCount = nil
            $0.synced = false
        }
        XCTAssertEqual(loading.sourceSummary, "Checking sources…")
        XCTAssertFalse(loading.canSync)
        XCTAssertEqual(loading.status, "Library ready")
        let unavailable = model {
            $0.sourceCount = nil
            $0.enabledCount = nil
            $0.sourceMetadataFailed = true
        }
        XCTAssertEqual(unavailable.sourceSummary, "Source count unavailable")
        XCTAssertEqual(unavailable.statusTarget, .sources)
        XCTAssertTrue(unavailable.needsYou)
        let closed = model { $0.libraryOpen = false }
        XCTAssertNil(closed.sourceSummary)
        XCTAssertFalse(closed.canSync)
    }

    func testCollectingNamesTheSourceOrCountsThem() {
        XCTAssertEqual(model { $0.syncing = ["Mail"] }.status, "Syncing Mail…")
        XCTAssertEqual(model { $0.syncing = ["Mail", "Notes"] }.status, "Syncing 2 sources…")
        XCTAssertEqual(model { $0.syncing = ["Mail"] }.statusKind, .working)
    }

    func testWhatNeedsThePersonComesFirstAndMarksTheMenuBar() {
        let setup = model {
            $0.library = DesktopLibraryStatus(kind: .attention, label: "Needs you", needsPerson: true)
            $0.setupAttention = "Turn on Open at Login"
            $0.syncing = ["Mail"]
        }
        XCTAssertEqual(setup.status, "Needs you: Turn on Open at Login")
        XCTAssertEqual(setup.statusTarget, .setup)
        XCTAssertTrue(setup.needsYou)

        let source = model {
            $0.sourcesNeedingYou = ["Calendar"]
            $0.syncing = ["Mail"]
        }
        XCTAssertEqual(source.status, "Needs you: Calendar")
        XCTAssertEqual(source.statusTarget, .sources)
        XCTAssertTrue(source.needsYou)
        XCTAssertEqual(model { $0.sourcesNeedingYou = ["Calendar", "Mail"] }.status, "Needs you: 2 sources")
    }

    func testPausingThisMacIsOfferedOnlyWhenItCollectsAndSaysSoInTheStatus() {
        XCTAssertEqual(model().pauseTitle, "Pause Collecting on This Mac")
        let paused = model { $0.paused = true }
        XCTAssertEqual(paused.pauseTitle, "Resume Collecting on This Mac")
        XCTAssertEqual(paused.status, "Collecting paused on this Mac")
        XCTAssertFalse(paused.canSync, "Sync Now would do nothing while this Mac is paused")
        XCTAssertNil(model { $0.localSources = 0 }.pauseTitle)
    }

    func testAClosedLibraryOffersOnlyWhatStillWorks() {
        let connecting = model {
            $0.library = DesktopLibraryStatus(kind: .working, label: "Connecting…")
            $0.libraryOpen = false
            $0.sourcesNeedingYou = ["Calendar"]
        }
        XCTAssertEqual(connecting.status, "Connecting…")
        XCTAssertFalse(connecting.libraryOpen)
        XCTAssertFalse(connecting.canSync)
        XCTAssertNil(connecting.pauseTitle)
        XCTAssertFalse(connecting.needsYou)

        let stopped = model {
            $0.library = DesktopLibraryStatus(kind: .failed, label: "Not running")
            $0.libraryOpen = false
        }
        XCTAssertEqual(stopped.status, "Not running")
        XCTAssertTrue(stopped.needsYou)
    }

    func testQuitSaysWhatKeepsRunning() {
        XCTAssertEqual(model().quitNote, "Your library keeps running after you quit.")
        let joined = model {
            $0.home = false
            $0.hasEnabledLocalSources = true
        }
        XCTAssertEqual(joined.quitNote, "Collecting keeps running after you quit.")
        let paused = model {
            $0.home = false
            $0.paused = true
        }
        XCTAssertEqual(paused.quitNote, "Your library stays on the other computer.")
        let partial = model {
            $0.home = false
            $0.paused = true
            $0.hasEnabledLocalSources = true
        }
        XCTAssertEqual(partial.status, "Some sources paused on this Mac")
        XCTAssertEqual(partial.quitNote, joined.quitNote)
        XCTAssertEqual(model { $0.libraryOpen = false }.quitNote, "Quitting closes the app on this Mac.")
    }

    func testOnlySourcesThisMacAloneCollectsArePausable() throws {
        let sources = try JSONDecoder().decode([DesktopSource].self, from: Data("""
        [{"id":"notes","type":"apple-notes","accountId":"local","enabled":true,"deviceId":"mac"},
         {"id":"shared","type":"things","accountId":"local","enabled":true,"deviceId":"mac","members":["mac","studio"]},
         {"id":"elsewhere","type":"gmail","accountId":"maya@example.com","enabled":true,"deviceId":"studio"}]
        """.utf8))
        XCTAssertEqual(DesktopCollectionPause.local(sources, collector: "mac").map(\.id), ["notes"])
        XCTAssertTrue(DesktopCollectionPause.local(sources, collector: nil).isEmpty)
    }

    func testResumingTurnsBackOnOnlyWhatThePauseTurnedOff() throws {
        let defaults = try XCTUnwrap(UserDefaults(suiteName: "omnesis-pause-\(UUID().uuidString)"))
        let pause = DesktopCollectionPause(defaults: defaults)
        let sources = try JSONDecoder().decode([DesktopSource].self, from: Data("""
        [{"id":"notes","type":"apple-notes","accountId":"local","enabled":false,"deviceId":"mac"},
         {"id":"mine","type":"apple-reminders","accountId":"local","enabled":false,"deviceId":"mac"}]
        """.utf8))
        XCTAssertFalse(pause.isPaused(installation: "install-1", sources: sources))
        defaults.set(["install-1": ["notes"]], forKey: "dev.omnesis.desktop.pausedSources")
        let reloaded = DesktopCollectionPause(defaults: defaults)
        XCTAssertTrue(reloaded.isPaused(installation: "install-1", sources: sources))
        XCTAssertFalse(reloaded.isPaused(installation: "install-2", sources: sources))
    }

    private func pauseSources(_ json: String) throws -> [DesktopSource] {
        try JSONDecoder().decode([DesktopSource].self, from: Data(json.utf8))
    }

    private struct Refusal: Error {}

    func testPauseRecordsOnlyWhatPausedAndDropsWhatWasTurnedBackOn() async throws {
        let defaults = try XCTUnwrap(UserDefaults(suiteName: "omnesis-pause-\(UUID().uuidString)"))
        defaults.set(["install-1": ["earlier"]], forKey: "dev.omnesis.desktop.pausedSources")
        let pause = DesktopCollectionPause(defaults: defaults)
        let sources = try pauseSources("""
        [{"id":"notes","type":"apple-notes","accountId":"local","enabled":true,"deviceId":"mac"},
         {"id":"reminders","type":"apple-reminders","accountId":"local","enabled":true,"deviceId":"mac"},
         {"id":"earlier","type":"things","accountId":"local","enabled":true,"deviceId":"mac"}]
        """)
        var asked: [String] = []
        await pause.pause(installation: "install-1", sources: sources, collector: "mac") { id, _ in
            asked.append(id)
            if id == "reminders" { throw Refusal() }
        }
        XCTAssertEqual(asked, ["notes", "reminders", "earlier"])
        // "earlier" was on again, so it was paused afresh; "reminders" refused and is not the pause's.
        XCTAssertEqual(pause.paused["install-1"], ["earlier", "notes"])
        XCTAssertEqual(DesktopCollectionPause(defaults: defaults).paused["install-1"], ["earlier", "notes"])
    }

    func testAPauseInterruptedHalfwayIsStillFoundByResume() async throws {
        let defaults = try XCTUnwrap(UserDefaults(suiteName: "omnesis-pause-\(UUID().uuidString)"))
        let pause = DesktopCollectionPause(defaults: defaults)
        let sources = try pauseSources("""
        [{"id":"notes","type":"apple-notes","accountId":"local","enabled":true,"deviceId":"mac"},
         {"id":"reminders","type":"apple-reminders","accountId":"local","enabled":true,"deviceId":"mac"}]
        """)
        var recordedDuringFirstRequest: [String]?
        await pause.pause(installation: "install-1", sources: sources, collector: "mac") { _, _ in
            if recordedDuringFirstRequest == nil {
                recordedDuringFirstRequest = DesktopCollectionPause(defaults: defaults).paused["install-1"]
            }
            throw CancellationError()
        }
        // The intent is saved before any request, as a quit at that moment would leave it.
        XCTAssertEqual(recordedDuringFirstRequest, ["notes", "reminders"])
        XCTAssertEqual(DesktopCollectionPause(defaults: defaults).paused["install-1"], ["notes", "reminders"])
    }

    func testResumeKeepsWhatDidNotTurnBackOn() async throws {
        let defaults = try XCTUnwrap(UserDefaults(suiteName: "omnesis-pause-\(UUID().uuidString)"))
        defaults.set(["install-1": ["notes", "reminders"]], forKey: "dev.omnesis.desktop.pausedSources")
        let pause = DesktopCollectionPause(defaults: defaults)
        let sources = try pauseSources("""
        [{"id":"notes","type":"apple-notes","accountId":"local","enabled":false,"deviceId":"mac"},
         {"id":"reminders","type":"apple-reminders","accountId":"local","enabled":false,"deviceId":"mac"}]
        """)
        await pause.resume(installation: "install-1", sources: sources) { id, enabled in
            XCTAssertTrue(enabled)
            if id == "reminders" { throw Refusal() }
        }
        XCTAssertEqual(pause.paused["install-1"], ["reminders"])
        XCTAssertTrue(pause.isPaused(installation: "install-1", sources: sources))

        await pause.resume(installation: "install-1", sources: sources) { _, _ in }
        XCTAssertNil(pause.paused["install-1"])
    }
}
