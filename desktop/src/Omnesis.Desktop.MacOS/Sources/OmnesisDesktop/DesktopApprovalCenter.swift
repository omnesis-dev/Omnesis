// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Omnesis
import SwiftUI

/// A computer on the owner's Tailscale network asking to join (`GET /admin/tailscale/join-requests`).
struct DesktopTailscaleJoinRequest: Decodable, Equatable, Identifiable, Sendable {
    let id: String
    let name: String
    let machine: String
    let os: String?
    let login: String
    /// ISO 8601, as the gateway sends it.
    let requestedAt: String
    let expiresAt: String

    var expiry: Date? {
        desktopISODate(expiresAt)
    }
}

/// A watch whose assistant asked to change what it does when it fires.
struct DesktopWatchChange: Equatable, Identifiable, Sendable {
    let watchId: String
    let changeId: String
    let name: String
    var id: String {
        watchId
    }
}

/// What the gateway runs, as `GET /status` says: which approval lists exist and how a watch
/// decision is sent.
struct DesktopApprovalFeatures: Equatable, Sendable {
    /// The gateway has its own Tailscale device, whose join requests wait for the owner.
    var tailscale = false
    /// Watches are on in Omnesis Lab.
    var watches = false
    /// Image Understanding is on in Omnesis Lab. Without it nothing about the content of pictures shows.
    var imageUnderstanding = false
    var capabilities: GatewayCapabilities?

    struct Status: Decodable {
        struct Lab: Decodable { let watches: Bool?, imageUnderstanding: Bool? }
        let tailscaleEmbed: Bool?
        let lab: Lab?
        let capabilities: GatewayCapabilities?
    }

    init(
        tailscale: Bool = false, watches: Bool = false, imageUnderstanding: Bool = false, capabilities: GatewayCapabilities? = nil
    ) {
        self.tailscale = tailscale
        self.watches = watches
        self.imageUnderstanding = imageUnderstanding
        self.capabilities = capabilities
    }

    init(_ status: Status) {
        self.init(
            tailscale: status.tailscaleEmbed == true, watches: status.lab?.watches == true,
            imageUnderstanding: status.lab?.imageUnderstanding == true, capabilities: status.capabilities
        )
    }
}

/// A multi-topic poll can finish after a signal has already delivered a newer list. Keep the
/// newest successful read per kind so a slow poll cannot withdraw a fresh notification.
struct DesktopApprovalReads {
    private var next = 0
    private var displayed: [DesktopApprovalKind: Int] = [:]

    mutating func begin() -> Int {
        next += 1
        return next
    }

    mutating func accept<T>(_ rows: [T]?, for kind: DesktopApprovalKind, read: Int) -> [T]? {
        guard let rows, read > displayed[kind, default: 0] else { return nil }
        displayed[kind] = read
        return rows
    }

    /// Reads that began before now are older than what the app itself just changed.
    mutating func supersede(_ kind: DesktopApprovalKind) {
        displayed[kind] = begin()
    }
}

/// Everything waiting for the owner's answer: answers an assistant may not receive until approved,
/// assistants asking to connect, devices asking to join, and watches an assistant asked for or
/// asked to change. The store hands it each new connection through `follow(_:)`; while the app
/// runs (menu-bar item included, with or without a window) it keeps the lists current itself,
/// through the gateway's signal stream when it can hold one and by reading on a schedule always.
///
/// Every Mac that uses the library runs its own centre with its own credential, so each one
/// notifies, any one can decide, and each withdraws its notification once the item stops waiting.
@MainActor @Observable
final class DesktopApprovalCenter {
    private(set) var answers: [PrivacyApprovalSummary] = []
    private(set) var canConnectFirstAssistant = false
    private(set) var connections: [AccessPendingRequest] = []
    private(set) var deviceRequests: [GatewayPairingApprovalRequest] = []
    private(set) var joinRequests: [DesktopTailscaleJoinRequest] = []
    private(set) var watchRequests: [PrivacySubscriptionApprovalSummary] = []
    private(set) var watchChanges: [DesktopWatchChange] = []
    var features = DesktopApprovalFeatures()
    private(set) var working: Set<String> = []
    var failure: String?
    /// The lists of requests whose last read failed: they may lack one that waits.
    private var unread: Set<DesktopApprovalTopic> = []
    /// What the library offers could not be read, so a list it has may not have been asked for.
    private var featuresUnread = false
    /// The item a notification, the sidebar or an arrival asked to open, until its page takes it.
    private(set) var opening: DesktopApprovalTarget?
    /// Grows with every list applied, so a page waiting to open an item looks again.
    private(set) var revision = 0

