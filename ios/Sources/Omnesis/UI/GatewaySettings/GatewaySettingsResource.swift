// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation

/// What one gateway settings screen has read, and the change it is making.
///
/// A read that began before a change is dropped when it answers after it, so a screen never goes
/// back to showing the state the change replaced.
@MainActor
@Observable
final class GatewaySettingsResource<Value: Sendable> {
    private(set) var value: Value?
    /// Why the last read failed. A value read before stays on screen beside it.
    private(set) var loadError: Error?
    /// Why the last change was not made.
    var failure: Error?
    /// The change under way.
    private(set) var busy: String?
    /// Previews show a fixed state and send nothing.
    let frozen: Bool
    @ObservationIgnored private var revision = 0

    init(value: Value? = nil, loadError: Error? = nil, failure: Error? = nil, busy: String? = nil, frozen: Bool = false) {
        self.value = value
        self.loadError = loadError
        self.failure = failure
        self.busy = busy
        self.frozen = frozen
    }

    func load(_ read: () async throws -> Value) async {
        guard !frozen, busy == nil else { return }
        let started = revision
        do {
            let next = try await read()
            guard started == revision, !Task.isCancelled else { return }
            value = next
            loadError = nil
        } catch is CancellationError {
            return
        } catch {
            guard started == revision, !Task.isCancelled, (error as? URLError)?.code != .cancelled else { return }
            loadError = error
        }
    }

    /// Makes one change at a time. The change returns the new state, or nil to keep what is shown.
    @discardableResult
    func perform(_ name: String, _ change: () async throws -> Value?) async -> Bool {
        guard !frozen, busy == nil else { return false }
        busy = name
        failure = nil
        revision += 1
        defer {
            busy = nil
            revision += 1
        }
        do {
            if let next = try await change() {
                value = next
                loadError = nil
            }
            return true
        } catch {
            failure = error
            return false
        }
    }

    func adopt(_ next: Value) {
        revision += 1
        value = next
        loadError = nil
    }
}
