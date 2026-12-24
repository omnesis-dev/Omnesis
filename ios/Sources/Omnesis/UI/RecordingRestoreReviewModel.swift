// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation

/// Whether automatic work on recordings from a restored backup waits for the
/// owner, and letting it go on.
///
/// The pause protects saved audio, so nothing is claimed that was not read:
/// after resuming, only a fresh read that says the pause is gone counts.
@available(iOS 17.0, macOS 14.0, *)
@MainActor
@Observable
final class RecordingRestoreReviewModel {
    static let shared = RecordingRestoreReviewModel()

    private(set) var review: RecordingRestoreReview?
    /// `review` is what the gateway answered last, not something read earlier.
    private(set) var verified = false
    private(set) var checking = false
    private(set) var resuming = false
    /// The pause ended while this page watched.
    private(set) var resumed = false
    private(set) var failure: String?
    /// The owner said they read these choices; another set of choices asks again.
    var acknowledged = false

    @ObservationIgnored private var generation = 0

    init() {}

    #if DEBUG
    init(preview review: RecordingRestoreReview?, acknowledged: Bool = false, resumed: Bool = false, failure: String? = nil) {
        self.review = review
        self.acknowledged = acknowledged
        self.resumed = resumed
        self.failure = failure
        verified = failure == nil
    }
    #endif

    /// Whether to tell the owner about it.
    var isPaused: Bool {
        review?.reviewRequired == true
    }

    var canResume: Bool {
        guard let review else { return false }
        return verified && isPaused && acknowledged && !review.needsModel && !resuming && !checking
    }

    /// Another gateway, or none: what was read belongs to the old one.
    func reset() {
        generation += 1
        review = nil
        verified = false
        checking = false
        resuming = false
        resumed = false
        failure = nil
        acknowledged = false
    }

    /// Reads the pause. A phone that may not ask, and a gateway without the
    /// check, answer nothing to show.
    func refresh(client: RecordingsClient?) async {
        guard let client, !resuming else { return }
        await read(client: client)
    }

    @discardableResult
    private func read(client: RecordingsClient) async -> RecordingRestoreReview? {
        generation += 1
        let current = generation
        checking = true
        defer { if generation == current { checking = false } }
        do {
            let next = try await client.restoreReview()
            guard generation == current else { return nil }
            if next.version != review?.version { acknowledged = false }
            review = next
            verified = true
            failure = nil
            return next
        } catch {
            guard generation == current, !(error is CancellationError) else { return nil }
            verified = false
            acknowledged = false
            switch error as? GatewayClient.Error {
            case .unauthorized?, .forbidden?, .notFound?: review = nil
            default:
                if isPaused || resumed {
                    failure = String(localized: "The current restore review could not be checked. Try again.")
                }
            }
            return nil
        }
    }

    func resume(client: RecordingsClient, stepUp: @escaping GatewayStepUp.Confirm) async {
        guard canResume, let version = review?.version else { return }
        resuming = true
        failure = nil
        acknowledged = false
        defer { resuming = false }
        var refusal: Error?
        do {
            try await client.resumeRestored(version: version, stepUp: stepUp)
        } catch {
            refusal = error
        }
        if (refusal as? GatewayStepUpError) == .cancelled { return }
        if await read(client: client)?.reviewRequired == false {
            resumed = true
            return
        }
        failure = if case .serverError(409, _)? = refusal as? GatewayClient.Error {
            String(localized: "Recording choices changed. Review the current choices and confirm again.")
        } else if let guidance = refusal.flatMap(subscriptionStepUpGuidance) {
            guidance
        } else {
            String(localized: """
            Resuming could not be confirmed. The restore pause has not been shown as removed. Check again before retrying.
            """)
        }
    }
}