    /// Whether following a connection also keeps it current. Stores that do not start the runtime leave it off.
    var pollsAutomatically = false
    var notifier: any DesktopApprovalNotifying = DesktopApprovalNotifications.shared
    /// Whether Omnesis is the app in front, where an arrival shows in the window at once.
    var isFrontmost: @MainActor () -> Bool = { NSApp?.isActive ?? false }
    /// Shows the sidebar place an opened item belongs to. The store sets it.
    var showDestination: (@MainActor (DesktopStore.Destination) -> Void)?

    /// What has been announced, by announcement key, so an item is announced once.
    private var seen: Set<String> = []
    /// The kinds whose first list has arrived; what that first list holds was already waiting, so it
    /// is never announced.
    private var baselined: Set<DesktopApprovalKind> = []
    private var context: DesktopAPIContext?
    private var watchTask: Task<Void, Never>?
    private var signalTask: Task<Void, Never>?
    private var lastSignal: Date?
    private var featuresRead: Date?
    private var reads = DesktopApprovalReads()

    /// Whether something may wait that no list shows.
    var unchecked: Bool {
        !unread.isEmpty || featuresUnread
    }

    var assistantCount: Int {
        answers.count + connections.count + watchRequests.count + watchChanges.count
    }

    var deviceCount: Int {
        deviceRequests.count + joinRequests.count
    }

    var count: Int {
        assistantCount + deviceCount
    }

    /// Every waiting item, in the order notifications name them.
    var waiting: [DesktopApprovalTarget] {
        connections.map { DesktopApprovalTarget(kind: .connection, id: $0.id) }
            + answers.map { DesktopApprovalTarget(kind: .answer, id: $0.id) }
            + deviceRequests.map { DesktopApprovalTarget(kind: .device, id: $0.requestId) }
            + joinRequests.map { DesktopApprovalTarget(kind: .tailscaleJoin, id: $0.id) }
            + watchRequests.map { DesktopApprovalTarget(kind: .watchRequest, id: $0.id) }
            + watchChanges.map { DesktopApprovalTarget(kind: .watchChange, id: $0.watchId) }
    }

    /// Whether `target` still waits, as far as is known: until its list was read, nothing says otherwise.
    func stillWaits(_ target: DesktopApprovalTarget) -> Bool {
        !baselined.contains(target.kind) || waiting.contains(target)
    }

    /// Whether the signal stream delivered a frame recently enough to count as alive.
    func signalsHealthy(now: Date = Date()) -> Bool {
        lastSignal.map { now.timeIntervalSince($0) < DesktopApprovalSignalStream.staleAfter } ?? false
    }

    // MARK: Following a connection

    /// Forgets everything learned through the previous connection and, when polling, keeps the lists
    /// current through `context` until the next one.
    func follow(_ context: DesktopAPIContext?) {
        watchTask?.cancel()
        signalTask?.cancel()
        watchTask = nil
        signalTask = nil
        reset()
        self.context = context
        guard pollsAutomatically, let context else { return }
        signalTask = Task { [weak self] in
            await DesktopApprovalSignalStream.follow(api: context.api) { signal in
                await self?.receive(signal, context: context)
            } onClosed: {
                self?.lastSignal = nil
            }
        }
        watchTask = Task { [weak self] in
            while !Task.isCancelled, context.isCurrent {
                guard let self else { return }
                await self.refresh(context: context)
                do { try await Task.sleep(for: .seconds(self.pollInterval())) } catch { return }
            }
        }
    }

    /// How long until the next scheduled read. The signals make changes arrive at once; the
    /// schedule catches expiry, which the gateway does not signal, and covers a stream that is down.
    func pollInterval(now: Date = Date()) -> Double {
        if signalsHealthy(now: now) { return count > 0 ? 30 : 120 }
        return count > 0 ? 5 : 30
    }

