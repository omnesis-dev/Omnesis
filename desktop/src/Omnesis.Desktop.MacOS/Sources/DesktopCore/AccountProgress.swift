// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Where connecting an Omnesis account stands, from the runtime's `accountConnect` interaction.
/// The runtime moves it on by itself as the gateway sees each step done; the app only shows it.
public struct DesktopAccountProgress: Equatable, Sendable {
    public enum Intent: String, Sendable {
        case create, existing, find
    }

    public enum Stage: Equatable, Sendable {
        case starting
        /// The relay's check that a person is connecting, in the sign-in window.
        case verify(url: URL)
        /// The account page, in the sign-in window. `code` and `otherDeviceURL` sign in on another device.
        case signIn(url: URL, code: String?, otherDeviceURL: URL?)
        /// The library registering, getting its certificate and checking it can be reached.
        case secureAddress(step: String?)
        case linking
        case done(existingAccount: Bool)

        /// The page the browser shows for this stage, if any.
        public var browserURL: URL? {
            switch self {
            case .verify(let url), .signIn(let url, _, _): url
            default: nil
            }
        }

        fileprivate var rank: Int {
            switch self {
            case .starting: 0
            case .verify: 1
            case .signIn: 2
            case .secureAddress: 3
            case .linking: 4
            case .done: 5
            }
        }
    }

    public enum StepState: Equatable, Sendable {
        case done, current, upcoming
    }

    public struct Step: Equatable, Sendable, Identifiable {
        public let id: String
        public let title: String
        public let state: StepState
    }

    public let id: String
    public let intent: Intent
    public let role: String?
    public let stage: Stage
    /// Whether this connection went through the person check, so it stays listed once passed.
    public let checkedPerson: Bool

    /// Reads an `accountConnect` interaction; anything malformed or not over HTTPS is refused.
    public init?(_ interaction: RuntimeInteraction, previous: DesktopAccountProgress? = nil) {
        guard interaction.kind == "accountConnect",
              case .string(let intentName)? = interaction.payload["intent"],
              let intent = Intent(rawValue: intentName),
              case .string(let stageName)? = interaction.payload["stage"] else { return nil }
        let payload = interaction.payload
        func string(_ key: String) -> String? {
            if case .string(let value)? = payload[key] { return value }
            return nil
        }
        func secureURL(_ key: String) -> URL? {
            guard let value = string(key), let url = URL(string: value), url.scheme == "https", url.user == nil,
                  url.password == nil, url.host?.isEmpty == false else { return nil }
            return url
        }
        let stage: Stage
        switch stageName {
        case "starting": stage = .starting
        case "verify":
            guard let url = secureURL("url") else { return nil }
            stage = .verify(url: url)
        case "signIn":
            guard let url = secureURL("url") else { return nil }
            let code = string("code").flatMap { $0.range(of: #"^[A-Z0-9-]{4,16}$"#, options: .regularExpression) == nil ? nil : $0 }
            stage = .signIn(url: url, code: code, otherDeviceURL: code == nil ? nil : secureURL("connectUrl"))
        case "secureAddress": stage = .secureAddress(step: string("step"))
        case "linking": stage = .linking
        case "done":
            if case .bool(let existing)? = payload["existingAccount"] { stage = .done(existingAccount: existing) }
            else { stage = .done(existingAccount: false) }
        default: return nil
        }
        id = interaction.id
        self.intent = intent
        role = interaction.role
        self.stage = stage
        let carried = previous?.id == interaction.id && previous?.checkedPerson == true
        if case .verify = stage { checkedPerson = true } else { checkedPerson = carried }
    }

    /// The steps of this connection in order, each done, current or still to come.
    public var steps: [Step] {
        var listed: [(id: String, title: String, rank: Int)] = []
        if checkedPerson { listed.append(("verify", "Confirm you’re a person", 1)) }
        let signIn = switch intent {
        case .create: "Create your Omnesis account"
        case .existing, .find: "Sign in to your Omnesis account"
        }
        listed.append(("signIn", signIn, 2))
        if intent != .find {
            listed.append(("secureAddress", "Set up this Mac’s secure address", 3))
            listed.append(("linking", "Link this Mac to your account", 4))
        }
        let current = stage.rank == 0 ? (listed.first?.rank ?? 0) : stage.rank
        return listed.map { item in
            Step(
                id: item.id,
                title: item.title,
                state: item.rank < current || stage.rank == 5 ? .done : item.rank == current ? .current : .upcoming
            )
        }
    }

    public var offersOtherDevice: Bool {
        if case .signIn(_, .some, .some) = stage { return true }
        return false
    }

    /// What is happening in the current step, in plain words.
    public var detail: String {
        switch stage {
        case .starting:
            "Getting sign-in ready…"
        case .verify:
            "A short check in the sign-in window confirms a person is connecting. Omnesis moves on by itself when it’s done."
        case .signIn where offersOtherDevice:
            "Continue on this Mac or use the code below on another device. Omnesis continues automatically when you’re done."
        case .signIn:
            switch intent {
            case .create:
                "Create your account in the sign-in window. Omnesis moves on by itself as soon as you’re done."
            case .existing, .find:
                "Sign in to your account in the sign-in window. Omnesis moves on by itself as soon as you’re done."
            }
        case .secureAddress(let step):
            switch step {
            case "certificate": "Getting the certificate that lets your devices verify this Mac. This can take a few minutes."
            case "tunnel": "Checking that your devices can reach this Mac…"
            default: "Registering this Mac with the Omnesis connection service…"
            }
        case .linking:
            "Linking this Mac to your account…"
        case .done(let existing):
            existing
                ? "You already had an Omnesis account, so this Mac is now linked to it. Your invitation wasn’t used."
                : "This Mac is linked to your Omnesis account and has its own secure address."
        }
    }

    /// Whether the person has something to do in the sign-in window now.
    public var waitsOnBrowser: Bool {
        stage.browserURL != nil
    }

    public var finished: Bool {
        if case .done = stage { return true }
        return false
    }
}
