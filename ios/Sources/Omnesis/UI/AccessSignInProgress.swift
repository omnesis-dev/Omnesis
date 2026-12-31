// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The agent an approval let in, which tells its sign-in from every other.
struct AccessApprovedAgent: Equatable {
    /// How far it is with connecting.
    enum Progress: Equatable {
        case waiting, signedIn, reached(Int64), unconfirmed
    }

    /// The connection it took over, when it did.
    let connectionId: String?
    /// The sign-ins there were before, among which its own is not.
    let known: Set<String>

    init(before overview: AccessOverview, connectionId: String? = nil) {
        self.connectionId = connectionId
        known = Set(Self.signIns(overview.principals).map(\.id))
    }

    private static func signIns(_ connections: [AccessPrincipalSummary]) -> [AccessCredentialSummary] {
        connections.flatMap(\.grants).flatMap(\.credentials)
    }

    func progress(in overview: AccessOverview) -> Progress {
        let owned = overview.principals.filter { connectionId == nil || $0.id == connectionId }
        let active = Self.signIns(owned).filter { !known.contains($0.id) && $0.revokedAt == nil && $0.status == "active" }
        guard !active.isEmpty else { return .waiting }
        return active.compactMap(\.lastUsedAt).max().map { .reached($0) } ?? .signedIn
    }
}

/// Follows an approved agent from one read of the access overview to the next.
struct AccessSignInFollower: Equatable {
    /// Reads that fail one after another before the page stops implying that it will know.
    private static let lostAfter = 2
    let agent: AccessApprovedAgent
    private(set) var progress = AccessApprovedAgent.Progress.waiting
    private var failures = 0

    init(_ agent: AccessApprovedAgent) {
        self.agent = agent
    }

    /// Nothing is left to wait for.
    var settled: Bool {
        if case .reached = progress { return true }
        return false
    }

    /// `overview` is nil when it could not be read.
    mutating func receive(_ overview: AccessOverview?) {
        if let overview {
            failures = 0
            progress = agent.progress(in: overview)
            return
        }
        failures += 1
        if failures >= Self.lostAfter, progress == .waiting { progress = .unconfirmed }
    }
}

private func accessSignInTime(_ millis: Int64) -> String {
    Date(timeIntervalSince1970: Double(millis) / 1000).formatted(date: .abbreviated, time: .shortened)
}

/// What an approved agent still has to do, in words.
func accessSignInProgressCopy(_ progress: AccessApprovedAgent.Progress) -> (title: String, detail: String) {
    switch progress {
    case .waiting:
        (
            String(localized: "Permission saved. Finish signing in from your assistant."),
            String(localized: "Return to its sign-in window. Start a new conversation there and ask it to use Omnesis.")
        )
    case .signedIn:
        (String(localized: "Connected"), String(localized: "Start a new conversation there and ask it to use Omnesis."))
    case .reached(let millis):
        (
            String(localized: "Connected"),
            String(localized: """
            It last reached your library \(accessSignInTime(millis)). \
            This confirms a connection, not an answer or that the assistant is online.
            """)
        )
    case .unconfirmed:
        (
            String(localized: "Permission saved"),
            String(localized: """
            Omnesis could not confirm whether the assistant signed in. Finish in its sign-in window if it is still open.
            """)
        )
    }
}
