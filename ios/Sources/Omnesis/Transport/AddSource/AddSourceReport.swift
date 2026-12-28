// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// What adding a source came to, one line for every source it touched.
struct AddSourceReport: Equatable {
    struct Line: Equatable, Identifiable {
        var title: String
        var detail: String?
        var isRefusal = false

        var id: String {
            "\(title) \(detail ?? "")"
        }
    }

    var lines: [Line] = []
    /// What the provider wanted said once the sign-in was through.
    var notices: [SignInRecord.Notice] = []
    var accessEndsAt: String?

    static func single(_ title: String, _ detail: String?) -> Self {
        Self(lines: [Line(title: title, detail: detail)])
    }

    /// `account` is the one that was signed in to.
    mutating func add(_ name: String, account: String? = nil) {
        lines.append(Line(
            title: AddSourceCopy.addedTitle(name),
            detail: account.map(AddSourceCopy.connectedAs) ?? AddSourceCopy.isReading
        ))
    }

    /// Signed in to an account that was there already.
    mutating func renew(_ name: String, account: String?) {
        lines.append(Line(title: AddSourceCopy.alreadyConnected(account ?? name), detail: AddSourceCopy.signInRenewed))
    }

    mutating func refuse(_ name: String, _ reason: String) {
        lines.append(Line(title: AddSourceCopy.refusedTitle(name), detail: reason, isRefusal: true))
    }

    mutating func join(_ name: String, by device: SourceOffer.Host, mode: String) {
        lines.append(Line(
            title: AddSourceCopy.joinedTitle(device.name, name),
            detail: AddSourceCopy.joinMeaning(mode, device: device.name)
        ))
    }
}

extension AddSourceCopy {
    /// What it means for a computer to collect a source beside others.
    static func joinMeaning(_ mode: String, device: String) -> String? {
        switch mode {
        case "handoff": joinHandoff(device)
        case "replicated": joinReplicated(device)
        case "partitioned": joinPartitioned(device)
        default: nil
        }
    }
}
