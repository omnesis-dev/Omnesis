// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
import Observation

struct DesktopSourceHealth: Decodable, Identifiable {
    struct Progress: Decodable {
        let total: Double?
        let processed: Double?
        let percentComplete: Double?
        let message: String?

        let phase: String?

        private var counts: (processed: Double, total: Double)? {
            guard let total, let processed, total.isFinite, processed.isFinite,
                  total > 0, (0 ... total).contains(processed) else { return nil }
            return (processed, total)
        }

        var fraction: Double? {
            if let counts { return counts.processed / counts.total }
            if let percentComplete, percentComplete.isFinite, (0 ... 100).contains(percentComplete) {
                return percentComplete / 100
            }
            return nil
        }

        /// What the pass is doing, in the source's own words. A phone may write them as the message or the
        /// phase; a collector's phase is a code such as "bootstrap".
        private var stage: String? {
            let words = [message, phase].map { $0?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "" }
            if !words[0].isEmpty { return words[0] }
            return words[1].first?.isUppercase == true ? words[1] : nil
        }

        var label: String {
            let number = FloatingPointFormatStyle<Double>.number.precision(.fractionLength(0))
            let count: String?
            if let counts {
                count = "\(counts.processed.formatted(number)) of \(counts.total.formatted(number))"
            } else if let fraction {
                count = fraction.formatted(.percent.precision(.fractionLength(0)))
            } else if let processed, processed.isFinite, processed > 0, total == nil || total == 0 {
                count = "\(processed.formatted(number)) so far"
            } else {
                count = nil
            }
            let text = [stage, count].compactMap { $0 }.joined(separator: " · ")
            return text.isEmpty ? "Starting…" : text
        }
    }

    var collectionProgress: String? {
        guard state == "syncing" else { return nil }
        return progress?.label ?? "Starting…"
    }

    /// A device's pass has its own total. Never present one member's fraction as the whole source's.
    var collectionReports: [DesktopSourceHealth] {
        if let members, !members.isEmpty { return members.map(\.standing) }
        return [standing]
    }

    private enum CodingKeys: String, CodingKey {
        case sourceId, deviceId, providerId, state, lastSyncAt, progress, notices, members, errorMessage, erroredAt, remediation, unitName
        case currency
    }

    /// While this device collects: what it said before that, which this attempt has yet to prove or end.
    /// At most one report; an array because a value cannot hold itself.
    private var before: [DesktopSourceHealth] = []

    /// This report with what the same devices said before they began to collect.
    func following(_ last: DesktopSourceHealth?) -> DesktopSourceHealth {
        var next = self
        if state == "syncing", let last { next.before = last.state == "syncing" ? last.before : [last] }
        next.members = members?.map { member in
            member.following(last?.members?.first { $0.deviceId == member.deviceId })
        }
        return next
    }

    /// The report that says what is wrong. A new attempt does not mean that a problem is over, so what
    /// failed still stands until the attempt ends or brings something in. An attempt needs a sign-in to
    /// start, so a lost one is over by then.
    private var standing: DesktopSourceHealth {
        guard state == "syncing", let before = before.first, !needsAccessRecovery, !before.needsSignIn,
              before.failed || before.needsAccessRecovery else { return self }
        return before.state == "error" && (progress?.processed ?? 0) > 0 ? self : before
    }

    struct Notice: Decodable, Identifiable {
        let kind: String
        let severity: String
        let title: String
        let detail: String?
        let steps: [String]?
        /// The answers the notice asks its owner for.
        var actions: DesktopNoticeActions?
        var decisions: [DesktopWaitingDecision] {
            actions?.decisions ?? []
        }

        var id: String {
            kind + ":" + title
        }
    }

    struct Remediation: Decodable {
        struct Access: Decodable { let status: String
            let checkedAt: String
            let scopeDigest: String
            let target: String
        }

        let summary: String
        let steps: [String]
        let actions: [DesktopPermissionAction]?
        let access: Access?
        /// The program the person lists in a privacy setting, when the remedy names one.
        let executable: String?
        /// Whether the collector must restart once the person has acted.
        let restartRequired: Bool?
    }

