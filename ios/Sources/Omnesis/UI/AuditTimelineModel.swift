// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation

/// The four ledgers behind the Audit timeline, each paged on its own.
///
/// A ledger the gateway does not have (404: a gateway from before Direct
/// transcripts or before watch activity, or one with Watches off) is
/// unavailable rather than failed: it contributes nothing, its kind leaves
/// the selector, and every other ledger renders as usual. A ledger that
/// fails keeps its error to itself for the same reason.
@MainActor
@Observable
public final class AuditTimelineModel {
    public struct Page<Item: Sendable>: Sendable {
        public let items: [Item]
        public let nextCursor: String?

        public init(items: [Item], nextCursor: String?) {
            self.items = items
            self.nextCursor = nextCursor
        }
    }

    /// How each ledger is read. Reviews and activity are nil when the gateway
    /// has no Watches feature, so they are never asked.
    public struct Loaders: Sendable {
        public var answers: @Sendable (_ cursor: String?) async throws -> Page<PrivacyExchangePresentation>
        public var direct: @Sendable (_ limit: Int) async throws -> [DirectAuditSessionSummary]
        public var reviews: (@Sendable (_ cursor: String?) async throws -> Page<PrivacySubscriptionApprovalSummary>)?
        public var activity: (@Sendable (_ cursor: String?) async throws -> Page<WatchAgentActivity>)?

        public init(
            answers: @escaping @Sendable (_ cursor: String?) async throws -> Page<PrivacyExchangePresentation>,
            direct: @escaping @Sendable (_ limit: Int) async throws -> [DirectAuditSessionSummary],
            reviews: (@Sendable (_ cursor: String?) async throws -> Page<PrivacySubscriptionApprovalSummary>)? = nil,
            activity: (@Sendable (_ cursor: String?) async throws -> Page<WatchAgentActivity>)? = nil
        ) {
            self.answers = answers
            self.direct = direct
            self.reviews = reviews
            self.activity = activity
        }
    }

    public struct Stream {
        public internal(set) var entries: [AuditTimelineEntry] = []
        var paging = CursorPagingState()
        public internal(set) var loaded = false
        public internal(set) var error: Error?
        public internal(set) var unavailable = false
        /// A Direct list that came back at its limit: older sessions exist
        /// that no page can fetch.
        public internal(set) var capped = false

        public var partial: Bool {
            paging.countIsPartial || capped
        }

        /// An older page is being read.
        public var loadingMore: Bool {
            paging.isLoadingMore
        }

        /// Why the last older page could not be read, until the next attempt.
        public var loadMoreError: Error? {
            paging.paginationError
        }
    }

    /// The Direct list has no cursor; it returns this many newest sessions.
    public static let directLimit = 100
    public static let pageSize = 50

    private let loaders: Loaders
    let scope: WatchAuditScope?
    private(set) var streams: [AuditTimelineSource: Stream] = [:]

    public init(loaders: Loaders, scope: WatchAuditScope? = nil) {
        self.scope = scope
        self.loaders = loaders
    }

    #if DEBUG
    /// A model already holding what each ledger returned, for previews.
    init(preview streams: [AuditTimelineSource: Stream], loaders: Loaders = .unavailable, scope: WatchAuditScope? = nil) {
        self.scope = scope
        self.loaders = loaders
        self.streams = streams
    }
    #endif

    /// The ledgers this gateway is asked for.
    public var sources: [AuditTimelineSource] {
        var sources: [AuditTimelineSource] = scope == nil ? [.answer, .direct] : [.answer]
        if loaders.reviews != nil { sources.append(.reviews) }
        if loaders.activity != nil { sources.append(.watches) }
        return sources
    }

    public func stream(_ source: AuditTimelineSource) -> Stream {
        streams[source] ?? Stream()
    }

    /// The kinds the selector offers: a kind whose every ledger is
    /// unavailable is not one this gateway can show.
    public var kinds: [AuditTimelineKind] {
        let present = sources.filter { !stream($0).unavailable }
        return AuditTimelineKind.allCases.filter { kind in
            kind == .all || present.contains { $0.kind == kind }
        }
    }

    /// Every exchange loaded, newest first, for the reviews pinned on top.
    public var exchanges: [PrivacyExchangePresentation] {
        stream(.answer).entries.compactMap {
            if case .answer(let exchange) = $0.value { exchange } else { nil }
        }
    }

    public func activeSources(for kind: AuditTimelineKind) -> [AuditTimelineSource] {
        sources.filter { (kind == .all || $0.kind == kind) && !stream($0).unavailable }
    }

    public func window(for kind: AuditTimelineKind) -> AuditTimelineWindow {
        auditTimelineWindow(activeSources(for: kind).map { source in
            let state = stream(source)
            return AuditTimelineStream(
                source: source,
                entries: state.entries,
                hasMore: state.paging.canLoadMore,
                partial: state.partial
            )
        })
    }

    /// Every agent named anywhere in what is loaded.
    public var agents: [String] {
        agentChoices.map(\.name)
    }

    var agentChoices: [AuditAgentChoice] {
        auditAgentChoices(sources.flatMap { stream($0).entries }.filter { scope?.matches($0) ?? true })
    }

    public func isLoaded(_ kind: AuditTimelineKind) -> Bool {
        activeSources(for: kind).allSatisfy { stream($0).loaded }
    }

    // MARK: Loading

