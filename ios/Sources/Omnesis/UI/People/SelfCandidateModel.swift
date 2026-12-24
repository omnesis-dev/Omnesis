// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation

/// Offers the owner the address the gateway thinks is theirs. The offer is
/// extra to the People list, so a gateway that cannot make one shows nothing.
@available(iOS 17.0, macOS 14.0, *)
@MainActor
@Observable
final class SelfCandidateModel {
    private static let dismissedKey = "people.selfCandidate.dismissed"

    private(set) var candidate: SelfCandidate?
    private(set) var saving = false
    /// The address just recorded as the owner's, until the confirmation is closed.
    private(set) var savedEmail: String?
    private(set) var error: Error?

    private let defaults: UserDefaults

    init(
        candidate: SelfCandidate? = nil,
        savedEmail: String? = nil,
        error: Error? = nil,
        defaults: UserDefaults = .standard
    ) {
        self.candidate = candidate
        self.savedEmail = savedEmail
        self.error = error
        self.defaults = defaults
    }

    func load(_ fetch: () async throws -> SelfCandidate?) async {
        guard !saving else { return }
        let found = try? await fetch()
        guard !saving else { return }
        candidate = found.flatMap { $0.email.nilIfBlank == nil || isDismissed($0.email) ? nil : $0 }
    }

    /// Record the offered address as the owner's. True once the gateway accepted it.
    func accept(_ choose: (String) async throws -> Void) async -> Bool {
        guard let email = candidate?.email, !saving else { return false }
        saving = true
        error = nil
        defer { saving = false }
        do {
            try await choose(email)
            candidate = nil
            savedEmail = email
            return true
        } catch {
            self.error = error
            return false
        }
    }

    /// Refuse the offer for good, or close the confirmation.
    func dismiss() {
        if savedEmail == nil, let email = candidate?.email {
            defaults.set(dismissed + [email.lowercased()], forKey: Self.dismissedKey)
        }
        candidate = nil
        savedEmail = nil
        error = nil
    }

    private var dismissed: [String] {
        defaults.stringArray(forKey: Self.dismissedKey) ?? []
    }

    private func isDismissed(_ email: String) -> Bool {
        dismissed.contains(email.lowercased())
    }
}
