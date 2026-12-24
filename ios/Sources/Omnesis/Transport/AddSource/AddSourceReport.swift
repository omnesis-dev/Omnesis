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
            title
        }
    }

    var lines: [Line] = []
    /// What the provider wanted said once the sign-in was through.
    var notices: [SignInRecord.Notice] = []
    var accessEndsAt: String?

    static func single(_ title: String, _ detail: String?) -> Self {
        Self(lines: [Line(title: title, detail: detail)])
    }

    mutating func refuse(_ sourceId: String, _ reason: String) {
        lines.append(Line(title: AddSourceCopy.refusedTitle(sourceId), detail: reason, isRefusal: true))
    }

    mutating func join(_ source: ListedSource, by device: SourceOffer.Host, mode: String) {
        lines.append(Line(
            title: AddSourceCopy.joinedTitle(device.name, source.id),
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
