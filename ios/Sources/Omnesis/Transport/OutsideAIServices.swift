// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// AI services outside the computer that holds the library: whether any is
// chosen, and the one setting that lets them receive anything.

extension ModelsOverview {
    /// Whether any work is given to a service outside the gateway's computer,
    /// including work this app has no page for and a service that is unavailable now.
    var usesOutsideServices: Bool {
        inference.assignments.contains { role, assignment in
            guard assignmentDisplays[role]?.configured == true,
                  !["local", "disabled", "unresolved", "replay"].contains(assignment.kind),
                  assignment.onHost != true else { return false }
            guard assignment.onHost == nil, let key = assignment.backendKey,
                  let url = inference.backends[key]?.url else { return true }
            return !DecisionModelSetup.isLoopback(url)
        }
    }
}

extension AdminClient {
    /// `PATCH /admin/config` — let the chosen AI services outside the gateway's
    /// computer receive what their work needs, or stop them all at once.
    public func setOutsideAIServices(allowed: Bool) async throws {
        let body = ["inference": ["allowRemoteInference": allowed]]
        _ = try await dispatch(method: "PATCH", path: "/admin/config", body: encoder.encode(body))
    }
}
