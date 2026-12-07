// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import OmnesisDesktop
import XCTest

@MainActor
final class DesktopStatusMenuModelTests: XCTestCase {
    private let ready = DesktopLibraryStatus(kind: .ready, label: "Ready")

    private func model(_ change: (inout DesktopStatusMenuModel.Facts) -> Void = { _ in }) -> DesktopStatusMenuModel {
        var facts = DesktopStatusMenuModel.Facts(library: ready, libraryOpen: true, localSources: 2)
        change(&facts)
        return DesktopStatusMenuModel(facts)
    }

    func testAHealthyLibrarySaysUpToDateWithItsItemCount() {
        let quiet = model()
        XCTAssertEqual(quiet.status, "Up to date")
        XCTAssertNil(quiet.statusTarget, "A calm status is information only")
        XCTAssertFalse(quiet.needsYou)
        XCTAssertTrue(quiet.canSync)
        XCTAssertEqual(model { $0.itemCount = 12400 }.status, "Up to date · \(12400.formatted()) items")
        XCTAssertEqual(model { $0.itemCount = 1 }.status, "Up to date · 1 item")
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
        XCTAssertEqual(model { $0.home = false }.quitNote, "Collecting keeps running after you quit.")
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
}
