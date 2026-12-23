// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

@MainActor
final class DebugSqlEditorTests: XCTestCase {
    private var books: QueryBooks!
    private let suite = "sql-editor-tests"

    override func setUp() async throws {
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defaults.removePersistentDomain(forName: suite)
        books = QueryBooks(defaults: defaults)
    }

    private func editor(
        sql: String? = nil,
        query: @escaping (DebugStore, String) async throws -> Database.Result = { _, _ in Database.Result() }
    )
        -> SqlEditor {
        let editor = SqlEditor(store: .sqlite, sql: sql, books: books)
        editor.gateway = SqlEditor.Gateway(query: query, tables: { _ in [] })
        return editor
    }

    private func settled(_ editor: SqlEditor) async {
        for _ in 0 ..< 1000 where editor.running {
            await Task.yield()
        }
        XCTAssertFalse(editor.running)
    }

    func testOnlyAnUntouchedStarterQueryFollowsTheDatabase() {
        let untouched = editor()
        untouched.select(.analytics)
        XCTAssertEqual(untouched.sql, DebugStore.analytics.starterQuery)

        let written = editor(sql: "SELECT 1")
        written.select(.analytics)
        XCTAssertEqual(written.sql, "SELECT 1")
    }

    func testAnAnswerIsShownAndTheQueryRemembered() async {
        let editor = editor(sql: "SELECT 1") { _, _ in Database.Result(columns: ["n"], rowCount: 1) }
        editor.run()
        await settled(editor)
        XCTAssertEqual(editor.result?.columns, ["n"])
        XCTAssertEqual(books.read(.sqlite).recent, ["SELECT 1"])
        XCTAssertEqual(books.read(.analytics).recent, [])
    }

    func testAFailureTakesTheEarlierResultAway() async {
        let editor = editor(sql: "SELECT 1") { _, sql in
            if sql == "SELECT 1" { return Database.Result(rowCount: 1) }
            throw GatewayClient.Error.serverError(status: 504, body: "")
        }
        editor.run()
        await settled(editor)
        editor.sql = "SELECT 2"
        editor.run()
        await settled(editor)
        XCTAssertNil(editor.result)
        XCTAssertEqual(editor.error as? GatewayClient.Error, .serverError(status: 504, body: ""))
    }

    func testACancelledQueryNeverLands() async {
        let editor = editor(sql: "SELECT 1") { _, _ in
            try? await Task.sleep(for: .milliseconds(20))
            return Database.Result(rowCount: 1)
        }
        editor.run()
        editor.cancel()
        XCTAssertFalse(editor.running)
        try? await Task.sleep(for: .milliseconds(60))
        XCTAssertNil(editor.result)
        XCTAssertNil(editor.error)
    }

    func testABlankQueryDoesNotRun() {
        let editor = editor(sql: " \n")
        editor.run()
        XCTAssertFalse(editor.running)
    }
}
