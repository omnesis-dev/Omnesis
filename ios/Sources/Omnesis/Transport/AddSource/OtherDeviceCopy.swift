// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The words of a device that has to be connected before its sources can be
/// collected: one to pair again, or one Omnesis does not know yet.
extension AddSourceCopy {
    static func reconnect(_ device: String) -> String {
        String(format: NSLocalizedString("Reconnect %@", comment: ""), device)
    }

    static func reconnectBody(_ sources: String) -> String {
        String(format: NSLocalizedString("Omnesis can’t collect %@ there until you do.", comment: ""), sources)
    }

    static var reconnectDevice: String {
        NSLocalizedString("Reconnect", comment: "")
    }

    static var needsReconnecting: String {
        NSLocalizedString("Needs reconnecting", comment: "")
    }

    static var elsewhereTitle: String {
        NSLocalizedString("Looking for something else?", comment: "")
    }

    static var elsewhereBody: String {
        NSLocalizedString(
            "Some sources are only on a Mac, an iPhone or an Android phone. Connect one, and what it can collect appears here.",
            comment: ""
        )
    }
}
