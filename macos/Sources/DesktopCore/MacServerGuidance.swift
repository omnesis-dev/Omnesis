// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

public enum DesktopMacServerGuidance {
    public static let appleGuide = URL(string: "https://support.apple.com/guide/mac-help/mchle41a6ccd/mac")!

    public static func desktopEnergyPane(macOSMajorVersion: Int) -> String {
        macOSMajorVersion >= 15 ? "Energy" : "Energy Saver"
    }

    /// One group of steps for a kind of Mac. A step is done when the last check showed it in place.
    public struct StepGroup: Equatable, Sendable {
        public enum Machine: Equatable, Sendable { case desktop, laptop }
        public let machine: Machine
        public let steps: [Step]
    }

    public struct Step: Equatable, Sendable {
        public let text: String
        public let done: Bool
    }

    /// The steps that keep this Mac's library available, following what the last check saw. A Mac the
    /// check could not identify gets both groups; a known Mac gets only its own, with steps already in
    /// place marked done.
    public static func steps(
        for observation: DesktopMacServerPowerObservation?,
        macOSMajorVersion: Int
    ) -> [StepGroup] {
        let known = observation.map { $0.status != .unavailable } ?? false
        let awake = observation?.status == .ready
        let laptop = StepGroup(machine: .laptop, steps: [
            Step(text: "Plug in its power adapter.", done: known && observation?.status != .onBattery),
            Step(text: "Open System Settings, then Battery, then Options.", done: awake),
            Step(text: "Turn on “Prevent automatic sleeping on power adapter when the display is off”.", done: awake),
            // A closed lid sleeps a MacBook whatever the setting says, unless an external display is connected.
            Step(text: "Keep the lid open. Closing it puts a MacBook to sleep unless an external display is connected.", done: false),
        ])
        var desktopSteps = [
            Step(
                text: "Open System Settings, then \(desktopEnergyPane(macOSMajorVersion: macOSMajorVersion)).",
                done: awake && observation?.autoRestart != false
            ),
            Step(text: "Turn on “Prevent automatic sleeping when the display is off”.", done: awake),
        ]
        if !known || observation?.autoRestart != nil {
            desktopSteps.append(Step(
                text: "Turn on “Start up automatically after a power failure”.",
                done: observation?.autoRestart == true
            ))
        }
        let desktop = StepGroup(machine: .desktop, steps: desktopSteps)
        guard known, let observation else { return [desktop, laptop] }
        return [observation.laptop ? laptop : desktop]
    }
}
