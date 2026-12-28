// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import DesktopCore
import XCTest

/// `NSApp.terminate` waits for an asynchronous delegate reply in a nested run loop, and the reply
/// is main-actor work. These tests prove where such a wait can and cannot see that work run.
@MainActor
final class ApplicationTerminationTests: XCTestCase {
    func testScheduledWorkCanWaitForMainActorWork() async {
        let finished = expectation(description: "scheduled work ran")
        DesktopApplicationTermination.schedule {
            XCTAssertTrue(Self.nestedLoopRunsMainActorWork(within: 5))
            finished.fulfill()
        }
        await fulfillment(of: [finished], timeout: 10)
    }

    /// The failure `schedule` avoids: inside a main-actor job, the nested loop never runs it.
    func testMainActorJobCannotWaitForMainActorWork() async {
        XCTAssertFalse(Self.nestedLoopRunsMainActorWork(within: 0.3))
    }

    private static func nestedLoopRunsMainActorWork(within seconds: TimeInterval) -> Bool {
        let flag = Flag()
        Task { @MainActor in flag.raised = true }
        let deadline = Date().addingTimeInterval(seconds)
        while !flag.raised, Date() < deadline {
            RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.02))
        }
        return flag.raised
    }
}

@MainActor
private final class Flag {
    var raised = false
}
