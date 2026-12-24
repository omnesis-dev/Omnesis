// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// Where a watch's firings go and what became of each, in the words the portal
// uses. The gateway tracks a connected app's firings through three states: the
// app received it, an agent asked Omnesis about it, or the gateway stopped
// trying. A push stream with no session connected and an app that checks for
// firings itself both leave a firing waiting, and the route tells them apart.

enum WatchCopyTone: Equatable {
    case good, attention, bad, neutral
}

struct WatchDeliveryLine: Equatable {
    let label: String
    let tone: WatchCopyTone
    var detail: String?
}

func watchTimeOfDay(_ millis: Int64) -> String {
    Date(timeIntervalSince1970: TimeInterval(millis) / 1000).formatted(date: .omitted, time: .shortened)
}

/// The connected app a watch belongs to, by its connection's name, else the
/// agent's; nil for the owner's own watch.
func watchAppName(agent: PrivacyExternalAgent?, disclosure: WatchDisclosure?) -> String? {
    if let agent { return externalAgentConnectionName(agent) ?? externalAgentNarrativeName(agent) }
    return disclosure?.integrationName
}

private var theApp: String {
    String(localized: "the app")
}

/// One sentence naming where a watch's firings go.
func watchRouteText(_ route: WatchRoute?) -> String {
    let host = route?.host ?? ""
    switch route?.kind {
    case "watch_hook":
        let name = route?.format == "claude_task"
            ? String(localized: "this watch's Claude task")
            : String(localized: "this watch's webhook at \(host)")
        return route?.suspended == true
            ? String(localized: "Firings go to \(name). It is suspended after a day of failed deliveries, until you save it again below.")
            : String(localized: "Firings go to \(name), before any other route.")
    case "webhook":
        return route?.suspended == true
            ? String(
                localized: """
                Firings go to the webhook at \(host). It is suspended after a day of failed deliveries, until the app subscribes \
                again.
                """
            )
            : String(localized: "Firings go to the webhook at \(host).")
    case "stream":
        return route?.open == true
            ? String(localized: "Firings go to the app's push stream, which is open now.")
            : String(
                localized: """
                Firings go to the app's push stream. It is closed now, so firings wait until the app reconnects, and Omnesis tells \
                you about one that waits 10 minutes.
                """
            )
    case "hook":
        return route?.suspended == true
            ? String(
                localized: """
                Firings go to the connection's hook at \(host). It is suspended after a day of failed deliveries, until you save \
                it again in Settings → Access.
                """
            )
            : String(localized: "Firings go to the connection's hook at \(host), set in Settings → Access.")
    case "poll":
        return String(
            localized: """
            Firings wait in Omnesis until the app next checks for them. Omnesis tells you about one nobody asks about within 30 \
            minutes.
            """
        )
    default:
        return String(
            localized: """
            Nothing receives this watch's firings. The app has not subscribed to them or checked for them lately, so Omnesis tells \
            you each time it fires.
            """
        )
    }
}

/// The route in a few words, for the top of the watch's page.
func watchRouteSummary(_ route: WatchRoute?, app: String?) -> WatchDeliveryLine {
    let name = app ?? theApp
    if route?.suspended == true { return WatchDeliveryLine(label: String(localized: "Delivery suspended"), tone: .attention) }
    switch route?.kind {
    case "stream":
        return route?.open == true
            ? WatchDeliveryLine(label: String(localized: "\(name) connected"), tone: .good)
            : WatchDeliveryLine(label: String(localized: "Waiting for \(name)…"), tone: .attention)
    case "poll":
        return WatchDeliveryLine(label: String(localized: "\(name) checks for firings"), tone: .good)
    case "watch_hook", "webhook", "hook":
        let host = route?.host ?? ""
        return WatchDeliveryLine(
            label: host.isEmpty ? String(localized: "Delivery configured") : String(localized: "Delivers to \(host)"),
            tone: .neutral
        )
    default:
        return WatchDeliveryLine(label: String(localized: "No delivery route"), tone: .attention)
    }
}

