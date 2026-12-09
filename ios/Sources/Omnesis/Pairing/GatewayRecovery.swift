// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Wording for the one way back to a gateway this phone can no longer reach,
/// offered from the address row and from a failing connection row in Settings.
///
/// A pairing verified by the system's certificate checks never moves to another
/// origin by editing: a valid certificate for a new name proves only that name,
/// not that it is the gateway this phone was paired with, so the device token
/// stays away from it until a new pairing code authorizes it
/// (`PairingService.updateGatewayURL`). A pinned pairing keeps its pin, so its
/// address can be edited and the pin still decides whether the phone talks to it.
struct GatewayRecoveryCopy: Equatable {
    static let title = "Gateway address changed?"

    /// What re-pairing keeps and drops. Uploads still queued are scoped to the
    /// old pairing and discarded (`AppStore.beginRepair()`); a source's read
    /// position lives on the gateway and moves only when an upload lands
    /// (`CursorStore`), so the same gateway reads that data from the phone
    /// again. Phone settings stay with the device the gateway gives back
    /// (`AppStore.claimLocalSources(for:)`).
    static let keepsData = "Uploads still waiting on this phone are discarded. If you pair with the same gateway,"
        + " this phone keeps its settings and reads Apple Health again from where the gateway last received it."

    let message: String
    /// Whether the dialog offers the inline address editor alongside pairing again.
    let offersAddressEdit: Bool

    init(tlsMode: PairingTlsMode) {
        if tlsMode == .system {
            message = "This pairing is protected by your gateway's HTTPS certificate, so Omnesis won't send this"
                + " phone's credentials to a different address on its own. To use a new address, open your"
                + " gateway's portal at that address, create a pairing code and scan it here.\n\n" + Self.keepsData
            offersAddressEdit = false
        } else {
            message = "If only the address changed, edit it and this phone keeps its pairing. If the gateway was"
                + " reinstalled or its certificate changed, re-pair with a new code.\n\n" + Self.keepsData
            offersAddressEdit = true
        }
    }

    /// Body of the "Re-pair with gateway?" confirmation.
    static let repairMessage = "This phone stops using its current pairing and opens the scanner. Data already"
        + " on your gateway is untouched.\n\n" + keepsData
}

/// The confirmation shown once a pairing made from "Re-pair" lands on home.
/// It comes from the pairing result itself, so nothing that happens afterwards
/// (a model that does not answer, a source still catching up) can hide that
/// the phone is connected.
struct ReconnectConfirmation: Equatable, Identifiable {
    let id = UUID()
    let gatewayName: String
    let address: String

    var title: String {
        "Connected to \(gatewayName)"
    }

    /// A confirmation for a pairing that replaced one from "Re-pair", and
    /// none for a first pairing, whose phone setup opens on its own
    /// "You're connected" page.
    static func after(pairing: Pairing, wasRepairing: Bool) -> ReconnectConfirmation? {
        guard wasRepairing else { return nil }
        return ReconnectConfirmation(gatewayName: pairing.gatewayName, address: pairing.url.absoluteString)
    }

    /// Shown on home only, and not while phone setup is deciding whether to
    /// open: when it opens, its own "You're connected" page confirms instead.
    static func visible(
        _ confirmation: ReconnectConfirmation?,
        on screen: RootScreen,
        setupGateActive: Bool
    )
        -> ReconnectConfirmation? {
        screen == .home && !setupGateActive ? confirmation : nil
    }

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.gatewayName == rhs.gatewayName && lhs.address == rhs.address
    }
}
