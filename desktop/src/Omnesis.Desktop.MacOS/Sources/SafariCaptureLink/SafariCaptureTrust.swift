// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The code signatures the two ends of the capture channel accept from each other: Apple-issued,
/// one Omnesis component's identifier, and the team that signed this copy of Omnesis.
public enum SafariCaptureTrust {
    public enum Component: String, CaseIterable, Sendable {
        /// The launchd agent that answers on the capture Mach service.
        case service = "dev.omnesis.desktop.capture"
        /// Omnesis's Safari extension.
        case safariExtension = "dev.omnesis.desktop.safari-extension"
        /// The Omnesis app.
        case application = "dev.omnesis.desktop"
        /// The background helper, which runs the library while no window is open.
        case backgroundHelper = "dev.omnesis.desktop.background"
    }

    /// A code requirement, in Security's language, that only `component` signed by `team` meets.
    public static func requirement(_ component: Component, team: String) -> String {
        "anchor apple generic and identifier \"\(component.rawValue)\" and certificate leaf[subject.OU] = \"\(team)\""
    }
}