/// What became of one firing: a short status, its tone, and one sentence
/// saying what it means. `route` is where the firing was going, which tells a
/// firing waiting for a session from one in flight.
func watchFiringOutcome(
    _ receipt: WatchDeliveryReceipt,
    route: WatchRoute?,
    lastConnectedAt: Int64? = nil,
    app: String?
)
    -> WatchDeliveryLine {
    let name = app ?? theApp
    switch receipt.state {
    case "sending":
        if route?.kind == "stream", route?.open != true {
            return WatchDeliveryLine(
                label: String(localized: "Waiting for \(name)…"),
                tone: .attention,
                detail: lastConnectedAt.map {
                    String(localized: "No session connected since \(watchTimeOfDay($0)). \(name) gets it when a session starts.")
                } ?? String(localized: "No session of \(name) is connected. It gets this when a session starts.")
            )
        }
        if route?.kind == "poll" {
            return WatchDeliveryLine(
                label: String(localized: "Waiting for \(name) to check"),
                tone: .neutral,
                detail: String(
                    localized: """
                    \(name) checks for new firings itself and gets this at its next check. Omnesis tells you if nobody asks about \
                    it within 30 minutes.
                    """
                )
            )
        }
        return WatchDeliveryLine(
            label: String(localized: "Sending to \(name)…"),
            tone: .neutral,
            detail: String(localized: "Omnesis is still trying to deliver it.")
        )
    case "delivered":
        return WatchDeliveryLine(
            label: receipt.deliveredAt.map { String(localized: "Received by \(name) at \(watchTimeOfDay($0))") }
                ?? String(localized: "Received by \(name)"),
            tone: .good,
            detail: receipt.ownerToldAt == nil
                ? String(localized: "\(name) has not asked Omnesis about it yet.")
                : String(localized: "\(name) did not ask Omnesis about it within 30 minutes, so you were told.")
        )
    case "handled":
        return WatchDeliveryLine(
            label: receipt.handledAt.map { String(localized: "\(name) asked Omnesis about it at \(watchTimeOfDay($0))") }
                ?? String(localized: "\(name) asked Omnesis about it"),
            tone: .good,
            detail: receipt.deliveredAt.map { String(localized: "\(name) received it at \(watchTimeOfDay($0)).") }
        )
    case "gave_up":
        return WatchDeliveryLine(
            label: receipt.gaveUpAt.map { String(localized: "Gave up at \(watchTimeOfDay($0))") } ?? String(localized: "Gave up"),
            tone: .bad,
            detail: receipt.ownerToldAt == nil
                ? String(localized: "Every try to deliver it failed.")
                : String(localized: "Every try to deliver it failed, so you were told.")
        )
    case "no_route":
        return WatchDeliveryLine(
            label: String(localized: "Nowhere to go"),
            tone: .bad,
            detail: receipt.ownerToldAt == nil
                ? String(localized: "Nothing received it.")
                : String(localized: "Nothing received it, so you were told.")
        )
    case "untracked":
        return WatchDeliveryLine(
            label: String(localized: "Not tracked"),
            tone: .neutral,
            detail: String(localized: "It fired before Omnesis recorded what became of firings.")
        )
    default:
        return WatchDeliveryLine(
            label: String(localized: "Unknown"),
            tone: .neutral,
            detail: String(localized: "This gateway reported a state this app can't read.")
        )
    }
}

/// What a route test came back with, as one line.
func watchRouteTestLine(_ test: WatchRouteTest) -> WatchDeliveryLine {
    guard test.route?.isTestable == true, !test.results.isEmpty else {
        return WatchDeliveryLine(label: String(localized: "Nothing was sent: this watch has no working route."), tone: .bad)
    }
    let failed = test.results.filter { !$0.delivered }
    guard failed.isEmpty else {
        let refusals = failed.map { result in
            let reason = result.failure.map { ": \($0)" } ?? ""
            return String(localized: "\(result.host) did not accept it\(reason)")
        }
        return WatchDeliveryLine(label: refusals.joined(separator: " · "), tone: .bad)
    }
    guard test.results.count == 1, let host = test.results.first?.host else {
        return WatchDeliveryLine(label: String(localized: "All \(test.results.count) webhooks accepted the test."), tone: .good)
    }
    return WatchDeliveryLine(
        label: test.route?.kind == "hook"
            ? String(localized: "The hook at \(host) accepted the test.")
            : String(localized: "The webhook at \(host) accepted the test."),
        tone: .good
    )
}

func watchHookName(_ hook: WatchHook) -> String {
    hook.format == "claude_task"
        ? String(localized: "the Claude task \(hook.triggerId ?? "")")
        : String(localized: "the webhook at \(hook.host ?? "")")
}

/// What a test through the watch's own hook came back with, as one line.
func watchHookTestLine(_ test: WatchHookTest, hook: WatchHook) -> WatchDeliveryLine {
    let name = watchHookName(hook)
    if test.delivered { return WatchDeliveryLine(label: String(localized: "Test accepted by \(name)."), tone: .good) }
    let why = test.failure
        ?? test.status.map { String(localized: "it answered HTTP \(String($0))") }
        ?? String(localized: "it could not be reached")
    return WatchDeliveryLine(label: String(localized: "Test not accepted by \(name): \(why)."), tone: .bad)
}

