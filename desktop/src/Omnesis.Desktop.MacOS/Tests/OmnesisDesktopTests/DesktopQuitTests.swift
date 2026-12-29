// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
@testable import OmnesisDesktop
import XCTest

/// Quitting waits for the background shutdown, answers AppKit exactly once, and keeps the app open when it fails.
@MainActor
final class DesktopQuitTests: XCTestCase {
    private enum Failure: Error, LocalizedError {
        case shutdown
        var errorDescription: String? {
            "Fictional background service could not stop."
        }
    }

    private final class Shutdown {
        var calls = 0
        var replies: [Bool] = []
        private var waiters: [CheckedContinuation<Void, Error>] = []

        func run() async throws {
            calls += 1
            try await withCheckedThrowingContinuation { waiters.append($0) }
        }

        func finish(_ result: Result<Void, Error>) {
            let pending = waiters
            waiters.removeAll()
            for waiter in pending {
                waiter.resume(with: result)
            }
        }
    }

    private func delegate(_ shutdown: Shutdown) -> (DesktopApplicationDelegate, DesktopStore) {
        let delegate = DesktopApplicationDelegate()
        let store = DesktopStore.preview()
        delegate.configure(store: store, actions: .init(openMain: {}, openSettings: {}, quit: {}))
        delegate.prepareForTermination = { _ in try await shutdown.run() }
        delegate.replyToTermination = { _, terminate in shutdown.replies.append(terminate) }
        return (delegate, store)
    }

    private func settle(until condition: @MainActor () -> Bool) async throws {
        // Only a hang reaches this: a busy machine can hold the main actor for several seconds.
        let deadline = ContinuousClock.now + .seconds(60)
        while !condition() {
            guard ContinuousClock.now < deadline else { throw URLError(.timedOut) }
            try await Task.sleep(for: .milliseconds(10))
        }
    }

    func testInstallerCleanupFailureStillWaitsForRuntimeAndAllowsQuit() async throws {
        let shutdown = Shutdown()
        let (delegate, store) = delegate(shutdown)
        var attempted = false
        delegate.cleanUpInstaller = { _ in
            attempted = true
            throw DesktopUpdateInstaller.Failure.cleanupPending
        }
        XCTAssertEqual(delegate.applicationShouldTerminate(NSApp), .terminateLater)
        try await settle { shutdown.calls == 1 }
        XCTAssertTrue(attempted)
        XCTAssertTrue(shutdown.replies.isEmpty)
        shutdown.finish(.success(()))
        try await settle { !shutdown.replies.isEmpty }
        XCTAssertEqual(shutdown.replies, [true])
        XCTAssertNil(store.failure)
    }

    func testQuitWaitsForShutdownAndASecondQuitDoesNotStartAnother() async throws {
        let shutdown = Shutdown()
        let (delegate, _) = delegate(shutdown)
        XCTAssertEqual(delegate.applicationShouldTerminate(NSApp), .terminateLater)
        try await settle { shutdown.calls == 1 }
        XCTAssertEqual(delegate.applicationShouldTerminate(NSApp), .terminateLater, "A second Quit joins the first")
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(shutdown.calls, 1)
        XCTAssertTrue(shutdown.replies.isEmpty, "Nothing is answered before the shutdown finishes")
        shutdown.finish(.success(()))
        try await settle { !shutdown.replies.isEmpty }
        XCTAssertEqual(shutdown.replies, [true])
    }

    func testAFailedShutdownKeepsTheAppOpenShowsWhyAndAllowsAnotherQuit() async throws {
        let shutdown = Shutdown()
        let (delegate, store) = delegate(shutdown)
        XCTAssertEqual(delegate.applicationShouldTerminate(NSApp), .terminateLater)
        try await settle { shutdown.calls == 1 }
        shutdown.finish(.failure(Failure.shutdown))
        try await settle { !shutdown.replies.isEmpty }
        XCTAssertEqual(shutdown.replies, [false])
        XCTAssertEqual(store.failure, "Fictional background service could not stop.")

        XCTAssertEqual(delegate.applicationShouldTerminate(NSApp), .terminateLater)
        try await settle { shutdown.calls == 2 }
        shutdown.finish(.success(()))
        try await settle { shutdown.replies.count == 2 }
        XCTAssertEqual(shutdown.replies, [false, true])
    }

    func testAQuitRefusedOnceClosesTheAppWhenAskedAgain() async throws {
        let shutdown = Shutdown()
        let (delegate, _) = delegate(shutdown)
        for call in 1 ... 2 {
            XCTAssertEqual(delegate.applicationShouldTerminate(NSApp), .terminateLater)
            try await settle { shutdown.calls == call }
            shutdown.finish(.failure(Failure.shutdown))
            try await settle { shutdown.replies.count == call }
        }
        XCTAssertEqual(shutdown.replies, [false, true], "The reason was shown once; a second quit is not refused for ever")
    }

    func testAShutdownThatNeverEndsQuitsAtItsLimitAndAnswersOnce() async throws {
        let shutdown = Shutdown()
        let (delegate, _) = delegate(shutdown)
        delegate.terminationAllowance = .milliseconds(20)
        XCTAssertEqual(delegate.applicationShouldTerminate(NSApp), .terminateLater)
        try await settle { !shutdown.replies.isEmpty }
        XCTAssertEqual(shutdown.replies, [true])
        shutdown.finish(.failure(Failure.shutdown))
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(shutdown.replies, [true])
    }

    func testQuitBeforeTheAppHasAStoreTerminatesAtOnce() {
        XCTAssertEqual(
            DesktopApplicationDelegate().applicationShouldTerminate(NSApp),
            .terminateNow,
            "Without a store there is nothing to stop"
        )
    }
}
