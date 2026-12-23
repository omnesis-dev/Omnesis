// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Queries against the gateway's databases, with results read row by row.
struct DebugSqlView: View {
    private enum Sheet: Hashable, Identifiable {
        case tables, history, row(Int)

        var id: Self {
            self
        }
    }

    @Environment(AppStore.self) private var store
    @State var editor: SqlEditor
    @State private var sheet: Sheet?
    @State private var naming = false
    @State private var name = ""
    @FocusState private var editing: Bool

    var body: some View {
        DebugScreen(title: DebugText.sql) {
            Choices(options: DebugStore.choices, selection: Binding(get: { editor.store }, set: editor.select))
            TextField(DebugText.query, text: $editor.sql, axis: .vertical)
                .lineLimit(4 ... 12)
                .scaledFont(size: 14, design: .monospaced)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .keyboardType(.asciiCapable)
                .focused($editing)
                .padding(Theme.Spacing.md)
                .background(Theme.bgSecondary, in: .rect(cornerRadius: Theme.Radius.medium))
                .overlay { RoundedRectangle(cornerRadius: Theme.Radius.medium).stroke(Theme.border, lineWidth: 1) }
            HStack(spacing: Theme.Spacing.xl) {
                Button(DebugText.tables) { sheet = .tables }
                Button(DebugText.historySaved) { sheet = .history }
            }
            .frame(minHeight: 36)
            actions
            if let error = editor.error { Notice(Self.message(for: error), tint: Theme.danger) }
            if let result = editor.result { results(result) }
        }
        .scrollDismissesKeyboard(.interactively)
        .task(id: editor.store) {
            editor.gateway = SqlEditor.Gateway(
                query: { database, sql in try await store.debug { try await $0.query(database, sql: sql) } },
                tables: { database in try await store.debug { try await $0.catalog(database) } }
            )
            if editor.tables.isEmpty { await editor.loadTables() }
        }
        .onDisappear { editor.cancel() }
        .sheet(item: $sheet) { sheet in
            switch sheet {
            case .tables: SqlTablesSheet(editor: editor)
            case .history: SqlHistorySheet(editor: editor)
            case .row(let index):
                if let result = editor.result, result.rows.indices.contains(index) {
                    RowSheet(number: index + 1, columns: result.columns, cells: result.rows[index])
                }
            }
        }
        .alert(DebugText.saveQuery, isPresented: $naming) {
            TextField(DebugText.queryName, text: $name)
            Button(DebugText.save) { editor.save(as: name) }.disabled(name.filled == nil)
            Button(DebugText.cancel, role: .cancel) {}
        }
    }

    private var actions: some View {
        HStack(spacing: Theme.Spacing.lg) {
            if editor.running {
                Button(DebugText.cancel, role: .cancel, action: editor.cancel).buttonStyle(.bordered)
                ProgressView()
                Secondary(DebugText.running)
            } else {
                Button(DebugText.run) {
                    editing = false
                    editor.run()
                }
                .buttonStyle(.borderedProminent)
                Button(DebugText.saveCurrent) {
                    name = ""
                    naming = true
                }
            }
        }
        .disabled(!editor.running && !editor.canRun)
    }

    @ViewBuilder
    private func results(_ result: Database.Result) -> some View {
        SectionTitle(DebugText.results)
        Secondary(DebugText.rowsMs(DebugFormat.number(result.rowCount), DebugFormat.decimal(result.timing)))
        if result.rows.isEmpty {
            EmptyNote(DebugText.noRows)
        } else {
            HStack(spacing: Theme.Spacing.xl) {
                ShareLink(item: CsvExport(result: result), preview: SharePreview("query.csv")) { Text(DebugText.shareCsv) }
                ShareLink(item: JsonExport(result: result), preview: SharePreview("query.json")) { Text(DebugText.shareJson) }
            }
            .frame(minHeight: 36)
        }
        if result.truncated {
            Notice(DebugText.rowCap(DebugFormat.number(result.rowCap ?? result.rows.count)), tint: Theme.warning)
        }
        ForEach(result.rows.indices, id: \.self) { index in
            RowCard(columns: result.columns, cells: result.rows[index]) { sheet = .row(index) }
        }
    }

    /// What went wrong with a query, in the database's own words where it has some.
    static func message(for error: Error) -> String {
        guard let gateway = error as? GatewayClient.Error else { return GatewayErrorView.classify(error).detail(for: "run the query") }
        if gateway == .notFound { return DebugText.unsupportedBody }
        guard case .serverError(let status, let body) = gateway else {
            return GatewayErrorView.classify(error).detail(for: "run the query")
        }
        if status == 503 || gateway.gatewayCode == "QUEUE_FULL" { return DebugText.queryBusy }
        if status == 504 { return DebugText.queryTimeout }
        return GatewayClient.errorMessage(from: body).filled ?? DebugText.error
    }
}

