// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
import XCTest

@MainActor
final class BackgroundAdmissionTests: XCTestCase {
    private final class Exit {
        var continuation: CheckedContinuation<Void, Never>?
        var opened = false
        var exited = false
        func wait() async {
            if !opened { await withCheckedContinuation { continuation = $0 } }
            exited = true
        }

        func open() {
            opened = true
            continuation?.resume()
            continuation = nil
        }
    }

    func testRefusedShutdownReopensOnlyAfterTheBlockedDrainPhysicallyFinishes() async {
        let admission = DesktopBackgroundAdmission()
        let exit = Exit()
        let drain = DesktopBackgroundDrain { await exit.wait()
            return true
        }
        admission.freeze(.shutdown)
        let shutdown = await drain.join(until: ContinuousClock.now.advanced(by: .milliseconds(5)))
        XCTAssertEqual(shutdown, .blocked)
        XCTAssertFalse(admission.isOpen)

        let reopening = Task { await admission.reopen(after: admission.generation) { _ = await drain.settled() } }
        for _ in 0 ..< 10 {
            await Task.yield()
        }
        XCTAssertFalse(admission.isOpen, "admission stays closed while the stopped daemon is still exiting")
        exit.open()
        let reopened = await reopening.value
        XCTAssertTrue(reopened)
        XCTAssertTrue(exit.exited)
        XCTAssertTrue(admission.isOpen)
    }

    func testUnprovenDrainStillReopensOnceItHasPhysicallyFinished() async {
        let admission = DesktopBackgroundAdmission()
        let drain = DesktopBackgroundDrain { false }
        admission.freeze(.shutdown)
        let proven = await drain.settled()
        XCTAssertFalse(proven)
        let reopened = await admission.reopen(after: admission.generation) { _ = await drain.settled() }
        XCTAssertTrue(reopened)
        XCTAssertTrue(admission.isOpen)
    }

    func testPermanentFreezeNeverReopens() async {
        let admission = DesktopBackgroundAdmission()
        admission.freeze(.permanent)
        admission.freeze(.shutdown)
        let reopened = await admission.reopen(after: admission.generation) {}
        XCTAssertFalse(reopened)
        XCTAssertFalse(admission.isOpen)
    }

    func testFreezeDuringTheWaitKeepsAdmissionClosed() async {
        let admission = DesktopBackgroundAdmission()
        admission.freeze(.shutdown)
        let planned = admission.generation
        let reopened = await admission.reopen(after: planned) { admission.freeze(.shutdown) }
        XCTAssertFalse(reopened)
        XCTAssertFalse(admission.isOpen)

        admission.freeze(.shutdown)
        let retirement = await admission.reopen(after: admission.generation) { admission.freeze(.permanent) }
        XCTAssertFalse(retirement)
        XCTAssertFalse(admission.isOpen)
    }

    func testOpenAdmissionHasNothingToReopen() async {
        let admission = DesktopBackgroundAdmission()
        let reopened = await admission.reopen(after: admission.generation) {}
        XCTAssertFalse(reopened)
        XCTAssertTrue(admission.isOpen)
    }
}