    /// Reads the first page of every ledger at once.
    public func refresh() async {
        await withTaskGroup(of: Void.self) { group in
            for source in sources {
                group.addTask { await self.refresh(source) }
            }
        }
    }

    public func refresh(_ source: AuditTimelineSource) async {
        var state = stream(source)
        let request = state.paging.beginRefresh()
        streams[source] = state
        do {
            let loaded = try await firstPage(source)
            state = stream(source)
            guard state.paging.owns(request) else { return }
            state.paging.finishRefresh(request, nextCursor: loaded.next)
            state.entries = loaded.entries
            state.capped = loaded.capped
            state.error = nil
            state.unavailable = false
            state.loaded = true
            streams[source] = state
        } catch {
            state = stream(source)
            guard state.paging.owns(request) else { return }
            state.paging.failRefresh(request)
            if (error as? GatewayClient.Error) == .notFound {
                state = Stream(loaded: true, unavailable: true)
            } else {
                state.error = privacyRefreshFailure(previous: state.error, caught: error)
                state.loaded = true
            }
            streams[source] = state
        }
    }

    /// Reads the next page of every ledger the window is waiting on.
    public func loadOlder(for kind: AuditTimelineKind) async {
        let next = window(for: kind).next
        await withTaskGroup(of: Void.self) { group in
            for source in next {
                group.addTask { await self.loadMore(source) }
            }
        }
    }

    private func loadMore(_ source: AuditTimelineSource) async {
        var state = stream(source)
        guard let request = state.paging.beginLoadMore() else { return }
        streams[source] = state
        do {
            let loaded = try await page(source, cursor: request.cursor)
            state = stream(source)
            guard state.paging.owns(request) else { return }
            let known = Set(state.entries.map(\.id))
            let fresh = loaded.entries.filter { !known.contains($0.id) }
            state.entries.append(contentsOf: fresh)
            state.paging.finishLoadMore(request, nextCursor: loaded.next, madeProgress: loaded.received)
            streams[source] = state
        } catch {
            state = stream(source)
            state.paging.failLoadMore(request, error: error)
            streams[source] = state
        }
    }

    /// What one read of a ledger brought back.
    private struct Loaded {
        let entries: [AuditTimelineEntry]
        let next: String?
        /// The page carried any row at all, before the timeline dropped any of
        /// them, which is what tells a cursor that advances from one that stalls.
        var received = false
        /// A Direct list that came back at its limit.
        var capped = false
    }

    private func firstPage(_ source: AuditTimelineSource) async throws -> Loaded {
        if source == .direct {
            let sessions = try await loaders.direct(Self.directLimit)
            return Loaded(
                entries: sessions.map(AuditTimelineEntry.direct),
                next: nil,
                capped: sessions.count >= Self.directLimit
            )
        }
        return try await page(source, cursor: nil)
    }

    /// One page of a cursor-paged ledger.
    private func page(_ source: AuditTimelineSource, cursor: String?) async throws -> Loaded {
        switch source {
        case .answer:
            let page = try await loaders.answers(cursor)
            return Loaded(
                entries: page.items.map(AuditTimelineEntry.answer),
                next: page.nextCursor,
                received: !page.items.isEmpty
            )
        case .reviews:
            guard let load = loaders.reviews else { throw GatewayClient.Error.notFound }
            let page = try await load(cursor)
            return Loaded(
                entries: page.items.map(AuditTimelineEntry.review),
                next: page.nextCursor,
                received: !page.items.isEmpty
            )
        case .watches:
            guard let load = loaders.activity else { throw GatewayClient.Error.notFound }
            let page = try await load(cursor)
            return Loaded(
                entries: page.items.filter(auditTimelineShowsActivity).map(AuditTimelineEntry.activity),
                next: page.nextCursor,
                received: !page.items.isEmpty
            )
        case .direct:
            return Loaded(entries: [], next: nil)
        }
    }
}

extension AuditTimelineModel.Loaders {
    /// Loaders for a gateway this app cannot reach: every ledger unavailable.
    static var unavailable: Self {
        Self(
            answers: { _ in throw GatewayClient.Error.notFound },
            direct: { _ in throw GatewayClient.Error.notFound },
            reviews: nil,
            activity: nil
        )
    }

    /// The paired gateway's ledgers. Reviews and activity are read only
    /// where the gateway offers Watches.
    public static func gateway(
        privacy: PrivacyClient,
        watches: WatchesClient?,
        watchesEnabled: Bool,
        watchId: String? = nil
    )
        -> Self {
        let pageSize = AuditTimelineModel.pageSize
        var loaders = Self(
            answers: { cursor in
                let page = try await privacy.listExchangeFeed(limit: pageSize, cursor: cursor)
                return AuditTimelineModel.Page(items: page.exchanges, nextCursor: page.nextCursor)
            },
            direct: { limit in try await privacy.listDirectSessions(limit: limit) },
            reviews: nil,
            activity: nil
        )
        guard watchesEnabled else { return loaders }
        loaders.reviews = { cursor in
            let page = try await privacy.listSubscriptionApprovals(status: nil, limit: pageSize, cursor: cursor)
            return AuditTimelineModel.Page(items: page.approvals, nextCursor: page.nextCursor)
        }
        if let watches {
            loaders.activity = { cursor in
                let page = try await watches.listAgentActivity(limit: pageSize, cursor: cursor, watchId: watchId)
                return AuditTimelineModel.Page(items: page.items, nextCursor: page.nextCursor)
            }
        }
        return loaders
    }
}