    func receive(_ signal: DesktopApprovalSignal, context: DesktopAPIContext) async {
        guard isCurrent(context) else { return }
        lastSignal = Date()
        switch signal {
        case .beat: break
        case .ready: await refresh(context: context, forceFeatures: true)
        case .changed(let topic): await refresh(context: context, topics: [topic], readsFeatures: false)
        }
    }

    private func reset() {
        answers = []
        canConnectFirstAssistant = false
        connections = []
        deviceRequests = []
        joinRequests = []
        watchRequests = []
        watchChanges = []
        features = DesktopApprovalFeatures()
        working = []
        seen = []
        baselined = []
        failure = nil
        unread = []
        featuresUnread = false
        opening = nil
        lastSignal = nil
        featuresRead = nil
    }

    // MARK: Applying lists

    /// Shows these lists as current, as a refresh would. A nil list was not read and keeps what is
    /// shown. Expired and decided items are left out; an item is announced only when it appears after
    /// the first list of its kind, and the notification of every item no longer listed is withdrawn.
    func apply(
        answers: [PrivacyApprovalSummary]? = nil,
        connections: [AccessPendingRequest]? = nil,
        deviceRequests: [GatewayPairingApprovalRequest]? = nil,
        joinRequests: [DesktopTailscaleJoinRequest]? = nil,
        watchRequests: [PrivacySubscriptionApprovalSummary]? = nil,
        watchChanges: [DesktopWatchChange]? = nil,
        now: Date = Date()
    ) {
        let millis = Int64(now.timeIntervalSince1970 * 1000)
        var supplied: Set<DesktopApprovalKind> = []
        if let answers {
            self.answers = answers.filter { $0.status == .pending && $0.expiresAt > millis }
            supplied.insert(.answer)
        }
        if let connections {
            self.connections = connections.filter { $0.expiresAt > millis }
            supplied.insert(.connection)
        }
        if let deviceRequests {
            // A device's approval that is still being written stays listed: it returns to waiting if it fails.
            self.deviceRequests = deviceRequests.filter {
                ($0.status == "pending" || $0.status == "approving") && $0.expiresAt > Double(millis)
            }
            supplied.insert(.device)
        }
        if let joinRequests {
            self.joinRequests = joinRequests.filter { ($0.expiry ?? .distantPast) > now }
            supplied.insert(.tailscaleJoin)
        }
        if let watchRequests {
            self.watchRequests = watchRequests.filter { $0.status == "pending" && $0.expiresAt > millis }
            supplied.insert(.watchRequest)
        }
        if let watchChanges {
            self.watchChanges = watchChanges
            supplied.insert(.watchChange)
        }
        let current = Set(waiting)
        notifier.withdraw(kinds: supplied, keeping: current.filter { supplied.contains($0.kind) })
        announce(quiet: supplied.subtracting(baselined))
        baselined.formUnion(supplied)
        revision += 1
    }

    /// What makes an item new: a watch's change is new again when its assistant asks for another one.
    private func announcementKey(_ target: DesktopApprovalTarget) -> String {
        if target.kind == .watchChange, let change = watchChanges.first(where: { $0.watchId == target.id }) {
            return "\(target.notificationIdentifier)#\(change.changeId)"
        }
        return target.notificationIdentifier
    }

    private func announce(quiet: Set<DesktopApprovalKind>) {
        let fresh = waiting.filter { !quiet.contains($0.kind) && !seen.contains(announcementKey($0)) }
        seen.formUnion(waiting.map(announcementKey))
        guard !fresh.isEmpty else { return }
        for target in fresh {
            notifier.post(target)
        }
        // An assistant asking to connect was started by the person a moment ago, often from this
        // Mac: with Omnesis in front, its request opens at once, like the portal's approval prompt.
        // Everything else waits behind the sidebar's row.
        if isFrontmost(), opening == nil, let connection = fresh.first(where: { $0.kind == .connection }) {
            open(connection)
        }
    }

    // MARK: Opening an item

    /// Shows `target`'s page: its sidebar place, then the item itself.
    func open(_ target: DesktopApprovalTarget) {
        opening = target
        showDestination?(target.kind.destination)
    }

