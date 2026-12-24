// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation

/// The page-capture settings the gateway holds for all its paired browsers.
/// Each change is sent at once, and the policy shown is always the gateway's.
@available(iOS 17.0, *)
@MainActor
@Observable
final class WebCaptureEditor {
    private(set) var policy: WebCapturePolicy?
    private(set) var loadError: Error?
    private(set) var busy = false
    /// What the last change left to say.
    private(set) var note: String?
    private(set) var error: String?

    init(policy: WebCapturePolicy? = nil, note: String? = nil, error: String? = nil) {
        self.policy = policy
        self.note = note
        self.error = error
    }

    func load(_ client: AdminClient) async {
        do {
            policy = try await client.webCapturePolicy()
            loadError = nil
        } catch {
            if !Task.isCancelled { loadError = error }
        }
    }

    /// Pause for `length` seconds from now, or until resumed when nil.
    func pause(for length: TimeInterval?, now: Date = Date(), client: AdminClient) async {
        await change { try await (client.pauseWebCapture(until: length.map(now.addingTimeInterval)), nil) }
    }

    func resume(client: AdminClient) async {
        await change { try await (client.resumeWebCapture(), nil) }
    }

    /// Returns whether the gateway took the exclusion.
    @discardableResult
    func exclude(_ domain: String, purge: Bool, client: AdminClient) async -> Bool {
        await change {
            let result = try await client.excludeWebDomain(domain, purge: purge)
            let note = purge
                ? SourceAdminCopy.captureExcludedPurged(domain: domain, count: result.purged)
                : SourceAdminCopy.captureExcluded(domain)
            return (result.policy, note)
        }
    }

    func include(_ domain: String, client: AdminClient) async {
        await change { try await (client.includeWebDomain(domain), SourceAdminCopy.captureIncluded(domain)) }
    }

    func setScreenshots(_ enabled: Bool, client: AdminClient) async {
        await change { try await (client.setWebScreenshots(enabled), nil) }
    }

    @discardableResult
    private func change(_ send: @MainActor () async throws -> (WebCapturePolicy, String?)) async -> Bool {
        guard !busy else { return false }
        busy = true
        note = nil
        error = nil
        defer { busy = false }
        do {
            let (latest, said) = try await send()
            policy = latest
            note = said
            return true
        } catch {
            self.error = gatewayActionError(error)
            return false
        }
    }
}

extension WebCapturePolicy.Pause {
    /// When the pause ends; nil when only the owner ends it.
    var end: Date? {
        until.map { Date(timeIntervalSince1970: $0 / 1000) }
    }

    func inForce(at now: Date) -> Bool {
        end.map { $0 > now } ?? true
    }
}
