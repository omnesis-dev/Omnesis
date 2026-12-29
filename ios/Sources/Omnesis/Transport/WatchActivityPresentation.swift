// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// What one watch activity row says. The sentences are the portal's
// (`packages/gateway/portal/js/views/audit/watches.js`), so a row reads the
// same on every client.

public struct WatchActivityDisplay: Equatable, Sendable {
    public let sentence: String
    public let status: AuditTimelineStatus?
    /// A muted line after the status: a webhook host, an error, a reason.
    public let detail: String?
}

/// What each call did, and how to say it when the call did not go through.
private let watchCallLabels: [String: (done: String, tried: String)] = [
    "create_watch": ("created a watch", "tried to create a watch"),
    "list_watches": ("listed its watches", "tried to list its watches"),
    "get_watch": ("read a watch", "tried to read a watch"),
    "update_watch": ("paused or resumed a watch", "tried to pause or resume a watch"),
    "delete_watch": ("deleted a watch", "tried to delete a watch"),
    "test_watch_route": ("sent a test of a watch's route", "tried to send a test of a watch's route"),
    "events/list": ("listed the events it can subscribe to", "tried to list the events it can subscribe to"),
    "events/subscribe": ("registered a webhook", "tried to register a webhook"),
    "events/unsubscribe": ("removed a webhook", "tried to remove a webhook"),
]

private func watchCallStatus(_ outcome: String) -> AuditTimelineStatus? {
    switch outcome {
    case "refused": AuditTimelineStatus(label: "Refused", tone: .review)
    case "failed": AuditTimelineStatus(label: "Failed", tone: .failed)
    case "timed_out": AuditTimelineStatus(label: "Timed out", tone: .failed)
    case "cancelled": AuditTimelineStatus(label: "Cancelled", tone: .neutral)
    default: nil
    }
}

/// Why the owner was told about a firing no agent handled.
private func watchFollowUpReason(_ reason: String?) -> String? {
    switch reason {
    case "no_route": "Nothing received it."
    case "gave_up": "Omnesis could not deliver it."
    case "unhandled": "No agent asked about it within 30 minutes."
    case "session_closed": "The app that receives it was away for 10 minutes."
    case "polling_stopped": "The app that keeps it stopped checking for firings."
    default: nil
    }
}

/// How a watch is named in a sentence: its label, else the agent's own condition.
func watchActivityName(_ watch: WatchActivityWatch?) -> String? {
    guard let watch else { return nil }
    let label = watch.label?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let name = label.isEmpty ? watch.condition.trimmingCharacters(in: .whitespacesAndNewlines) : label
    return name.isEmpty ? nil : "“\(name)”"
}

/// The action a call took, said with what it was about where the ledger recorded it.
private func watchCallAction(
    method: String,
    ok: Bool,
    subject: WatchActivityCallSubject?,
    name: String?
)
    -> String? {
    switch method {
    case "create_watch":
        if ok, subject?.compiling == true { return "asked for a watch, which was still compiling" }
        return name.map { "\(ok ? "created" : "tried to create") a watch: \($0)" }
    case "update_watch":
        if subject?.instructionsChange == true {
            return "\(ok ? "asked" : "tried to ask") to change what \(name ?? "a watch") does when it fires"
        }
        guard let paused = subject?.paused else { return nil }
        let verb = paused ? "pause" : "resume"
        return ok ? "\(verb)d \(name ?? "a watch")" : "tried to \(verb) \(name ?? "a watch")"
    case "get_watch":
        return name.map { "\(ok ? "read" : "tried to read") \($0)" }
    case "events/subscribe", "events/unsubscribe":
        let subscribe = method == "events/subscribe"
        let verb = ok ? (subscribe ? "registered" : "removed") : "tried to \(subscribe ? "register" : "remove")"
        let scope = subject?.allWatches == true ? " for all its watches" : name.map { " for \($0)" } ?? ""
        return "\(verb) a webhook\(scope)"
    default:
        return nil
    }
}

public func watchActivityDisplay(_ item: WatchAgentActivity) -> WatchActivityDisplay {
    let agent = externalAgentNarrativeName(item.connection.externalAgent)
    let name = watchActivityName(item.watch)
    switch item.detail {
    case .call(let method, let outcome, let subject, let webhookHost):
        return watchCallDisplay(
            WatchCallRow(method: method, outcome: outcome, subject: subject, webhookHost: webhookHost),
            item: item,
            agent: agent,
            name: name
        )
    case .outcome(let outcome, let reason, _):
        return watchOutcomeDisplay(outcome: outcome, reason: reason, agent: agent, name: name)
    case .unsent:
        return WatchActivityDisplay(
            sentence: name.map { "\($0) fired, but \(agent) had no webhook for it" }
                ?? "A watch fired, but \(agent) had no webhook for it",
            status: AuditTimelineStatus(label: "Not sent", tone: .failed),
            detail: "The agent never subscribed to this watch's events, so nothing was sent."
        )
    case .instructionDecision(let decision):
        return watchDecisionDisplay(decision: decision, agent: agent, name: name)
    case .delivery(let channel, let deliveryKind, let status, let attempts, let lastError, let webhookHost, _):
        let delivery = WatchDeliveryRow(
            channel: channel,
            deliveryKind: deliveryKind,
            status: status,
            attempts: attempts,
            lastError: lastError,
            webhookHost: webhookHost
        )
        return watchDeliveryDisplay(delivery, agent: agent, name: name)
    }
}

