// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Observation

/// The query editor: the text, the query that is running, and what it answered.
@MainActor
@Observable
final class SqlEditor {
    /// The reads the editor makes, as a seam so it runs in tests without a gateway.
    struct Gateway {
        var query: (DebugStore, String) async throws -> Database.Result
        var tables: (DebugStore) async throws -> [Database.Table]
    }

    private(set) var store: DebugStore
    var sql: String
    private(set) var running = false
    private(set) var result: Database.Result?
    private(set) var error: Error?
    private(set) var book: QueryBook
    private(set) var tables: [Database.Table] = []

    @ObservationIgnored var gateway: Gateway?
    @ObservationIgnored private let books: QueryBooks
    @ObservationIgnored private var query: Task<Void, Never>?

    var canRun: Bool {
        !running && sql.filled != nil
    }

    init(store: DebugStore, sql: String? = nil, books: QueryBooks = QueryBooks(), result: Database.Result? = nil) {
        self.store = store
        self.sql = sql ?? store.starterQuery
        self.books = books
        self.result = result
        book = books.read(store)
    }

    /// Text the owner wrote stays; only an untouched starter query follows the database.
    func select(_ store: DebugStore) {
        guard store != self.store else { return }
        cancel()
        if sql == self.store.starterQuery { sql = store.starterQuery }
        self.store = store
        result = nil
        error = nil
        tables = []
        book = books.read(store)
    }

    func run() {
        guard canRun, let gateway else { return }
        let (store, sql) = (store, sql)
        change { $0.ran(sql) }
        running = true
        error = nil
        query = Task {
            do {
                let answer = try await gateway.query(store, sql)
                guard !Task.isCancelled else { return }
                result = answer
            } catch {
                guard !Task.isCancelled else { return }
                result = nil
                if !DebugLoader<Void>.isCancellation(error) { self.error = error }
            }
            running = false
        }
    }

    /// Drops the request and stops waiting for its answer.
    func cancel() {
        query?.cancel()
        query = nil
        running = false
    }

    /// The table list only helps writing a query, so failing to read it is not reported.
    func loadTables() async {
        let store = store
        let found = try? await gateway?.tables(store)
        if store == self.store, let found { tables = found.sortedForReading }
    }

    func insert(_ name: String) {
        sql = SqlText.appending(name, to: sql)
    }

    func save(as name: String) {
        change { $0.save(sql, as: name) }
    }

    func forget(_ name: String) {
        change { $0.forget(name) }
    }

    private func change(_ edit: (inout QueryBook) -> Void) {
        edit(&book)
        books.write(book, for: store)
    }
}