    let sourceId: String
    let deviceId: String?
    /// The account that signs in, which several sources can share. Older gateways do not say.
    let providerId: String?
    let state: String
    let lastSyncAt: String?
    let progress: Progress?
    let notices: [Notice]?
    private(set) var members: [DesktopSourceHealth]?
    let errorMessage: String?
    let erroredAt: String?
    let remediation: Remediation?
    /// The provider's noun for one item, as the collecting device reported it.
    let unitName: String?
    /// Through when the source is known to be complete; older gateways do not say.
    let currency: DesktopSourceCurrency?
    /// The source has stopped moving, so its last completed sync does not mean that it is current.
    var isBehind: Bool {
        currency?.stopped == true && ["synced", "completed", "idle"].contains(state)
    }

    var needsAccessRecovery: Bool {
        ["permission-degraded", "background-access-missing"].contains(state) ||
            remediation?.access?.status == "denied" ||
            remediation?.actions?.isEmpty == false ||
            (notices ?? []).contains { ["permission-degraded", "background-access-missing"].contains($0.kind) }
    }

    var id: String {
        sourceId + ":" + (deviceId ?? "")
    }

    /// Older Apple collectors sent NSError descriptions, including the request URL and task identifiers.
    /// Match only a top-level transport error, never a nested cause of a refusal or a provider error.
    private static func urlErrorCode(_ message: String?) -> Int? {
        guard let message else { return nil }
        let prefix = message.hasPrefix("Error Domain=") ? "Error Domain=NSURLErrorDomain Code=" : "NSURLErrorDomain Code="
        guard message.hasPrefix(prefix) else { return nil }
        return Int(message.dropFirst(prefix.count).prefix { !$0.isWhitespace })
    }

    private static let offlineCodes: Set<Int> = [
        NSURLErrorNotConnectedToInternet, NSURLErrorNetworkConnectionLost, NSURLErrorCannotConnectToHost,
        NSURLErrorCannotFindHost, NSURLErrorDNSLookupFailed, NSURLErrorTimedOut,
    ]

