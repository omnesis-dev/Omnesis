// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
// TEMPORARY ordering proof: each helper is preempted for 200 ms before it registers its waiter.

import AppKit
@testable import OmnesisDesktop
import XCTest

@MainActor
final class ProofOldHelperQuitTests: XCTestCase {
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
            try? await Task.sleep(for: .milliseconds(200)) // forced: preempted before the waiter is registered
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

}

@MainActor
final class ProofNewHelperQuitTests: XCTestCase {
    private enum Failure: Error, LocalizedError {
        case shutdown
        var errorDescription: String? {
            "Fictional background service could not stop."
        }
    }

    /// A shutdown the test ends by hand. It is main-actor isolated like the delegate, so `run()`
    /// never executes on a background thread, and `calls` counts only shutdowns already waiting:
    /// once a test sees `calls == n`, `finish` is certain to reach the n-th one.
    @MainActor
    private final class Shutdown {
        private(set) var calls = 0
        var replies: [Bool] = []
        private var waiters: [CheckedContinuation<Void, Error>] = []

        func run() async throws {
            try? await Task.sleep(for: .milliseconds(200)) // forced: preempted before the waiter is registered
            try await withCheckedThrowingContinuation {
                waiters.append($0)
                calls += 1
            }
        }

        func finish(_ result: Result<Void, Error>, file: StaticString = #filePath, line: UInt = #line) {
            let pending = waiters
            waiters.removeAll()
            XCTAssertFalse(pending.isEmpty, "No shutdown was waiting to be finished", file: file, line: line)
            for waiter in pending {
                waiter.resume(with: result)
            }
        }
    }

    private func delegate(_ shutdown: Shutdown) -> (DesktopApplicationDelegate, DesktopStore) {
        let delegate = DesktopApplicationDelegate()
        let store = DesktopStore.preview()
        delegate.configure(store: store, actions: .init(openMain: {}, openSettings: {}, quit: {}))
        // Only the test's own shutdown decides the answer: no real installer cleanup runs, and the
        // time limit is out of reach unless a test sets its own.
        delegate.cleanUpInstaller = { _ in }
        delegate.terminationAllowance = .seconds(3600)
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

}