/// A call row's fields, as the ledger recorded them.
private struct WatchCallRow {
    let method: String
    let outcome: String
    let subject: WatchActivityCallSubject?
    let webhookHost: String?
}

private func watchCallDisplay(
    _ call: WatchCallRow,
    item: WatchAgentActivity,
    agent: String,
    name: String?
)
    -> WatchActivityDisplay {
    let ok = call.outcome == "ok"
    let action = watchCallAction(method: call.method, ok: ok, subject: call.subject, name: name)
        ?? watchCallLabels[call.method].map { ok ? $0.done : $0.tried }
    // The ledger keeps a name it cannot store as written only as its digest.
    let sentence = if let action {
        "\(agent) \(action)"
    } else if call.method.hasPrefix("sha256:") {
        "\(agent) made a watch call"
    } else {
        "\(agent) called \(call.method)"
    }
    let gone = call.subject?.watchId != nil && item.watch == nil && call.method != "delete_watch"
    let detail = [call.webhookHost.map { "Webhook on \($0)" }, gone ? "That watch no longer exists." : nil]
        .compactMap(\.self)
        .joined(separator: " · ")
    return WatchActivityDisplay(
        sentence: sentence,
        status: watchCallStatus(call.outcome),
        detail: detail.isEmpty ? nil : detail
    )
}

private func watchOutcomeDisplay(outcome: String, reason: String?, agent: String, name: String?)
    -> WatchActivityDisplay {
    if outcome == "handled" {
        return WatchActivityDisplay(
            sentence: name.map { "\(agent) asked Omnesis about \($0) firing" }
                ?? "\(agent) asked Omnesis about a firing",
            status: AuditTimelineStatus(label: "Handled", tone: .done),
            detail: nil
        )
    }
    return WatchActivityDisplay(
        sentence: name.map { "Omnesis told you \($0) fired and no agent handled it" }
            ?? "Omnesis told you no agent handled a firing",
        status: AuditTimelineStatus(label: "Not handled", tone: .review),
        detail: watchFollowUpReason(reason)
    )
}

private func watchDecisionDisplay(decision: String, agent: String, name: String?) -> WatchActivityDisplay {
    let subject = name ?? "a watch"
    if decision.contains("approved") {
        return WatchActivityDisplay(
            sentence: "You approved \(agent)'s new instructions for \(subject)",
            status: AuditTimelineStatus(label: "You approved", tone: .done),
            detail: nil
        )
    }
    return WatchActivityDisplay(
        sentence: "You kept the current instructions for \(subject)",
        status: AuditTimelineStatus(label: "You kept them", tone: .kept),
        detail: nil
    )
}

/// A delivery row's fields, as the ledger recorded them.
private struct WatchDeliveryRow {
    let channel: String?
    let deliveryKind: String
    let status: String
    let attempts: Int
    let lastError: String?
    let webhookHost: String?
}

private func watchDeliveryDisplay(_ delivery: WatchDeliveryRow, agent: String, name: String?) -> WatchActivityDisplay {
    let sentence = if delivery.deliveryKind == "terminated" {
        "Omnesis told \(agent) its webhook ended"
    } else if let name {
        "Omnesis told \(agent) that \(name) fired"
    } else {
        "Omnesis told \(agent) a watch fired"
    }
    let host = delivery.webhookHost.map { "to \($0)" } ?? (delivery.channel == "stream" ? "to its open session" : nil)
    func joined(_ parts: [String?]) -> String? {
        let text = parts.compactMap(\.self).joined(separator: " · ")
        return text.isEmpty ? nil : text
    }
    let (status, detail): (AuditTimelineStatus, String?) = switch delivery.status {
    case "delivered":
        (
            AuditTimelineStatus(label: "Delivered", tone: .done),
            joined([host, delivery.attempts > 1 ? "after \(delivery.attempts) attempts" : nil])
        )
    case "abandoned":
        (AuditTimelineStatus(label: "Not delivered", tone: .failed), joined([host, delivery.lastError]))
    case "cancelled":
        (AuditTimelineStatus(label: "Withdrawn", tone: .neutral), host)
    default:
        (
            AuditTimelineStatus(label: "Sending", tone: .waiting),
            joined([host, delivery.lastError.map { "last try: \($0)" }])
        )
    }
    return WatchActivityDisplay(sentence: sentence, status: status, detail: detail)
}
