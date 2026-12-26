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
        let awake = observation?.staysAwakeOnPower == true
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

    /// How this Mac comes back after a restart, as Setup and the steps page say it.
    public struct RestartNote: Equatable, Sendable {
        public enum Kind: Equatable, Sendable { case ready, attention, note }
        public let kind: Kind
        public let title: String
        public let detail: String?
        /// Whether turning on automatic login in Users & Groups is something the person can do here.
        public let offersAutomaticLogin: Bool
        /// Whether it needs the person: only a desktop Mac kept as the library that could sign in by itself.
        public let needsPerson: Bool
    }

    public static let usersAndGroups = URL(string: "x-apple.systempreferences:com.apple.Users-Groups-Settings.extension")!

    /// Nil until the check has read how this Mac starts. A laptop gets one plain line: it sleeps and
    /// restarts with its owner nearby, so signing in is expected.
    public static func restart(for observation: DesktopMacServerPowerObservation?) -> RestartNote? {
        guard let observation, let restart = observation.restart else { return nil }
        if observation.laptop {
            return RestartNote(
                kind: .note, title: "After a restart, Omnesis opens when you sign in", detail: nil,
                offersAutomaticLogin: false, needsPerson: false
            )
        }
        switch restart {
        case .automatic:
            return RestartNote(
                kind: .ready, title: "After a restart, Omnesis starts by itself", detail: nil,
                offersAutomaticLogin: false, needsPerson: false
            )
        case .waitsForSignIn(fileVault: true):
            return RestartNote(
                kind: .attention,
                title: "After a restart, Omnesis waits until you sign in",
                detail: "FileVault is on, so this Mac asks for your password when it starts and can’t sign you in by itself. "
                    + "FileVault keeps your files safe if this Mac is lost or stolen. Keeping it on means your library stays "
                    + "offline after an update or a power cut until you sign in.",
                offersAutomaticLogin: false, needsPerson: false
            )
        case .waitsForSignIn(fileVault: false):
            return RestartNote(
                kind: .attention,
                title: "After a restart, Omnesis waits until you sign in",
                detail: "Automatic login is off for your account. Turn it on in Users & Groups so Omnesis starts after an "
                    + "update or a power cut. Anyone who can reach this Mac then gets into your account without a password.",
                offersAutomaticLogin: true, needsPerson: true
            )
        case .waitsForSignIn(fileVault: nil):
            return RestartNote(
                kind: .attention,
                title: "After a restart, Omnesis waits until you sign in",
                detail: "Automatic login is off for your account. With FileVault off, you can turn it on in Users & Groups "
                    + "so Omnesis starts after an update or a power cut.",
                offersAutomaticLogin: true, needsPerson: false
            )
        }
    }
}