/// How often a watch is expected to fire. Nil when the gateway sent no estimate.
func watchFiringEstimateText(_ estimate: WatchFiringEstimate?, locale: Locale = .current) -> String? {
    guard let estimate else { return nil }
    guard let perDay = estimate.perDay, perDay.isFinite else {
        return String(localized: "There is not enough history yet to say how often it would fire.")
    }
    if perDay < 0.05 { return String(localized: "Rarely: it would not have fired in recent history.") }
    let rate = perDay.formatted(.number.precision(.fractionLength(0 ... 1)).locale(locale))
    var lines = [
        estimate.basis == "nominations"
            ? String(localized: "Up to about \(rate) a day, judging by recent history. It fires only on a real match, so likely fewer.")
            : String(localized: "About \(rate) a day, judging by recent history."),
    ]
    if estimate.incomplete { lines.append(String(localized: "Some older documents could not be read, so this is a rough guess.")) }
    if estimate.shortWindow { lines.append(String(localized: "Based on less than a day of history.")) }
    return lines.joined(separator: " ")
}

// MARK: - The watch itself

/// Whether Omnesis stopped the watch because what it reads changed. An older
/// gateway names no cause, and says so in the note instead.
func isDriftedWatch(status: String, stoppedCause: String?, note: String?) -> Bool {
    guard status == "paused" else { return false }
    if let stoppedCause { return stoppedCause == "drifted" }
    return note?.hasPrefix("the ontology it reads has changed:") == true || note?.hasPrefix("no longer validates:") == true
}

/// Whether the owner may pause or resume this watch: it runs, or it is held by
/// the owner or the agent rather than by Omnesis.
func watchOwnerPausable(_ page: WatchPage) -> Bool {
    guard page.disclosure?.status != "pending_approval" else { return false }
    if page.status == "active" { return true }
    return page.status == "paused" && (page.stoppedCause == nil)
        && !isDriftedWatch(status: page.status, stoppedCause: page.stoppedCause, note: page.note)
}

/// Who paused a paused watch, when the gateway says.
func watchPausedByLabel(_ page: WatchPage) -> String? {
    guard page.status == "paused" else { return nil }
    switch page.pausedBy {
    case "owner": return String(localized: "Paused by you")
    case "agent":
        let agent = page.externalAgent.map(externalAgentNarrativeName) ?? page.disclosure?.integrationName
        return String(localized: "Paused by \(agent ?? String(localized: "the agent"))")
    default: return nil
    }
}

func canPurgePrivacySubscription(_ status: String) -> Bool {
    status == "revoked" || status == "expired"
}

/// One line of a watch's story: asked for, decided, changed.
struct WatchDecisionEntry: Equatable, Identifiable {
    let id: String
    let sentence: String
    let at: Date?
}

/// How the watch came to be and every decision since, oldest first. An
/// agent's own create call repeats its approval request, so it is left out
/// when the approval record tells the same story.
func watchDecisionEntries(page: WatchPage, activity: [WatchAgentActivity]) -> [WatchDecisionEntry] {
    let agent = page.externalAgent.map(externalAgentNarrativeName) ?? page.disclosure?.integrationName
        ?? String(localized: "the agent")
    var entries: [WatchDecisionEntry] = []
    if let approval = page.approval {
        entries.append(WatchDecisionEntry(
            id: "asked",
            sentence: String(localized: "\(agent) asked for this watch"),
            at: approval.createdAt
        ))
        if let sentence = watchApprovalSentence(approval) {
            entries.append(WatchDecisionEntry(id: "resolved", sentence: sentence, at: approval.resolvedAt))
        }
    } else {
        entries.append(WatchDecisionEntry(id: "own", sentence: String(localized: "You added this watch"), at: page.addedAt))
    }
    for item in activity where isWatchDecision(item, watchId: page.id) {
        if page.approval != nil, case .call(let method, _, _, _) = item.detail, method == "create_watch" { continue }
        entries.append(WatchDecisionEntry(
            id: "\(item.kind):\(item.id)",
            sentence: watchActivityDisplay(item).sentence,
            at: Date(timeIntervalSince1970: TimeInterval(item.at) / 1000)
        ))
    }
    // Undated entries keep their place after the dated ones.
    let ordered = entries.enumerated().sorted { left, right in
        switch (left.element.at, right.element.at) {
        case (let first?, let second?): first == second ? left.offset < right.offset : first < second
        case (nil, nil): left.offset < right.offset
        case (let first, _): first != nil
        }
    }
    return ordered.map(\.element)
}

private func watchApprovalSentence(_ approval: WatchApprovalRecord) -> String? {
    switch approval.status {
    case "approved":
        switch approval.resolvedBy {
        case "policy": String(localized: "Your privacy policy approved it")
        case "hook": String(localized: "Your approval service approved it")
        default: String(localized: "You approved it")
        }
    case "denied": String(localized: "It was not allowed")
    case "expired": String(localized: "It expired before anyone decided")
    default: nil
    }
}

