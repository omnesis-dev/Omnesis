// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation

/// What a Debug screen knows about its value while it is read and re-read.
@MainActor
protocol DebugLoadState {
    var hasValue: Bool { get }
    var error: Error? { get }
    var loading: Bool { get }
}

extension DebugLoadState {
    /// The value shown is the last one that could be read.
    var stale: Bool {
        hasValue && error != nil
    }

    /// The gateway has no such route: it predates the feature, or has it switched off.
    var unsupported: Bool {
        !hasValue && error as? GatewayClient.Error == .notFound
    }
}

/// Reads and re-reads one value. A refresh that fails keeps the last value.
/// When loads overlap the newest one answers, so a read begun under a filter
/// that has since changed never lands under the new one.
@MainActor
@Observable
final class DebugLoader<Value>: DebugLoadState {
    private(set) var value: Value?
    private(set) var error: Error?
    private(set) var loading = false
    /// Counts the loads begun; an answer to anything but the newest is dropped.
    private(set) var generation = 0

    var hasValue: Bool {
        value != nil
    }

    init(_ value: Value? = nil, error: Error? = nil) {
        self.value = value
        self.error = error
    }

    /// With `clear`, the value shown no longer answers the question asked, so it goes at once.
    func load(clear: Bool = false, _ fetch: () async throws -> Value) async {
        generation += 1
        let mine = generation
        if clear {
            value = nil
            error = nil
        }
        loading = true
        do {
            let answer = try await fetch()
            guard mine == generation else { return }
            value = answer
            error = nil
        } catch {
            guard mine == generation else { return }
            // A screen that went away cancelled its own read; that is not a failure to show.
            if !Self.isCancellation(error) { self.error = error }
        }
        loading = false
    }

    /// Replaces the value with one derived from it, unless a load began since `generation`.
    func amend(since generation: Int, _ value: Value) {
        if generation == self.generation { self.value = value }
    }

    static func isCancellation(_ error: Error) -> Bool {
        error is CancellationError || (error as? URLError)?.code == .cancelled
    }
}

/// Pages through a list. Starting over drops whatever was in flight, so a page
/// of the previous filter never lands under the new one.
@MainActor
@Observable
final class DebugPager<Item: Decodable & Equatable & Sendable & Identifiable>: DebugLoadState {
    typealias Page = DebugListPage<Item>

    private let loader: DebugLoader<Page>
    private(set) var loadingMore = false
    private(set) var moreFailed = false

    var items: [Item] {
        loader.value?.items ?? []
    }

    var nextCursor: String? {
        loader.value?.nextCursor
    }

    var hasValue: Bool {
        loader.hasValue
    }

    var error: Error? {
        loader.error
    }

    var loading: Bool {
        loader.loading
    }

    init(_ items: [Item]? = nil, nextCursor: String? = nil, error: Error? = nil) {
        loader = DebugLoader(items.map { Page(items: $0, nextCursor: nextCursor) }, error: error)
    }

    func reload(clear: Bool = false, _ fetch: (_ cursor: String?) async throws -> Page) async {
        loadingMore = false
        moreFailed = false
        await loader.load(clear: clear) { try await fetch(nil) }
    }

    func loadMore(_ fetch: (_ cursor: String?) async throws -> Page) async {
        guard let shown = loader.value, let cursor = shown.nextCursor, !loadingMore, !loading else { return }
        let generation = loader.generation
        loadingMore = true
        moreFailed = false
        do {
            let page = try await fetch(cursor)
            guard generation == loader.generation else { return }
            var seen = Set(shown.items.map(\.id))
            let items = shown.items + page.items.filter { seen.insert($0.id).inserted }
            // A page that repeats what is shown would otherwise be offered forever.
            let next = items.count > shown.items.count && page.nextCursor != cursor ? page.nextCursor : nil
            loader.amend(since: generation, Page(items: items, nextCursor: next))
        } catch {
            guard generation == loader.generation else { return }
            moreFailed = !DebugLoader<Page>.isCancellation(error)
        }
        loadingMore = false
    }
}

/// Runs one of the owner's actions at a time and keeps why the last one did not happen.
@MainActor
@Observable
final class DebugAction {
    private(set) var running = false
    private(set) var error: Error?

    func run(_ action: () async throws -> Void) async {
        guard !running else { return }
        running = true
        error = nil
        do {
            try await action()
        } catch {
            if !DebugLoader<Void>.isCancellation(error) { self.error = error }
        }
        running = false
    }
}
