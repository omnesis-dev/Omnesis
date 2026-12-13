// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import OmnesisDesktop
import XCTest

private struct ActionFailure: LocalizedError {
    var errorDescription: String? { "The library could not start collecting." }
}

@MainActor
final class DesktopActionRunnerTests: XCTestCase {
    func testRepeatClicksWhileWorkingAreIgnoredAndSuccessSettlesBackToIdle() async throws {
        let runner = DesktopActionRunner(confirmation: .milliseconds(50))
        var calls = 0
        var release: CheckedContinuation<Void, Never>?
        XCTAssertTrue(runner.run("notes") {
            calls += 1
            await withCheckedContinuation { release = $0 }
        })
        await Task.yield()
        XCTAssertEqual(runner.phase("notes"), .working)
        XCTAssertFalse(runner.run("notes") { calls += 1 })
        XCTAssertFalse(runner.run("notes") { calls += 1 })
        XCTAssertTrue(runner.run("health") {}, "Another key runs independently")

        release?.resume()
        try await waitFor { runner.phase("notes") == .done }
        XCTAssertEqual(calls, 1)
        try await waitFor { runner.phase("notes") == .idle }
    }

    func testFailureKeepsTheMessageUntilTheNextRun() async throws {
        let runner = DesktopActionRunner(confirmation: .milliseconds(10))
        runner.run { throw ActionFailure() }
        try await waitFor { runner.phase() != .working }
        XCTAssertEqual(runner.phase(), .failed("The library could not start collecting."))
        try await Task.sleep(for: .milliseconds(40))
        XCTAssertEqual(runner.phase(), .failed("The library could not start collecting."))

        runner.run {}
        try await waitFor { runner.phase() == .done }
    }

    func testCancellationReturnsToIdleWithoutAnError() async throws {
        let runner = DesktopActionRunner()
        runner.run { throw CancellationError() }
        try await waitFor { runner.phase() == .idle }
    }

    private func waitFor(_ condition: @MainActor () -> Bool) async throws {
        for _ in 0 ..< 200 {
            if condition() { return }
            try await Task.sleep(for: .milliseconds(5))
        }
        XCTFail("Condition never became true")
    }
}