    /// Goes to what waits: to the only item itself, or to the page that lists them all.
    func openWaiting() {
        if waiting.count == 1, let only = waiting.first { open(only) } else { showDestination?(.approvals) }
    }

    /// Hands the item waiting to be opened to the page that shows `kinds`. Before the first list of
    /// its kind arrives the item stays waiting; once that list is known, an item no longer in it was
    /// decided elsewhere or ran out of time, and the page says so.
    func takeOpening(_ kinds: Set<DesktopApprovalKind>) -> DesktopApprovalTarget? {
        guard let target = opening, kinds.contains(target.kind), baselined.contains(target.kind) else { return nil }
        opening = nil
        guard waiting.contains(target) else {
            failure = "That request was already answered or has expired."
            return nil
        }
        return target
    }

    // MARK: Reading

    /// Reads the lists of `topics` through `context`. The gateway's features are read first when
    /// `readsFeatures` allows and the last read is a minute old (`forceFeatures` reads them anyway):
    /// whether watches or the Tailscale device exist changes rarely.
    func refresh(
        context: DesktopAPIContext,
        topics: Set<DesktopApprovalTopic> = Set(DesktopApprovalTopic.allCases),
        readsFeatures: Bool = true,
        forceFeatures: Bool = false
    ) async {
        if readsFeatures, forceFeatures || featuresRead.map({ Date().timeIntervalSince($0) > 60 }) ?? true {
            let status: DesktopApprovalFeatures.Status? = try? await context.request("GET", "status")
            guard isCurrent(context) else { return }
            featuresUnread = status == nil
            if let status {
                features = DesktopApprovalFeatures(status)
                featuresRead = Date()
            }
        }
        let features = features
        // Each read is nil when its topic was not asked for or the read failed: that list keeps what it shows.
        let read = reads.begin()
        async let answerPage = topics.contains(.answers) ? Self.readAnswers(context) : nil
        async let overview = topics.contains(.access) ? Self.readAccess(context) : nil
        async let devicePage = topics.contains(.devices) ? Self.readDevices(context) : nil
        async let joins = topics.contains(.devices) ? Self.readJoins(context, enabled: features.tailscale) : nil
        async let watches = topics.contains(.watches) ? Self.readWatches(context, enabled: features.watches) : nil
        let (page, access, devices, joinList, watchLists) = await (answerPage, overview, devicePage, joins, watches)
        guard isCurrent(context) else { return }
        let failures: [(DesktopApprovalTopic, Bool)] = [
            (.answers, page == nil), (.access, access == nil), (.devices, devices == nil || joinList == nil),
            (.watches, watchLists?.requests == nil || watchLists?.changes == nil),
        ]
        for (topic, failed) in failures where topics.contains(topic) {
            if failed { unread.insert(topic) } else { unread.remove(topic) }
        }
        // Keep the Sources suggestion on the same accepted snapshot as pending assistants.
        let pending = reads.accept(access.map { $0.overview.pendingRequests ?? [] }, for: .connection, read: read)
        if pending != nil, let access { canConnectFirstAssistant = access.canConnectFirstAssistant }
        apply(
            answers: reads.accept(page?.approvals, for: .answer, read: read),
            connections: pending,
            deviceRequests: reads.accept(devices, for: .device, read: read),
            joinRequests: reads.accept(joinList, for: .tailscaleJoin, read: read),
            watchRequests: reads.accept(watchLists?.requests, for: .watchRequest, read: read),
            watchChanges: reads.accept(watchLists?.changes, for: .watchChange, read: read)
        )
    }

    private func isCurrent(_ context: DesktopAPIContext) -> Bool {
        !Task.isCancelled && context.isCurrent && (self.context === context || self.context == nil)
    }

    private static func readAnswers(_ context: DesktopAPIContext) async -> PrivacyApprovalPage? {
        try? await context.perform { try await Self.privacy($0).listApprovals(status: "pending", limit: 50) }
    }

    private static func readAccess(_ context: DesktopAPIContext) async -> DesktopAccessEnvelope? {
        try? await context.request("GET", "admin/access")
    }

