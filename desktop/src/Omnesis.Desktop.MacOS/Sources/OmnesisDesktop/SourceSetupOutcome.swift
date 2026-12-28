// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// What a finished setup says: the accounts it added, or those it signed in to again.
struct SourceSetupOutcome: Equatable {
    let title: String
    var message: String?

    static let collecting = Self(title: "Collecting now", message: "New items appear in your library as Omnesis reads them.")
    static let pausedAfterMove = Self(title: "Moved and still paused", message: "Resume it from Sources when you’re ready.")

    @MainActor init(flow: DesktopSourceFlow, sources: [DesktopSource]) {
        guard !flow.keptPausedAfterMove else {
            self = .pausedAfterMove
            return
        }
        func names(_ accounts: [String]) -> [String] {
            accounts.compactMap { account in
                sources.first { $0.type == flow.descriptor.id && $0.accountId == account }
                    .flatMap { DesktopSourceText.account($0, among: sources, sourceName: flow.descriptor.name) }
            }
        }
        self = .init(
            added: flow.addedAccounts.count, named: names(flow.addedAccounts),
            renewed: flow.renewedAccounts.count, named: names(flow.renewedAccounts),
            source: flow.descriptor.name
        )
    }

    /// The names leave out an account that is all there is of its kind, which has none.
    init(added: Int, named addedNames: [String], renewed: Int, named renewedNames: [String], source: String) {
        let again = (renewedNames.isEmpty ? source : renewedNames.formatted(.list(type: .and)))
            + (renewed > 1 ? " were already connected" : " was already connected")
        let fresh = renewed > 1 ? "Their sign-in was renewed." : "Its sign-in was renewed."
        guard added > 0 else {
            self = renewed > 0 ? Self(title: again, message: fresh) : .collecting
            return
        }
        let reading = added > 1 ? "Omnesis is reading them now" : "Omnesis is reading it now"
        let more = renewed > 0 ? "\(again). \(fresh)" : nil
        if addedNames.isEmpty {
            self = Self(title: reading, message: more)
        } else {
            self = Self(
                title: "Connected as \(addedNames.formatted(.list(type: .and)))",
                message: ["\(reading).", more].compactMap { $0 }.joined(separator: " ")
            )
        }
    }

    private init(title: String, message: String?) {
        self.title = title
        self.message = message
    }
}
