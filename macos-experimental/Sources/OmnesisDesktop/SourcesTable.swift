// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import SwiftUI

/// The connected sources as a table with the browser's columns: the source, its state, how much it
/// holds, how much search can already find, when it last collected, its newest item and the computer
/// collecting it. Rows keep a stable order so a live table never jumps; each opens its source's page
/// and carries the same actions menu as a right click.
struct DesktopSourcesTable<Actions: View>: View {
    typealias Line = DesktopSourcesTableLine
    typealias Column = DesktopSourcesTableColumn
    let lines: [Line]
    let open: (DesktopSource) -> Void
    @ViewBuilder let actions: (DesktopSource) -> Actions
    @State private var width: CGFloat = 0

    var body: some View {
        let columns = Column.fitting(width)
        VStack(spacing: 0) {
            // Measures the width the page offers, not the table's own width: the table's fixed
            // columns would otherwise hold it as wide as its first layout and push the page sideways.
            Color.clear.frame(maxWidth: .infinity).frame(height: 0)
                .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
            DesktopRowGroup {
                header(columns)
                DesktopRowSeparator()
                ForEach(lines) { line in
                    DesktopSourcesTableRow(line: line, columns: columns, open: { open(line.row.source) }) {
                        actions(line.row.source)
                    }
                    if line.id != lines.last?.id { DesktopRowSeparator() }
                }
            }
        }
        // Let the width probe receive a narrower proposal before the old columns drop out.
        .frame(minWidth: 0, maxWidth: .infinity)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("sources-table")
    }

    private func header(_ columns: [Column]) -> some View {
        HStack(spacing: Column.spacing) {
            Text("Source").frame(minWidth: Column.sourceMinimum, maxWidth: .infinity, alignment: .leading)
            ForEach(columns, id: \.self) { column in
                Text(column.title).frame(width: column.width, alignment: column.trailing ? .trailing : .leading)
            }
            Color.clear.frame(width: Column.menuWidth, height: 1)
        }
        .font(DesktopDesignTokens.Typography.metadata.weight(.medium))
        .foregroundStyle(DesktopTheme.secondary)
        .lineLimit(1)
        .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 8)
        .accessibilityHidden(true)
    }
}

