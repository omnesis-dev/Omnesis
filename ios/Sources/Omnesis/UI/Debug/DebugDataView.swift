// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The tables of the gateway's databases.
struct DebugDataView: View {
    @Environment(AppStore.self) private var store
    @State var database = DebugStore.sqlite
    @State var tables = DebugLoader<[Database.Table]>()
    @State private var filter = ""

    var body: some View {
        DebugScreen(title: DebugText.data, refresh: { await load(clear: false) }, content: {
            Choices(options: DebugStore.choices, selection: $database)
            FilterField(label: DebugText.filterTables, text: $filter)
            DebugLoaded(load: tables, what: "load the tables", retry: { await load(clear: false) }, content: {
                let shown = (tables.value ?? []).matching(filter)
                if shown.isEmpty { EmptyNote(DebugText.noTables) }
                ForEach(shown) { table in
                    DebugLink(route: .table(database, table.tableName)) { card(table) }
                }
            })
        })
        .loadOnce(tables) { await load(clear: false) }
        .onChange(of: database) { Task { await load(clear: true) } }
    }

    private func load(clear: Bool) async {
        await tables.load(clear: clear) { try await store.debug { try await $0.catalog(database).sortedForReading } }
    }

    private func card(_ table: Database.Table) -> some View {
        DebugCard {
            CardTitle(table.displayName?.filled ?? table.tableName, chevron: true) {
                // A table of the gateway's own belongs to no source, so it has no icon to show.
                if let sourceId = table.sourceId, store.sourceLabel(forSourceId: sourceId) != nil {
                    SourceIconView(sourceId: sourceId, store: store, size: 18)
                }
            }
            if table.displayName?.filled != nil { Secondary(table.tableName) }
            if let description = table.description?.filled { Secondary(description).lineLimit(2) }
            Fact(DebugText.rows, DebugFormat.number(table.recordCount))
        }
    }
}

/// One table: what it holds, how it grows, and its latest rows.
struct DebugTableView: View {
    @Environment(AppStore.self) private var store
    let database: DebugStore
    let name: String
    @State var table = DebugLoader<Database.TableDetail>()
    @State var activity = DebugLoader<Database.TableActivity>()
    @State private var openRow: OpenRow?

    private struct OpenRow: Identifiable {
        let id: Int
    }

    var body: some View {
        DebugScreen(title: name, refresh: load) {
            DebugLoaded(load: table, what: "load this table", retry: load, content: {
                if let detail = table.value { content(detail) }
            })
        }
        .loadOnce(table, load)
        .sheet(item: $openRow) { row in
            if let detail = table.value, detail.sampleRows.indices.contains(row.id) {
                RowSheet(number: row.id + 1, columns: detail.sampleColumns, cells: detail.sampleRows[row.id])
            }
        }
    }

    private func load() async {
        async let detail: Void = table.load { try await store.debug { try await $0.table(database, name: name) } }
        async let days: Void = activity.load { try await store.debug { try await $0.tableActivity(database, name: name) } }
        _ = await (detail, days)
    }

    @ViewBuilder
    private func content(_ detail: Database.TableDetail) -> some View {
        let info = detail.catalog
        facts(info)
        if let points = activity.value?.points { ingest(points) }
        DebugCard {
            Disclosure("\(DebugText.schema) · \(DebugFormat.number(info.columns.count))") {
                ForEach(info.columns, id: \.name) { column in
                    Fact(column.name, column.type)
                    if let description = column.description?.filled { Secondary(description) }
                }
            }
        }
        if !info.exampleQueries.isEmpty {
            DebugCard {
                Disclosure(DebugText.starterQueries) {
                    ForEach(info.exampleQueries, id: \.self) { sql in
                        CodeBlock(sql)
                        LinkRow(title: DebugText.openInSql, route: .sql(database, sql))
                    }
                }
            }
        }
        SectionTitle(DebugText.recentRows)
        if detail.sampleRows.isEmpty { EmptyNote(DebugText.noRowsYet) }
        ForEach(detail.sampleRows.indices, id: \.self) { index in
            RowCard(columns: detail.sampleColumns, cells: detail.sampleRows[index]) { openRow = OpenRow(id: index) }
        }
    }

    private func facts(_ info: Database.Table) -> some View {
        DebugCard {
            CardTitle(info.displayName?.filled ?? info.tableName)
            if let description = info.description?.filled { Secondary(description) }
            Fact(DebugText.rows, DebugFormat.number(info.recordCount))
            if let sourceId = info.sourceId { Fact(DebugText.owner, store.sourceLabel(forSourceId: sourceId) ?? sourceId) }
            if !info.primaryKey.isEmpty { Fact(DebugText.primaryKey, info.primaryKey.joined(separator: ", ")) }
            if let date = info.earliestDate { Fact(DebugText.earliest, DebugFormat.day(text: date)) }
            if let date = info.latestDate { Fact(DebugText.latest, DebugFormat.day(text: date)) }
            LinkRow(
                title: DebugText.openInSql,
                route: .sql(database, "SELECT * FROM \(SqlText.identifier(info.tableName)) LIMIT 50")
            )
        }
    }

    private func ingest(_ points: [Database.ActivityPoint]) -> some View {
        DebugCard {
            CardTitle(DebugText.ingest)
            if points.contains(where: { $0.count >= 1 }) {
                Bars(points.map { Double($0.count) }, label: DebugText.ingest)
                HStack {
                    Secondary(DebugFormat.day(text: points.first?.day ?? ""))
                    Spacer()
                    Secondary(DebugFormat.day(text: points.last?.day ?? ""))
                }
            } else {
                Secondary(DebugText.noActivity)
            }
        }
    }
}
#endif
