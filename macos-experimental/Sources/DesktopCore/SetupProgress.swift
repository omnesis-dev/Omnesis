// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Where preparing a library on this Mac stands, from the runtime's `setupProgress` interaction.
/// The runtime names the stage running now and every stage in order; the app only shows them.
public struct DesktopSetupProgress: Equatable, Sendable {
    public enum Mode: String, Sendable {
        case home, joined
    }

    public typealias StepState = DesktopAccountProgress.StepState

    public struct Step: Equatable, Sendable, Identifiable {
        public let id: String
        public let title: String
        /// What the running stage is doing, shown only while it runs.
        public let detail: String?
        public let state: StepState
    }

    public let id: String
    public let mode: Mode
    public let stages: [String]
    public let current: String

    static let known: Set<String> = ["install", "background", "start", "search"]

    /// Reads a `setupProgress` interaction; an unknown stage or a stage not in its own list is refused.
    public init?(_ interaction: RuntimeInteraction) {
        guard interaction.kind == "setupProgress",
              case .string(let modeName)? = interaction.payload["mode"], let mode = Mode(rawValue: modeName),
              case .string(let current)? = interaction.payload["step"],
              case .array(let listed)? = interaction.payload["steps"] else { return nil }
        var stages: [String] = []
        for value in listed {
            guard case .string(let stage) = value, Self.known.contains(stage), !stages.contains(stage) else { return nil }
            stages.append(stage)
        }
        guard stages.contains(current) else { return nil }
        id = interaction.id
        self.mode = mode
        self.stages = stages
        self.current = current
    }

    public var title: String {
        mode == .home ? "Setting up your library on this Mac" : "Setting up Omnesis on this Mac"
    }

    /// Every stage in order, each done, running now or still to come.
    public var steps: [Step] {
        let position = stages.firstIndex(of: current) ?? 0
        return stages.enumerated().map { index, stage in
            let state: StepState = index < position ? .done : index == position ? .current : .upcoming
            return Step(id: stage, title: title(of: stage), detail: state == .current ? detail(of: stage) : nil, state: state)
        }
    }

    private func title(of stage: String) -> String {
        switch stage {
        case "install": mode == .home ? "Create your library and its encryption key" : "Create this Mac’s encryption key"
        case "background": "Hand it to Omnesis’s background service"
        case "start": mode == .home ? "Start your library" : "Start Omnesis on this Mac"
        default: "Get search ready"
        }
    }

    private func detail(of stage: String) -> String {
        switch stage {
        case "install": "The key stays in this Mac’s Keychain. Your library is encrypted on disk."
        case "background":
            "The background service keeps your library running when this window is closed. It checks Omnesis’s files before it runs them, which takes a few seconds."
        case "start": mode == .home ? "Your library opens its database and gets ready for your devices." : "Omnesis gets ready to connect this Mac."
        default: "Omnesis checks whether it needs to download its search model."
        }
    }
}
