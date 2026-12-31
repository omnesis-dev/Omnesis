// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The decisions the gateway's privacy and watch ledgers hold for the owner, counted by kind.
struct PendingDecisions: Equatable, Sendable {
    var heldAnswers = 0
    var watchRequests = 0
    var instructionChanges = 0
    var taskConfirmations = 0
    /// Some of them could not be read, so a count of none does not mean that nothing waits.
    var failed = false

    var total: Int {
        heldAnswers + watchRequests + instructionChanges + taskConfirmations
    }
}

/// Reads the counts from the gateway's own ledgers rather than from anything a screen happens to have loaded.
///
/// Both approval routes report a `totalCount` for the whole matching set, so one row is requested and the count is
/// taken from the envelope. `status=pending` already excludes a decision whose deadline has lapsed.
///
/// Watch decisions are counted wherever the Watches surface exists (`watches` is non-nil). Each is best-effort on its
/// own: one that cannot be read must not take the held answers down with it. A gateway without the route has none of
/// that kind; any other failure marks the counts as incomplete.
func readPendingDecisions(client: PrivacyClient, watches: WatchesClient?) async throws -> PendingDecisions {
    var decisions = try await PendingDecisions(heldAnswers: client.listApprovals(status: "pending", limit: 1).totalCount)
    guard let watches else { return decisions }
    do {
        decisions.watchRequests = try await client.listSubscriptionApprovals(status: "pending", limit: 1).totalCount
    } catch {
        decisions.failed = !gatewayLacksRoute(error)
    }
    do {
        let pending = try await watches.pendingDecisions()
        decisions.instructionChanges = pending.instructionChanges
        decisions.taskConfirmations = pending.taskConfirmations
    } catch {
        if !gatewayLacksRoute(error) { decisions.failed = true }
    }
    return decisions
}

extension PendingDecisions {
    /// The counts, or none of them marked as failed when they could not be read.
    static func read(client: PrivacyClient, watches: WatchesClient?) async -> PendingDecisions {
        do {
            return try await readPendingDecisions(client: client, watches: watches)
        } catch {
            return PendingDecisions(failed: !gatewayLacksRoute(error))
        }
    }
}

/// The authorization requests that wait for the owner, newest first.
struct PendingAccess: Equatable, Sendable {
    var requests: [AccessPendingRequest] = []
    /// They could not be read, so an empty list does not mean that none waits.
    var failed = false

    static func read(client: AccessClient) async -> PendingAccess {
        do {
            return try await PendingAccess(requests: client.overview().pendingRequests ?? [])
        } catch {
            return PendingAccess(failed: !gatewayLacksRoute(error))
        }
    }
}

/// Whether a read of what waits failed because this gateway does not have that kind of request, so none waits.
func gatewayLacksRoute(_ error: any Error) -> Bool {
    error as? GatewayClient.Error == .notFound
}

/// A kind of decision that waits for the owner, the ones that expire soonest first.
enum WaitingApprovalKind: String, CaseIterable, Sendable {
    case devices, access, answers, watches, changes, tasks

    var title: String {
        switch self {
        case .devices: String(localized: "Devices asking to join")
        case .access: String(localized: "Apps asking to connect")
        case .answers: String(localized: "Answers to review")
        case .watches: String(localized: "New watches")
        case .changes: String(localized: "Changes to watch instructions")
        case .tasks: String(localized: "Claude tasks to confirm")
        }
    }
}

/// Everything that waits for the owner's decision: how many of each kind.
struct WaitingApprovals: Equatable, Sendable {
    struct Entry: Equatable, Identifiable, Sendable {
        let kind: WaitingApprovalKind
        let count: Int

        var id: WaitingApprovalKind {
            kind
        }
    }

    /// The kinds something waits of.
    let entries: [Entry]
    /// Some requests could not be read, so no entries does not mean that nothing waits.
    let failed: Bool

    init(devices: Int, access: Int, decisions: PendingDecisions, failed: Bool = false) {
        self.failed = failed || decisions.failed
        let counts: [WaitingApprovalKind: Int] = [
            .devices: devices,
            .access: access,
            .answers: decisions.heldAnswers,
            .watches: decisions.watchRequests,
            .changes: decisions.instructionChanges,
            .tasks: decisions.taskConfirmations,
        ]
        entries = WaitingApprovalKind.allCases.compactMap { kind in
            counts[kind].flatMap { $0 > 0 ? Entry(kind: kind, count: $0) : nil }
        }
    }

    var total: Int {
        entries.reduce(0) { $0 + $1.count }
    }

    /// The only kind that waits, which opens without the page that lists them.
    var onlyKind: WaitingApprovalKind? {
        entries.count == 1 ? entries[0].kind : nil
    }
}