extension DebugStore {
    static var choices: [(value: DebugStore, label: String)] {
        [(.sqlite, DebugText.storeSqlite), (.analytics, DebugText.storeAnalytics)]
    }
}

/// One row read down rather than across: the first column names it, a few more follow.
struct RowCard: View {
    private static let maxCell = 160

    let columns: [String]
    let cells: [JSONValue]
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            DebugCard {
                CardTitle(cells.first.map(text) ?? "", chevron: true)
                ForEach(Array(zip(columns, cells).enumerated().dropFirst().prefix(4)), id: \.offset) { _, field in
                    Fact(field.0, text(field.1)).lineLimit(3)
                }
            }
        }
        .buttonStyle(.plain)
    }

    private func text(_ cell: JSONValue) -> String {
        String(cell.cellText.prefix(Self.maxCell))
    }
}

/// Every column of one row, in full.
struct RowSheet: View {
    let number: Int
    let columns: [String]
    let cells: [JSONValue]

    var body: some View {
        DebugSheet(title: DebugText.rowN(DebugFormat.number(number))) {
            ForEach(Array(zip(columns, cells).enumerated()), id: \.offset) { _, field in
                VStack(alignment: .leading, spacing: Theme.Spacing.xs) {
                    Secondary(field.0)
                    CodeBlock(field.1.cellText)
                }
            }
        }
    }
}

struct SqlHistorySheet: View {
    @Environment(\.dismiss) private var dismiss
    let editor: SqlEditor

    var body: some View {
        DebugSheet(title: DebugText.historySaved) {
            SectionTitle(DebugText.saved)
            if editor.book.saved.isEmpty { Secondary(DebugText.noSaved) }
            ForEach(editor.book.saved, id: \.name) { query in
                HStack {
                    pick(query.sql) {
                        VStack(alignment: .leading, spacing: 2) {
                            BodyText(query.name)
                            Secondary(query.sql).lineLimit(2)
                        }
                    }
                    Button { editor.forget(query.name) } label: {
                        Image(systemName: "trash").foregroundStyle(Theme.textSecondary).frame(width: 44, height: 44)
                    }
                    .accessibilityLabel("\(DebugText.delete): \(query.name)")
                }
            }
            SectionTitle(DebugText.recent)
            if editor.book.recent.isEmpty { Secondary(DebugText.noRecent) }
            ForEach(editor.book.recent, id: \.self) { sql in
                pick(sql) {
                    Text(sql)
                        .scaledFont(size: 13, design: .monospaced)
                        .foregroundStyle(Theme.textPrimary)
                        .multilineTextAlignment(.leading)
                        .lineLimit(3)
                }
            }
        }
    }

    private func pick(_ sql: String, @ViewBuilder label: () -> some View) -> some View {
        Button {
            editor.sql = sql
            dismiss()
        } label: {
            label().frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(.rect)
        }
        .buttonStyle(.plain)
    }
}

private struct SqlTablesSheet: View {
    let editor: SqlEditor

    var body: some View {
        DebugSheet(title: DebugText.tables) {
            Secondary(DebugText.insertHint)
            if editor.tables.isEmpty { Secondary(DebugText.noTables) }
            ForEach(editor.tables) { table in
                Disclosure(table.tableName) {
                    insert(table.tableName, "")
                    ForEach(table.columns, id: \.name) { insert($0.name, $0.type) }
                }
            }
        }
    }

    private func insert(_ name: String, _ type: String) -> some View {
        Button { editor.insert(name) } label: {
            HStack {
                Image(systemName: "plus.circle").foregroundStyle(Theme.accent)
                Fact(name, type, tint: Theme.textSecondary)
            }
            .frame(minHeight: 44)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }
}

/// A result as a file to share, written only once the owner picks where it goes.
private struct CsvExport: Transferable {
    let result: Database.Result

    static var transferRepresentation: some TransferRepresentation {
        DataRepresentation(exportedContentType: .commaSeparatedText) { Data($0.result.csv.utf8) }
            .suggestedFileName("query.csv")
    }
}

private struct JsonExport: Transferable {
    let result: Database.Result

    static var transferRepresentation: some TransferRepresentation {
        DataRepresentation(exportedContentType: .json) { Data($0.result.json.utf8) }
            .suggestedFileName("query.json")
    }
}
#endif