    /// Older Android collectors forwarded the socket message, sometimes with its Java class.
    /// Accept only the whole transport diagnostic, never a provider refusal with a nested cause.
    private static func isInterruption(_ text: String) -> Bool {
        if let code = urlErrorCode(text) { return offlineCodes.contains(code) }
        if text.hasPrefix("java.net.ConnectException: ") || text.hasPrefix("java.net.UnknownHostException: ") {
            return true
        }
        if DesktopSourceErrorText.isOffline(text) { return true }
        guard text.hasPrefix("Failed to connect to ") else { return false }
        return text.range(of: #"^Failed to connect to [^\s/]*/[^\s/]+:\d+$"#, options: .regularExpression) != nil
    }

    private static let connectionGrace: TimeInterval = 30 * 60

    /// A legacy report has no retry count. Give a recent interruption one short window to clear.
    /// An undated report, structured remedy or independent failure always requires attention.
    var waitingForConnection: Bool {
        guard state == "error", remediation == nil, !needsAccessRecovery,
              let errorMessage, Self.isInterruption(errorMessage),
              let date = erroredAt.flatMap(DesktopSourceText.date),
              (0 ..< Self.connectionGrace).contains(Date().timeIntervalSince(date)) else { return false }
        return !(notices ?? []).contains {
            $0.severity == "error" && ($0.kind != "error" || $0.detail != errorMessage)
        }
    }

    var failed: Bool { state == "stale" || (state == "error" && !waitingForConnection) }

    // Older collectors reported a lost session as an error with a CLI remedy.
    // Use it only as a hint. The repair target always comes from the source and device roster.
    private static func suggestsSignIn(_ text: String) -> Bool {
        text.range(of: #"\bomnesis\s+sources\s+reauth(?:\s|$)"#, options: [.regularExpression, .caseInsensitive]) != nil
    }

    static func safeText(_ text: String) -> String {
        ownerText(text) ?? text
    }

    /// The report in words its owner can use, or nothing when it is shown as the device wrote it.
    static func ownerText(_ text: String) -> String? {
        if let plain = DesktopSourceErrorText.plain(text) { return plain }
        if suggestsSignIn(text) { return "Sign in again to resume collection." }
        if text.range(of: #"\bomnesis\s+keyring\s+"#, options: [.regularExpression, .caseInsensitive]) != nil {
            return "Unlock the keyring on the computer collecting this source."
        }
        if text.range(of: #"\bomnesis\s+broker\s+"#, options: [.regularExpression, .caseInsensitive]) != nil {
            return "Check the account linked to this source in your broker."
        }
        // Other commands can be quoted, introduced by "run", or printed as a bare example.
        let command = #"(?:\b[Rr]un\s+|['"`‘“])omnesis\s+[a-z-]+|\bomnesis\s+(?:sources|tls|cloud)\s+"#
        if text.range(of: command, options: .regularExpression) != nil {
            return "Check this source on the computer collecting it."
        }
        if isInterruption(text) {
            return "The device couldn’t connect. Check its network. Omnesis tries again by itself."
        }
        guard text.contains("NSURLErrorDomain Code=") || text.contains("java.net.") ||
            text.contains("Failed to connect to ") else { return nil }
        return "The device couldn’t complete the request. Check its connection."
    }

    static func ownerSteps(_ steps: [String]) -> [String] {
        steps.filter(DesktopSourceErrorText.isStep).map(safeText)
    }

    var displayError: String? { errorMessage.map(Self.safeText) }

    /// The reason of a plain failure as the device wrote it.
    var rawReason: String? {
        notices?.first { $0.severity == "error" }?.detail ?? errorMessage
    }

    /// Older gateways have structured remedies but no composed notices yet.
    var displayNotices: [Notice] {
        // An empty list clears old errors. Only older gateways omit the list.
        if let notices {
            let retrying = waitingForConnection
            return notices.map { notice in
                if retrying, notice.kind == "error", notice.detail == errorMessage {
                    return Self.retryNotice
                }
                return Notice(
                    kind: notice.kind, severity: notice.severity, title: Self.safeText(notice.title),
                    detail: notice.detail.map(Self.safeText), steps: notice.steps.map(Self.ownerSteps),
                    actions: notice.actions
                )
            }
        }
        if waitingForConnection { return [Self.retryNotice] }
        if let remediation {
            return [Notice(
                kind: "error", severity: "error", title: Self.safeText(remediation.summary),
                detail: nil, steps: Self.ownerSteps(remediation.steps)
            )]
        }
        if let errorMessage = displayError, !errorMessage.isEmpty {
            return [Notice(kind: "error", severity: "error", title: "Collection needs attention", detail: errorMessage, steps: nil)]
        }
        return []
    }

    /// The notices that only inform. One that asks for an answer is shown with its device's dates.
    var collectionNotes: [Notice] {
        displayNotices.filter(\.decisions.isEmpty)
    }

    private static let retryNotice = Notice(
        kind: "error", severity: "info", title: "Waiting for a connection",
        detail: "The device couldn’t connect. Sync will retry automatically.", steps: nil
    )

    var title: String {
        switch state {
        case _ where remediation?.access?.status == "denied": "Collection access needs attention"
        case "idle": "Waiting for first sync"
        case "syncing": "Collecting information"
        case "synced", "completed": "Last sync complete"
        case "paused": "Paused"
        case "needs-auth": "Sign-in needed"
        case "auth-expiring": "Sign-in expires soon"
        case "rate-limited": "Waiting to retry"
        case "permission-degraded": "Some access is missing"
        case "background-access-missing": "Background access needed"
        case "unavailable": "Device unavailable"
        case "stale": "Data feed needs attention"
        case "error": waitingForConnection ? Self.retryNotice.title : "Needs attention"
        default: "Status unavailable"
        }
    }

    var needsSignIn: Bool {
        if state == "needs-auth" { return true }
        guard state == "error" else { return false }
        if Self.suggestsSignIn(errorMessage ?? "") { return true }
        if let remediation, Self.suggestsSignIn(remediation.summary) || remediation.steps.contains(where: Self.suggestsSignIn) {
            return true
        }
        return (notices ?? []).contains { notice in
            notice.kind == "needs-auth" || Self.suggestsSignIn(notice.title) ||
                Self.suggestsSignIn(notice.detail ?? "") || notice.steps?.contains(where: Self.suggestsSignIn) == true
        }
    }

    /// The sign-in is about to run out, and collection goes on until it does.
    var signInExpires: Bool {
        state == "auth-expiring" || (state == "syncing" && before.first?.state == "auth-expiring")
    }

    /// Whether the source stopped until its owner does something.
    var needsAttention: Bool {
        if needsSignIn || needsAccessRecovery || state == "stale" { return true }
        return collectionReports.contains { $0.needsSignIn || $0.needsAccessRecovery || $0.failed }
    }

    var lastSyncDate: Date? {
        lastSyncAt.flatMap(DesktopSourceText.date)
    }
}

extension DesktopAPI {
    func sourceHealth() async throws -> [DesktopSourceHealth] {
        let page: Rows<DesktopSourceHealth> = try await request("GET", "admin/sync/status")
        return page.items
    }
}

@MainActor @Observable
final class DesktopSourceHealthMonitor {
    private(set) var statuses: [String: DesktopSourceHealth] = [:]
    private(set) var failure: String?
    private(set) var loaded = false
    private(set) var revision = 0
    /// A pre-activation snapshot can still be missing a new source or describe it as paused.
    private(set) var awaitingActivation: Set<String> = []
    var onUpdate: (() -> Void)?
    private var generation = UUID()
    /// The connection the shown reports came from; a refresh on the same one keeps them on screen.
    private var reported: ObjectIdentifier?
    private var retryingInitialHealth = false
    /// Reads are numbered as they start, so an answer that comes after a later read's is dropped.
    private var started = 0
    private var published = 0

    init(initialStatuses: [DesktopSourceHealth] = []) {
        statuses = Dictionary(initialStatuses.map { ($0.sourceId, $0) }, uniquingKeysWith: { _, latest in latest })
        loaded = !initialStatuses.isEmpty
    }

    func checkActivatedSources(_ ids: Set<String>) {
        awaitingActivation.formUnion(ids)
    }

    func invalidate(clear: Bool = false) {
        awaitingActivation = []
        generation = UUID()
        loaded = false
        reported = nil
        retryingInitialHealth = false
        if clear {
            statuses = [:]
            failure = nil
        }
    }

    /// One aggregate request while the source list is visible; an old connection
    /// cannot publish after cancellation or mark retained reports as current. Observing the same
    /// connection again, as returning to the app does, keeps its current reports shown until the
    /// next one replaces them, so nothing on screen goes back to checking.
    func observe(api: DesktopAPI?, refreshInterval: Duration = .seconds(5)) async {
        let requestGeneration = UUID()
        generation = requestGeneration
        let identity = api.map(ObjectIdentifier.init)
        if identity == nil || identity != reported {
            retryingInitialHealth = false
            statuses = [:]
            failure = nil
            loaded = false
        }
        reported = identity
        guard let api else { return }
        while !Task.isCancelled, generation == requestGeneration {
            do {
                guard try await read(api, for: requestGeneration) else { return }
            } catch {
                guard !Task.isCancelled, generation == requestGeneration else { return }
                // A failed recheck must immediately invalidate retained success. Only an
                // initial read with no prior evidence gets a silent retry.
                retryingInitialHealth = !loaded && failure == nil && !retryingInitialHealth
                if !retryingInitialHealth {
                    failure = "Omnesis can’t reach your library right now. It keeps trying."
                    onUpdate?()
                }
            }
            let delay = retryingInitialHealth ? min(.seconds(3), refreshInterval) : refreshInterval
            do { try await Task.sleep(for: delay) } catch { return }
        }
    }

    /// Reads the reports now rather than at the next interval, after an action that changes them. What
    /// goes wrong is left to the observation, which reads again shortly.
    func refresh(api: DesktopAPI) async {
        guard reported == ObjectIdentifier(api) else { return }
        _ = try? await read(api, for: generation)
    }

    /// Publishes the current reports. Returns false once this observation is over.
    private func read(_ api: DesktopAPI, for requestGeneration: UUID) async throws -> Bool {
        started += 1
        let number = started
        let rows = try await api.sourceHealth()
        guard !Task.isCancelled, generation == requestGeneration else { return false }
        guard number > published else { return true }
        published = number
        statuses = Dictionary(
            rows.map { ($0.sourceId, $0.following(statuses[$0.sourceId])) }, uniquingKeysWith: { _, latest in latest }
        )
        awaitingActivation = []
        retryingInitialHealth = false
        failure = nil
        loaded = true
        revision += 1
        onUpdate?()
        return true
    }
}
