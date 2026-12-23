// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// The Watches list as three reads joined into one: the watches the runtime
// runs, the watch requests waiting for the owner, and the requests still
// compiling.
//
// A watch an agent asked for evaluates from the moment it compiles, but reaches
// nobody until the owner approves it. Until then its record, not the runtime,
// says what it is doing, so the list shows it as needing approval rather than
// as running. Everything that waits for the owner comes first; then what is
// still compiling; then the watches; then recent requests that ended without a
// watch; last, the watches that are over.

/// One row that waits for the owner.
enum WatchesNeedsApprovalItem: Equatable, Identifiable {
    /// A watch request waiting for approval. `watch` is the watch it would
    /// approve, when the runtime already lists it.
    case request(PrivacySubscriptionApprovalSummary, watch: WatchRecord?)
    /// A watch whose record waits for approval, where the approval itself is
    /// not among those read (an older gateway, or a page this list did not
    /// read). It opens the watch, whose page says it waits.
    case pendingWatch(WatchRecord)
    /// A running watch whose agent asked to change what it does when it
    /// fires. Its page opens on the change.
    case instructionChange(WatchRecord)
    case taskConfirmation(WatchRecord)

    var id: String {
        switch self {
        case .request(let approval, _): "approval:\(approval.id)"
        case .pendingWatch(let watch): "pending:\(watch.id)"
        case .taskConfirmation(let watch): "task:\(watch.id)"
        case .instructionChange(let watch): "change:\(watch.id)"
        }
    }

    /// The approval this row opens, when it opens one.
    var approvalId: String? {
        switch self {
        case .request(let approval, _): approval.id
        case .pendingWatch, .instructionChange, .taskConfirmation: nil
        }
    }

    /// The watch this row is about, when the runtime lists it.
    var watch: WatchRecord? {
        switch self {
        case .request(_, let watch): watch
        case .pendingWatch(let watch), .instructionChange(let watch), .taskConfirmation(let watch): watch
        }
    }
}

/// The list, in the order it is shown.
struct WatchesListSections: Equatable {
    var needsApproval: [WatchesNeedsApprovalItem] = []
    var compiling: [WatchAgentRequest] = []
    var watches: [WatchRecord] = []
    /// Recent requests that ended without a watch, as the gateway lists them.
    var notCompiled: [WatchAgentRequest] = []
    /// Watches that finished, or whose access to an agent ended.
    var past: [WatchRecord] = []

    var isEmpty: Bool {
        needsApproval.isEmpty && compiling.isEmpty && watches.isEmpty && notCompiled.isEmpty && past.isEmpty
    }

    /// How many watches Omnesis stopped because what they read changed.
    var driftedCount: Int {
        (watches + needsApproval.compactMap(\.watch)).count {
            isDriftedWatch(status: $0.status, stoppedCause: $0.stoppedCause, note: $0.note)
        }
    }
}

/// Whether the owner has a change to this watch's instructions to decide. A
/// retired watch's waiting change decides nothing, so it is not offered.
func watchHasInstructionChange(_ watch: WatchRecord) -> Bool {
    watch.instructionsChange != nil && watch.status != "retired"
}

func watchHasWaitingTask(_ watch: WatchRecord) -> Bool {
    watch.awaitingTaskConfirmation == true && watch.status != "retired" && !watchAwaitsApproval(watch)
}

/// Whether the watch is over: finished, or refused, revoked or expired.
func isPastWatch(_ watch: WatchRecord) -> Bool {
    watch.status == "retired" || ["denied", "revoked", "expired"].contains(watch.disclosure?.status ?? "")
}

/// Whether the runtime's watch is one whose request still waits for approval.
func watchAwaitsApproval(_ watch: WatchRecord) -> Bool {
    watch.disclosure?.status == "pending_approval"
}

/// Joins the three reads.
///
/// A pending approval is matched to its watch by subscription. Every pending
/// approval shows, with or without a watch to match: a request is a decision
/// whether or not the runtime lists it yet. A watch shows once, in the first
/// group it belongs to, and a compiling request whose watch already exists has
/// settled and shows as the watch. Approvals keep the gateway's order;
/// instruction changes follow them in the runtime's order. `dismissed` are the
/// ended requests the owner put away on this phone.
func watchesListSections(
    watches: [WatchRecord],
    pendingApprovals: [PrivacySubscriptionApprovalSummary],
    requests: [WatchAgentRequest],
    dismissed: Set<String> = []
)
    -> WatchesListSections {
    var sections = WatchesListSections()
    var placed: Set<String> = []
    let pending = pendingApprovals.filter { $0.status == "pending" }
    for approval in pending {
        let watch = watches.first { $0.disclosure?.subscriptionId == approval.subscriptionId }
        if let watch { placed.insert(watch.id) }
        sections.needsApproval.append(.request(approval, watch: watch))
    }
    for watch in watches where !placed.contains(watch.id) && watchAwaitsApproval(watch) {
        placed.insert(watch.id)
        sections.needsApproval.append(.pendingWatch(watch))
    }
    for watch in watches where !placed.contains(watch.id) && watchHasWaitingTask(watch) {
        placed.insert(watch.id)
        sections.needsApproval.append(.taskConfirmation(watch))
    }
    for watch in watches where !placed.contains(watch.id) && watchHasInstructionChange(watch) {
        placed.insert(watch.id)
        sections.needsApproval.append(.instructionChange(watch))
    }
    let watchIds = Set(watches.map(\.id))
    sections.compiling = requests.filter { $0.isCompiling && !watchIds.contains($0.watchId ?? "") }
    sections.notCompiled = requests.filter { $0.isNotCompiled && !dismissed.contains($0.id) }
    let rest = orderedWatches(watches.filter { !placed.contains($0.id) })
    sections.watches = rest.filter { !isPastWatch($0) }
    sections.past = rest.filter(isPastWatch)
    return sections
}

/// The approval a watch's request waits on, when one does.
func pendingApprovalId(
    forWatch watchId: String,
    in sections: WatchesListSections
)
    -> String? {
    sections.needsApproval.first { $0.watch?.id == watchId }?.approvalId
}

/// What a watch is called on its row and page: its short name, else the
/// request it was written for, in the words of whoever asked, else its slug.
/// The slug is a name the compiler made up; the short name and the request are
/// what the reader recognises.
func watchDisplayTitle(_ watch: WatchRecord) -> String {
    for candidate in [watch.label, watch.request] {
        let trimmed = candidate?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !trimmed.isEmpty { return trimmed }
    }
    return watch.name
}

/// The line under a watch's title: its name, and how often it has fired.
func watchNameAndFirings(_ watch: WatchRecord) -> String {
    let firings = watch.firings == 1
        ? String(localized: "1 firing")
        : String(localized: "\(watch.firings) firings")
    guard watchDisplayTitle(watch) != watch.name else { return firings }
    return "\(watch.name) · \(firings)"
}
