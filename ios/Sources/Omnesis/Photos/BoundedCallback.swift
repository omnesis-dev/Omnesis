// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Awaits a callback-style request that answers once, for at most `timeout`.
///
/// A PhotoKit image request allowed to download from iCloud has no deadline
/// of its own: one that never finishes would hold the sync page that asked
/// for it — and so the whole pass — forever. Past `timeout`, or when the
/// awaiting task is cancelled, the request is cancelled and `fallback` is
/// returned; whichever of the answer, the deadline and the cancellation comes
/// first wins, and the others do nothing.
enum BoundedCallback {
    /// `start` begins the request, hands its answer to the closure it is
    /// given, and returns how to cancel it.
    static func value<T: Sendable>(
        timeout: TimeInterval,
        fallback: T,
        start: (@escaping @Sendable (T) -> Void) -> @Sendable () -> Void
    ) async
        -> T {
        let box = OnceBox<T>()
        return await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                box.attach(continuation)
                let cancel = start { value in box.resolve(value) }
                box.setCancel(cancel)
                box.setTimer(Task {
                    try? await Task.sleep(nanoseconds: UInt64(max(0, timeout) * 1_000_000_000))
                    guard !Task.isCancelled else { return }
                    box.resolveCancelling(fallback)
                })
            }
        } onCancel: {
            box.resolveCancelling(fallback)
        }
    }
}

/// The single answer of one `BoundedCallback` wait.
private final class OnceBox<T: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<T, Never>?
    private var result: T?
    private var cancel: (@Sendable () -> Void)?
    private var cancelRequested = false
    private var timer: Task<Void, Never>?

    func attach(_ continuation: CheckedContinuation<T, Never>) {
        lock.lock()
        if let result {
            lock.unlock()
            continuation.resume(returning: result)
            return
        }
        self.continuation = continuation
        lock.unlock()
    }

    func setCancel(_ cancel: @escaping @Sendable () -> Void) {
        lock.lock()
        let runNow = cancelRequested
        if !runNow { self.cancel = cancel }
        lock.unlock()
        if runNow { cancel() }
    }

    func setTimer(_ timer: Task<Void, Never>) {
        lock.lock()
        let settled = result != nil
        if !settled { self.timer = timer }
        lock.unlock()
        if settled { timer.cancel() }
    }

    /// The request's own answer.
    func resolve(_ value: T) {
        settle(value, cancelling: false)
    }

    /// The deadline or a cancellation: cancel the request and answer
    /// `fallback`, unless it already answered.
    func resolveCancelling(_ fallback: T) {
        settle(fallback, cancelling: true)
    }

    /// The request is cancelled before the waiter resumes, so whoever sees
    /// `fallback` knows the request is no longer running.
    private func settle(_ value: T, cancelling: Bool) {
        lock.lock()
        guard result == nil else {
            lock.unlock()
            return
        }
        result = value
        let continuation = continuation
        let timer = timer
        let cancel = cancelling ? cancel : nil
        if cancelling, cancel == nil { cancelRequested = true }
        self.continuation = nil
        self.timer = nil
        lock.unlock()
        cancel?()
        timer?.cancel()
        continuation?.resume(returning: value)
    }
}