private struct DesktopSourcesTableRow<Actions: View>: View {
    typealias Line = DesktopSourcesTableLine
    typealias Column = DesktopSourcesTableColumn
    let line: Line
    let columns: [Column]
    let open: () -> Void
    @ViewBuilder let actions: () -> Actions
    @State private var hovered = false

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.xSmall) {
            cells
            ForEach(line.progress.indices, id: \.self) { index in
                Text(line.progress[index])
                    .font(DesktopDesignTokens.Typography.metadata.monospacedDigit())
                    .foregroundStyle(DesktopTheme.secondary)
                    .padding(.leading, 24 + DesktopDesignTokens.Space.medium)
                    .accessibilityHidden(true)
            }
        }
        .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 9)
        .background(hovered ? DesktopTheme.hover : Color.clear, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium))
        .contentShape(Rectangle())
        .onTapGesture(perform: open)
        .onHover { hovered = $0 }
        .contextMenu { actions() }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(accessibilitySummary)
        .accessibilityAddTraits(.isButton)
        .accessibilityAction(named: "Open", open)
        .accessibilityIdentifier("source-row-\(line.row.source.id)")
    }

    private var cells: some View {
        HStack(spacing: Column.spacing) {
            HStack(spacing: DesktopDesignTokens.Space.medium) {
                DesktopIdentityIcon(art: line.row.art, size: 24)
                VStack(alignment: .leading, spacing: 2) {
                    Text(line.row.name).font(DesktopDesignTokens.Typography.body.weight(.medium)).lineLimit(1)
                    if let account = line.row.account {
                        Text(account).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                            .lineLimit(1).truncationMode(.middle).help(account)
                    }
                }
            }
            .frame(minWidth: Column.sourceMinimum, maxWidth: .infinity, alignment: .leading)
            ForEach(columns, id: \.self) { column in cell(column).frame(
                width: column.width,
                alignment: column.trailing ? .trailing : .leading
            ) }
            Menu { actions() } label: {
                Image(systemName: "ellipsis.circle").font(.system(size: 15)).foregroundStyle(DesktopTheme.secondary)
            }
            .menuStyle(.borderlessButton).menuIndicator(.hidden).frame(width: Column.menuWidth)
            .accessibilityLabel("Actions for \(line.row.name)")
            .accessibilityIdentifier("source-actions-\(line.row.source.id)")
        }
    }

    @ViewBuilder private func cell(_ column: Column) -> some View {
        switch column {
        case .state:
            if let state = line.state { DesktopStatusBadge(kind: state.kind, label: state.label, compact: true) } else { quiet(nil) }
        case .count:
            ViewThatFits(in: .horizontal) {
                value(line.count).fixedSize()
                value(line.count.map { String($0.prefix { $0 != " " }) })
            }
            .help(line.count ?? "")
        case .indexed: value(line.indexed)
        case .lastSync: quiet(line.lastSync)
        case .lastActivity: quiet(line.lastActivity)
        case .collectedBy: quiet(line.collectedBy)
        }
    }

    private func value(_ text: String?) -> some View {
        Text(text ?? "—").font(DesktopDesignTokens.Typography.secondary.monospacedDigit())
            .foregroundStyle(text == nil ? DesktopTheme.decorative : DesktopTheme.ink).lineLimit(1)
    }

    private func quiet(_ text: String?) -> some View {
        Text(text ?? "—").font(DesktopDesignTokens.Typography.secondary)
            .foregroundStyle(text == nil ? DesktopTheme.decorative : DesktopTheme.secondary).lineLimit(1).truncationMode(.tail)
    }

    private var accessibilitySummary: String {
        var parts = [line.row.name]
        if let account = line.row.account { parts.append(account) }
        if let state = line.state { parts.append(state.label) }
        parts.append(contentsOf: line.progress)
        if let count = line.count { parts.append(count) }
        if let indexed = line.indexed { parts.append("\(indexed) searchable") }
        if let lastSync = line.lastSync { parts.append("collected \(lastSync)") }
        if let lastActivity = line.lastActivity { parts.append("newest item \(lastActivity)") }
        parts.append("collected by \(line.collectedBy)")
        return parts.joined(separator: ", ")
    }
}

/// One source as the table shows it.
struct DesktopSourcesTableLine: Identifiable {
    let row: DesktopSourceRow
    let progress: [String]
    let state: (kind: DesktopStatusKind, label: String)?
    let count: String?
    let indexed: String?
    let lastSync: String?
    let lastActivity: String?
    let collectedBy: String
    var id: String {
        row.id
    }
}

/// The table's columns after the source itself, in order.
enum DesktopSourcesTableColumn: CaseIterable {
    case state, count, indexed, lastSync, lastActivity, collectedBy

    var title: String {
        switch self {
        case .state: "State"
        case .count: "Items"
        case .indexed: "Searchable"
        case .lastSync: "Last collected"
        case .lastActivity: "Newest item"
        case .collectedBy: "Collected by"
        }
    }

    var width: CGFloat {
        switch self {
        case .state: 132
        case .count: 96
        case .indexed: 76
        case .lastSync: 104
        case .lastActivity: 104
        case .collectedBy: 112
        }
    }

    var trailing: Bool {
        self == .count || self == .indexed
    }

    /// Narrow windows drop the columns people need least first; the source and its state stay.
    static func fitting(_ width: CGFloat) -> [DesktopSourcesTableColumn] {
        var columns = allCases
        let dropOrder: [DesktopSourcesTableColumn] = [.lastActivity, .indexed, .collectedBy, .lastSync, .count]
        for column in dropOrder where needed(columns) > width {
            columns.removeAll { $0 == column }
        }
        return columns
    }

    static let sourceMinimum: CGFloat = 170
    static let menuWidth: CGFloat = 28
    static let spacing: CGFloat = DesktopDesignTokens.Space.medium

    private static func needed(_ columns: [DesktopSourcesTableColumn]) -> CGFloat {
        let fixed = columns.reduce(0) { $0 + $1.width + spacing }
        return sourceMinimum + fixed + menuWidth + spacing + 2 * (DesktopDesignTokens.Space.medium + DesktopDesignTokens.Space.xSmall)
    }
}