private func isWatchDecision(_ item: WatchAgentActivity, watchId: String) -> Bool {
    guard item.watchId == watchId else { return false }
    switch item.detail {
    case .instructionDecision: return true
    case .call(let method, _, let subject, _):
        return method == "create_watch" || (method == "update_watch" && subject?.instructionsChange != nil)
    default: return false
    }
}

/// What made a watch fire, in one sentence; nil for a firing nothing in the
/// corpus is behind.
func watchFiringSentence(documents: [WatchFiringDocument], items: [WatchFiringItem]) -> String? {
    if items.count > 1 { return String(localized: "It matched \(items.count) items.") }
    if let item = items.first {
        let title = item.title ?? documents.first { $0.id == item.docId }?.title
        guard let title, !title.isEmpty else { return String(localized: "It matched one item.") }
        return String(localized: "It matched one item in “\(title)”.")
    }
    if documents.count > 1 { return String(localized: "It matched \(documents.count) documents.") }
    guard let document = documents.first else { return nil }
    return document.title.isEmpty
        ? String(localized: "It matched one document.")
        : String(localized: "It matched “\(document.title)”.")
}

/// A firing's items, each once, and the documents none of them already opens.
func watchFiringEvidence(
    documents: [WatchFiringDocument],
    items: [WatchFiringItem]
)
    -> (items: [WatchFiringItem], documents: [WatchFiringDocument]) {
    var seen: Set<String> = []
    let unique = items.filter { !$0.id.isEmpty && !$0.docId.isEmpty && seen.insert("\($0.docId)\u{0}\($0.id)").inserted }
    let covered = Set(unique.map(\.docId))
    return (unique, documents.filter { !covered.contains($0.id) })
}

/// What re-stamping every stopped watch did, in one line.
func watchRestampSummary(_ report: WatchRestampReport) -> String {
    let resumed = report.restamped.count(where: \.resumed)
    let done = String(localized: "Re-stamped \(report.restamped.count), resumed \(resumed).")
    guard !report.refused.isEmpty else { return done }
    return done + " " + String(localized: "\(report.refused.count) refused and left paused.")
}

// MARK: - The watch's own hook

/// What the hook's status line says: its state, its last delivery or error.
func watchHookFacts(_ hook: WatchHook) -> [String] {
    var facts: [String] = []
    if hook.awaitingOwner {
        facts.append(String(localized: "Supplied by the agent; it receives nothing until you confirm it."))
    } else {
        if hook.suspended {
            facts.append(String(localized: "Suspended after a day of failed deliveries. Save it again to resume."))
        }
        facts.append(
            hook.lastDeliveryAt.map {
                String(localized: "Last delivery \($0.formatted(date: .abbreviated, time: .shortened))")
            } ?? String(localized: "Nothing delivered yet")
        )
    }
    if let error = hook.lastError { facts.append(String(localized: "Last error: \(error)")) }
    if hook.previousSecretSigning {
        facts.append(String(localized: "The previous secret also signs until a day after it was replaced."))
    }
    return facts
}

/// The connection a Claude task asks Omnesis through.
func watchAskConnectionName(_ hook: WatchHook, choices: [WatchAskConnection]) -> String {
    guard let grantId = hook.askGrantId else { return String(localized: "this watch's connection") }
    return choices.first { $0.grantId == grantId }?.name ?? String(localized: "a connection that is no longer connected")
}

/// Where the hook form sends firings: the app that asked, or a hook of the watch's own.
enum WatchDestinationChoice: String, CaseIterable, Identifiable {
    case app, claudeTask, signed

    var id: String {
        rawValue
    }

    init(_ hook: WatchHook?) {
        switch hook?.format {
        case "claude_task": self = .claudeTask
        case "signed": self = .signed
        default: self = .app
        }
    }

    func title(app: String) -> String {
        switch self {
        case .app: String(localized: "\(app), the app that asked")
        case .claudeTask: String(localized: "Claude scheduled task")
        case .signed: String(localized: "Signed webhook")
        }
    }
}

/// The wake outbox of an agent integration, read as a delivery: an accepted
/// wake is a received one.
func watchOutboxReceipt(_ outbox: SubscriptionFiringDetail.Outbox) -> WatchDeliveryReceipt {
    switch outbox.status {
    case "delivered": WatchDeliveryReceipt(state: "delivered", deliveredAt: outbox.acceptedAt)
    case "failed": WatchDeliveryReceipt(state: "gave_up")
    default: WatchDeliveryReceipt(state: "sending")
    }
}

extension WatchFiringItem {
    /// An item's id is unique within its document only.
    var evidenceKey: String {
        "\(docId)\u{0}\(id)"
    }
}
