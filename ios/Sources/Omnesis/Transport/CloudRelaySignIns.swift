// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

extension CloudRelayPresentation {
    /// One sign-in on the account, as the screen lists it.
    public struct SignInRow: Equatable, Identifiable, Sendable {
        public let id: String
        public let name: String
        public let detail: String
        public let confirmed: Bool
    }

    public static func signIns(_ enrollment: CloudRelayStatus.DeviceEnrollment) -> [SignInRow] {
        let recorded = enrollment.trustedSignIns
        let confirmed = enrollment.confirmedSignIns
        func via(_ signIn: CloudRelaySignIn) -> String? {
            confirmed.first { $0.type == signIn.type && $0.id == signIn.id }.map { $0.via ?? "" }
        }
        let known = Set(recorded.map { "\($0.type):\($0.id)" })
        let rest = confirmed.filter { !known.contains("\($0.type):\($0.id)") }
        return (recorded + rest).map { signIn in
            let how = via(signIn)
            let added = (signIn.createdAt ?? signIn.addedAt ?? signIn.at)?.date
            return SignInRow(
                id: "\(signIn.type):\(signIn.id)",
                name: name(signIn),
                detail: [
                    how.map(confirmation) ?? String(localized:
                        "Not confirmed on this gateway yet: devices that sign in with it wait for your OK"),
                    added.map { String(localized: "added \($0.formatted(date: .abbreviated, time: .omitted))") },
                ].compactMap(\.self).joined(separator: " · "),
                confirmed: how != nil
            )
        }
    }

    /// Where a passkey still to be confirmed is confirmed, on a gateway with a page of its own.
    public static func passkeyPage(_ enrollment: CloudRelayStatus.DeviceEnrollment) -> URL? {
        let waiting = enrollment.trustedSignIns.contains { signIn in
            signIn.type == "passkey" && !enrollment.confirmedSignIns.contains { $0.type == signIn.type && $0.id == signIn.id }
        }
        guard waiting, let origin = enrollment.confirmOrigin.flatMap(URL.init(string:)), origin.scheme == "https" else { return nil }
        return origin.appending(path: "portal/settings/account")
    }

    /// The relay chooses a passkey's label, so it is quoted and can't pass for this screen's own words.
    private static func name(_ signIn: CloudRelaySignIn) -> String {
        switch signIn.type {
        case "apple": return String(localized: "Apple Account")
        case "passkey":
            let label = signIn.label?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            return label.isEmpty ? String(localized: "Passkey") : String(localized: "Passkey “\(label)”")
        default: return String(localized: "Google account")
        }
    }

    private static func confirmation(_ via: String) -> String {
        switch via {
        case "gateway-origin": String(localized: "Confirmed on this gateway")
        case "android-app": String(localized: "Confirmed in the Android app")
        case "native-apple-approval", "native-google-approval": String(localized: "Confirmed when you approved a device")
        case "admin-app-google": String(localized: "Confirmed from an Omnesis app")
        default: String(localized: "Confirmed")
        }
    }

    /// Why this gateway is on no account any more, when that happened elsewhere.
    public static func notice(_ status: CloudRelayStatus) -> String? {
        switch status.notice {
        case "account-deleted":
            String(localized:
                """
                Your Omnesis account was deleted, so this gateway is no longer linked to it and has no address \
                outside your home network. Devices already paired keep working at home. You can link this gateway \
                to another account.
                """)
        case "gateway-removed":
            String(localized:
                """
                This gateway was unlinked from your Omnesis account on the account page, so it has no address \
                outside your home network. Nothing on it was deleted, and devices already paired keep working at \
                home. Connect it again to reach it from anywhere.
                """)
        default: nil
        }
    }

    public static func existingAccount(inviteUnused: Bool) -> String {
        inviteUnused
            ? String(localized: "You already had an Omnesis account, so this gateway is now linked to it. Your invite wasn't used.")
            : String(localized: "You already had an Omnesis account, so this gateway is now linked to it.")
    }
}
