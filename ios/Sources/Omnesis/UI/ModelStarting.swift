// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Which capabilities have a model that was just chosen and is still loading. For its first
/// minute such a model counts as starting, not as unavailable. Mirrors the portal's
/// `model-starting.js`.
struct ModelStarting {
    /// How long a model just chosen may take to load before it counts as unavailable.
    static let window: TimeInterval = 60

    private var chosen: [String: Date] = [:]

    mutating func chosen(_ role: String, now: Date = Date()) {
        chosen[role] = now
    }

    mutating func cleared(_ role: String) {
        chosen[role] = nil
    }

    func roles(in overview: ModelsOverview, now: Date = Date()) -> Set<String> {
        Set(chosen.filter { role, since in
            let assignment = overview.inference.assignments[role]
            return now < since.addingTimeInterval(Self.window)
                // A choice that leads to no model is broken, not loading.
                && assignment?.kind != "unresolved"
                && ModelManagement.state(assignment) == .warn
        }.keys)
    }
}

/// What a change saved on the Decision model's sheet did to that model.
enum DecisionModelChange {
    case chosen
    case cleared
    /// Another provider changed; the model in use did not.
    case kept
}
