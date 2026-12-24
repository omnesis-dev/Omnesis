// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// How a watch is doing, in words its owner would use. The gateway's own note
// on a watch is written for whoever maintains the gateway: it names nodes and
// records. The owner reads the sentence here, and the note stays under the
// watch's technical details.

/// Running, paused or finished; a status this build has not heard of is
/// printed as it arrived.
func watchStatusWord(_ status: String) -> String {
    switch status {
    case "active": String(localized: "Running")
    case "paused": String(localized: "Paused")
    case "retired": String(localized: "Finished")
    default: status
    }
}

/// Why a watch stopped, as its note says it.
enum WatchStop: Equatable {
    /// Its owner or its agent paused it.
    case onPurpose
    /// What it reads changed when Omnesis was updated.
    case drifted
    /// Checking it failed.
    case failed
    case agentNotSetUp, deviceGone, accessGone
    case endDatePassed, firedOnce
    /// A note this build has not heard of.
    case other(String)
}

func watchStop(status: String, stoppedCause: String?, note: String?) -> WatchStop? {
    guard status != "active" else { return nil }
    if isDriftedWatch(status: status, stoppedCause: stoppedCause, note: note) { return .drifted }
    switch note {
    case "held by an operator", "paused by the agent that keeps it": return .onPurpose
    case "its wake record could not be created; resume it to try again": return .agentNotSetUp
    case "the device it wakes is no longer paired; install it again from that device": return .deviceGone
    case "the connected app it tells no longer has Watches and Answer access; give that access back, then resume it":
        return .accessGone
    case "its horizon passed": return .endDatePassed
    case "fired once and was done": return .firedOnce
    default: break
    }
    if stoppedCause == "failed" || note?.hasPrefix("node '") == true || note?.hasPrefix("evaluating it threw") == true {
        return .failed
    }
    guard let note, !note.isEmpty else { return nil }
    return .other(note)
}

/// The sentence under a stopped watch's status. Nil when the status says it
/// all: a watch that runs, or one somebody paused.
func watchStopSentence(_ stop: WatchStop?) -> String? {
    switch stop {
    case nil, .onPurpose: nil
    case .drifted: String(localized: "Omnesis was updated and this watch needs your OK to continue.")
    case .failed: String(localized: "It stopped because Omnesis could not check it.")
    case .agentNotSetUp: String(localized: "It stopped because Omnesis could not set up the agent it wakes.")
    case .deviceGone: String(localized: "It stopped because the device it wakes is no longer paired.")
    case .accessGone: String(localized: "It stopped because the app it tells no longer has access to watches and answers.")
    case .endDatePassed: String(localized: "Its end date passed.")
    case .firedOnce: String(localized: "It fired once, as asked.")
    case .other(let note): note
    }
}

/// What is wrong with a watch that runs but does no good, in a few words. The
/// gateway decides whether there is anything to do; a finding this build has
/// no words for is printed in the gateway's.
func watchVerdictWords(_ verdict: WatchVerdict?) -> String? {
    guard let verdict, let mark = verdict.mark else { return nil }
    switch verdict.name {
    case "broken": return String(localized: "Not working")
    case "never-matched": return String(localized: "Has never matched anything")
    case "judge-declines-everything": return String(localized: "Found possible matches, accepted none")
    case "silent-risk": return String(localized: "Its firings reach nobody")
    default: return mark
    }
}

/// The one thing on a watch's row that asks for attention, when there is one:
/// why it stopped, else what is wrong with how it runs.
func watchAttention(_ watch: WatchRecord) -> String? {
    let stop = watchStop(status: watch.status, stoppedCause: watch.stoppedCause, note: watch.note)
    if watch.status == "paused", let sentence = watchStopSentence(stop) { return sentence }
    return watchVerdictWords(watch.verdict)
}

/// How often a watch has fired and where that goes, under its title.
func watchRowFacts(_ watch: WatchRecord) -> String {
    let firings = watch.firings == 1
        ? String(localized: "1 firing")
        : String(localized: "\(watch.firings) firings")
    return "\(firings) · \(watchDeliveryLabel(watch))"
}

/// What a watch's own page is headed with: the request it was written for, in full, and the short name the list may
/// know it by when that says something else.
func watchPageTitle(watch: WatchRecord?, page: WatchPage?) -> (title: String, label: String?) {
    func words(_ text: String?) -> String? {
        let trimmed = text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? nil : trimmed
    }
    let label = words(page?.label) ?? words(watch?.label)
    if let request = words(page?.request) ?? words(watch?.request) { return (request, label == request ? nil : label) }
    return (label ?? words(page?.name) ?? words(watch?.name) ?? String(localized: "Watch"), nil)
}

/// What a firing is about, for its line in the ledger: the words it matched,
/// else the document. Nil for a firing nothing is behind.
func watchFiringSubject(documents: [WatchFiringDocument], items: [WatchFiringItem]) -> String? {
    let evidence = watchFiringEvidence(documents: documents, items: items)
    let count = evidence.items.count + evidence.documents.count
    let first = evidence.items.first.flatMap { item in
        [item.excerpt, item.title, documents.first { $0.id == item.docId }?.title].compactMap(\.self).first { !$0.isEmpty }
    } ?? evidence.documents.first { !$0.title.isEmpty }?.title
    guard let first else { return nil }
    return count > 1 ? String(localized: "\(first) and \(count - 1) more") : first
}

/// Whether a firing told anyone, where the gateway keeps only a count.
func watchFiringReach(_ delivery: WatchFiringDelivery) -> WatchDeliveryLine {
    if delivery.delivered > 0 {
        return WatchDeliveryLine(
            label: delivery.kind == "agent-wake" ? String(localized: "Woke an agent") : String(localized: "Notified you"),
            tone: .good
        )
    }
    return WatchDeliveryLine(
        label: delivery.kind == "agent-wake"
            ? String(localized: "Could not reach the agent")
            : String(localized: "Could not notify your devices"),
        tone: .bad
    )
}

/// What became of a firing this install knows only from the record of what
/// was sent.
func watchSentOutcome(_ status: String, app: String?) -> WatchDeliveryLine {
    let name = app ?? String(localized: "the app")
    return switch status {
    case "failed", "blocked": WatchDeliveryLine(label: String(localized: "Not delivered"), tone: .bad)
    case "pending": WatchDeliveryLine(label: String(localized: "Sending to \(name)…"), tone: .neutral)
    default: WatchDeliveryLine(label: String(localized: "Sent to \(name)"), tone: .neutral)
    }
}
