// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Who may create an Omnesis account on the gateway's relay. Signing in to an account that
/// exists is never affected. `open` is also what an older gateway, or one whose relay has not
/// answered, looks like: no restriction is known.
public enum CloudRelaySignupAccess: Equatable, Sendable {
    case open, inviteOnly, closed

    /// Whether "Create an Omnesis account" is offered. Where an invite is needed, it is pasted first.
    public var offersCreate: Bool {
        self != .closed
    }
}

extension CloudRelayStatus {
    /// The gateway's `signup` field. Anything absent, malformed or unknown reads as `open`.
    public var signupAccess: CloudRelaySignupAccess {
        if signup?.closed == true { return .closed }
        if signup?.inviteOnly == true { return .inviteOnly }
        return .open
    }

    /// Who may create an account here, from this status and a create the gateway just refused
    /// (`refusal`, its error code). A refusal says more than a status read before it, and a
    /// connect that failed the same way says the same.
    public func signupAccess(refusal: String?) -> CloudRelaySignupAccess {
        let failed = connect?.state == "failed" ? connect?.error : nil
        if refusal == "signup-closed" || failed == "signup-closed" { return .closed }
        if CloudRelaySignup.createRefused(refusal) || CloudRelaySignup.createRefused(failed) {
            return signupAccess == .closed ? .closed : .inviteOnly
        }
        return signupAccess
    }

    /// Whether the screen offers the ways to connect: before any connect, and after one the
    /// relay refused because it would not create the account.
    public var choosingConnect: Bool {
        switch phase {
        case .notConnected: true
        case .failed: connect?.state == "failed" && CloudRelaySignup.createRefused(connect?.error)
        default: false
        }
    }
}

public enum CloudRelaySignup {
    /// Whether connecting failed because the relay would not create the account the person
    /// chose: it creates none for now (`signup-closed`), or the invite was missing or refused
    /// (`invite-…`). Either brings the choice back, as the portal does, rather than a failure.
    public static func createRefused(_ code: String?) -> Bool {
        guard let code else { return false }
        return code == "signup-closed" || code.hasPrefix("invite-")
    }

    /// The invite in what the person pasted: a whole invite link, its fragment, or the bare code.
    /// Nil when it can't be one. The relay checks the invite itself.
    public static func invite(in text: String) -> String? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let token = trimmed.split(separator: "#", omittingEmptySubsequences: false).last.map(String.init) ?? ""
        let shape = #/[A-Za-z0-9_-]{1,200}\.[A-Za-z0-9_-]{1,700}\.[A-Za-z0-9_-]{86}/#
        return token.count <= 1024 && token.wholeMatch(of: shape) != nil ? token : nil
    }

    /// Why the relay refused an invite.
    public static func inviteRefusal(_ code: String?) -> String? {
        switch code {
        case "signup-closed", nil: nil
        case "invite-used": String(localized: "That invite was already used to create an account. Ask for a new one.")
        case "invite-expired": String(localized: "That invite has expired. Ask whoever sent it for a new one.")
        case let code?: createRefused(code) ? String(localized: """
            That invite isn't valid. Check that you pasted the whole invite link.
            """) : nil
        }
    }

    /// The heading while no account can be created, so the one way in is signing in.
    public static var closedTitle: String {
        String(localized: "Do you already have an Omnesis account?")
    }

    /// Why only signing in is offered.
    public static func note(_ access: CloudRelaySignupAccess) -> String? {
        switch access {
        case .open:
            nil
        case .inviteOnly:
            String(localized: "Omnesis accounts are private and invite-only for now: creating one needs an invite link.")
        case .closed:
            String(localized: "Omnesis accounts are closed for now. Check omnesis.dev for news on when they'll reopen.")
        }
    }
}