    /// A library without an account has no such requests, and answers that there is no such list.
    private static func readDevices(_ context: DesktopAPIContext) async -> [GatewayPairingApprovalRequest]? {
        do { return try await context.perform { try await $0.admin.pairingApprovals() }.items }
        catch GatewayClient.Error.notFound { return [] } catch { return nil }
    }

    private static func readJoins(_ context: DesktopAPIContext, enabled: Bool) async -> [DesktopTailscaleJoinRequest]? {
        guard enabled else { return [] }
        struct Page: Decodable { let requests: [DesktopTailscaleJoinRequest] }
        let page: Page? = try? await context.request("GET", "admin/tailscale/join-requests")
        return page?.requests
    }

    struct WatchLists {
        let requests: [PrivacySubscriptionApprovalSummary]?
        let changes: [DesktopWatchChange]?
    }

    /// The watch requests and instruction changes, through the routes the portal's Watches page
    /// reads. Only the count of decisions says whether a change waits, so the watches are listed
    /// only then; a gateway without that count is asked for its watches directly.
    private static func readWatches(_ context: DesktopAPIContext, enabled: Bool) async -> WatchLists? {
        guard enabled else { return WatchLists(requests: [], changes: []) }
        let requests = try? await context.perform { api in
            try await Self.privacy(api).listSubscriptionApprovals(status: "pending", limit: 50).approvals
        }
        let changes: [DesktopWatchChange]? = try? await context.perform { api in
            let client = Self.watches(api)
            var decidable: Set<String>?
            do {
                let decisions = try await client.pendingDecisions()
                guard decisions.instructionChanges > 0 else { return [] }
                decidable = Set(decisions.watchIds)
            } catch GatewayClient.Error.notFound {
                decidable = nil
            }
            return try await client.listWatches().compactMap { watch in
                guard let change = watch.instructionsChange, decidable?.contains(watch.id) ?? true else { return nil }
                return DesktopWatchChange(watchId: watch.id, changeId: change.id, name: watch.name)
            }
        }
        return WatchLists(requests: requests, changes: changes)
    }
}

// MARK: - Deciding

@MainActor
extension DesktopApprovalCenter {
    /// Drops an item the owner just answered, before the lists are read again: the counts follow the
    /// answer at once, and a read that began before it cannot bring the item back.
    func answered(_ target: DesktopApprovalTarget) {
        switch target.kind {
        case .answer: answers.removeAll { $0.id == target.id }
        case .connection: connections.removeAll { $0.id == target.id }
        case .device: deviceRequests.removeAll { $0.requestId == target.id }
        case .tailscaleJoin: joinRequests.removeAll { $0.id == target.id }
        case .watchRequest: watchRequests.removeAll { $0.id == target.id }
        case .watchChange: watchChanges.removeAll { $0.watchId == target.id }
        }
        reads.supersede(target.kind)
        notifier.withdraw(kinds: [target.kind], keeping: Set(waiting.filter { $0.kind == target.kind }))
    }

    func decideAnswer(_ id: String, approve: Bool, context: DesktopAPIContext) async -> Bool {
        working.insert(id)
        defer { working.remove(id) }
        do {
            try await context.perform { api in
                if approve { _ = try await Self.privacy(api).approve(id: id) } else { _ = try await Self.privacy(api).deny(id: id) }
            }
            failure = nil
            answered(DesktopApprovalTarget(kind: .answer, id: id))
            await refresh(context: context, topics: [.answers], readsFeatures: false)
            return true
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { return false }
            failure = DesktopPlainFailure.message(error, fallback: approve
                ? "This answer could not be approved. It may have expired."
                : "This answer could not be declined. Try again.")
            await refresh(context: context, topics: [.answers], readsFeatures: false)
            return false
        }
    }

    /// How answering a device's request went.
    enum DeviceDecision: Equatable {
        case done
        /// The owner's passkey is needed first, on the library's secure page.
        case needsPasskey(URL)
        /// It was not answered; `failure` says why.
        case failed
    }

    /// Answers a device's request to join. `trustSignIn` also remembers the sign-in it used.
    func decideDevice(
        _ request: GatewayPairingApprovalRequest, approve: Bool, trustSignIn: Bool = false, context: DesktopAPIContext
    ) async -> DeviceDecision {
        working.insert(request.requestId)
        defer { working.remove(request.requestId) }
        do {
            try await context.perform { try await $0.admin.answerPairingRequest(request, approve: approve, trustSignIn: trustSignIn) }
            failure = nil
            answered(DesktopApprovalTarget(kind: .device, id: request.requestId))
            await refresh(context: context, topics: [.devices], readsFeatures: false)
            return .done
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { return .failed }
            if StepUpRefusal(error) == .required, let page = context.api.admin.approvalPage(requestId: request.requestId) {
                await refresh(context: context, topics: [.devices], readsFeatures: false)
                return .needsPasskey(page)
            }
            failure = DesktopPlainFailure.message(error, fallback: "\(request.name) could not be answered. It may have expired.")
            await refresh(context: context, topics: [.devices], readsFeatures: false)
            return .failed
        }
    }

    /// Answers a computer's request to join over Tailscale. Approving may ask for the owner's
    /// passkey, which opens in the system's sign-in sheet.
    /// Returns whether it was answered; when not, `failure` says why.
    @discardableResult
    func decideJoin(_ request: DesktopTailscaleJoinRequest, approve: Bool, context: DesktopAPIContext) async -> Bool {
        working.insert(request.id)
        defer { working.remove(request.id) }
        do {
            try await context.perform { api in
                var segmentCharacters = CharacterSet.urlPathAllowed
                segmentCharacters.remove("/")
                guard let segment = request.id.addingPercentEncoding(withAllowedCharacters: segmentCharacters),
                      let url = URL(string: "admin/tailscale/join-requests/\(segment)/decision", relativeTo: api.connection.url)?.absoluteURL
                else { throw DesktopAPIError.message("Omnesis received an invalid request path.") }
                var call = URLRequest(url: url)
                call.httpMethod = "POST"
                call.setValue("Bearer \(api.connection.token)", forHTTPHeaderField: "Authorization")
                call.setValue("application/json", forHTTPHeaderField: "Content-Type")
                call.setValue("application/json", forHTTPHeaderField: "Accept")
                call.httpBody = try JSONSerialization.data(withJSONObject: ["approve": approve])
                let session: any URLSessionLike = approve
                    ? DesktopStepUpSession(base: api.session, confirm: DesktopStepUpBrowser.confirm) : api.session
                let (_, response) = try await session.data(for: call)
                let status = (response as? HTTPURLResponse)?.statusCode ?? 0
                // 404: it ran out of time or was decided elsewhere; the refresh below drops it.
                guard (200 ..< 300).contains(status) || status == 404 else {
                    throw DesktopAPIError.refusal(status: status, code: nil, message: "Omnesis could not complete this request (\(status)).")
                }
            }
            failure = nil
            answered(DesktopApprovalTarget(kind: .tailscaleJoin, id: request.id))
            await refresh(context: context, topics: [.devices], readsFeatures: false)
            return true
        } catch {
            if !DesktopPlainFailure.isCancellation(error) {
                failure = DesktopStepUpMessage.pairing(error, device: "computer")
                    ?? DesktopPlainFailure.message(error, fallback: "\(request.name) could not be answered. It may have expired.")
            }
            await refresh(context: context, topics: [.devices], readsFeatures: false)
            return false
        }
    }

    /// Reads the lists a watch decision changed, after the decision page made it. `target` is the
    /// item, once it was decided.
    func watchDecided(_ target: DesktopApprovalTarget?, context: DesktopAPIContext) async {
        if let target { answered(target) }
        await refresh(context: context, topics: [.watches], readsFeatures: false)
    }

    static func privacy(_ api: DesktopAPI) -> PrivacyClient {
        PrivacyClient(baseURL: api.connection.url, token: api.connection.token, session: api.session)
    }

    static func watches(_ api: DesktopAPI) -> WatchesClient {
        WatchesClient(baseURL: api.connection.url, token: api.connection.token, session: api.session)
    }
}

/// The gateway's ISO 8601 time, with or without fractional seconds.
func desktopISODate(_ text: String) -> Date? {
    let fractional = ISO8601DateFormatter()
    fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return fractional.date(from: text) ?? ISO8601DateFormatter().date(from: text)
}
