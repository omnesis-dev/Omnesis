// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import SwiftUI

/// Two policy texts compared line by line: removed lines in red with a minus, added lines in green
/// with a plus, the old and new line numbers beside each, the changed characters of a replaced line
/// emphasized, and long unchanged stretches collapsed to a count. Long lines wrap. A comparison
/// longer than one page pages through its changes, so none is hidden.
struct DesktopPolicyDiffView: View {
    let before: String
    let after: String
    var label = "Privacy policy changes"
    @State private var page = 0

    var body: some View {
        let diff = DesktopPolicyDiff.page(before: before, after: after, page: page)
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            Text(Self.summary(diff)).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                .accessibilityIdentifier("policy-diff-summary")
            LazyVStack(alignment: .leading, spacing: 0) {
                ForEach(Array(diff.rows.enumerated()), id: \.offset) { _, row in
                    DesktopPolicyDiffRow(row: row)
                }
            }
            .padding(.vertical, DesktopDesignTokens.Space.xSmall)
            .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
            .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
            .accessibilityElement(children: .contain)
            .accessibilityLabel(label)
            .accessibilityIdentifier("policy-diff")
            if diff.totalPages > 1 {
                HStack(spacing: DesktopDesignTokens.Space.small) {
                    Button("Previous changes") { page = max(0, diff.page - 1) }.disabled(diff.page == 0)
                    Text("Page \(diff.page + 1) of \(diff.totalPages)")
                        .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                    Button("Next changes") { page = min(diff.totalPages - 1, diff.page + 1) }
                        .disabled(diff.page + 1 >= diff.totalPages)
                }
                .buttonStyle(DesktopButtonStyle())
            }
        }
        .onChange(of: after) { page = 0 }
        .onChange(of: before) { page = 0 }
    }

    /// "3 lines added, 1 removed", or that nothing changed.
    static func summary(_ diff: DesktopPolicyDiff.Page) -> String {
        switch (diff.added, diff.removed) {
        case (0, 0): "No changes."
        case (let added, 0): added == 1 ? "1 line added." : "\(added) lines added."
        case (0, let removed): removed == 1 ? "1 line removed." : "\(removed) lines removed."
        case let (added, removed): "\(added) \(added == 1 ? "line" : "lines") added, \(removed) removed."
        }
    }
}

private struct DesktopPolicyDiffRow: View {
    let row: DesktopPolicyDiff.Row

    var body: some View {
        switch row {
        case let .omitted(count):
            Text(count == 1 ? "1 unchanged line" : "\(count) unchanged lines")
                .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, DesktopDesignTokens.Space.xSmall)
                .background(DesktopTheme.surface)
        case let .line(line):
            HStack(alignment: .firstTextBaseline, spacing: 0) {
                number(line.oldLine)
                number(line.newLine)
                Text(Self.marker(line.kind)).frame(width: 18).foregroundStyle(Self.ink(line.kind)).accessibilityHidden(true)
                Text(Self.text(line)).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.trailing, DesktopDesignTokens.Space.medium)
            }
            .font(.system(size: 12, design: .monospaced))
            .padding(.vertical, 1)
            .background(Self.background(line.kind))
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Self.spoken(line))
        }
    }

    private func number(_ value: Int?) -> some View {
        Text(value.map(String.init) ?? "").foregroundStyle(DesktopTheme.tertiary)
            .frame(width: 40, alignment: .trailing).padding(.trailing, DesktopDesignTokens.Space.small)
            .accessibilityHidden(true)
    }

    static func marker(_ kind: DesktopPolicyDiff.Kind) -> String {
        switch kind {
        case .add: "+"
        case .remove: "−"
        case .same: " "
        }
    }

    static func ink(_ kind: DesktopPolicyDiff.Kind) -> Color {
        switch kind {
        case .add: DesktopTheme.success
        case .remove: DesktopTheme.danger
        case .same: DesktopTheme.tertiary
        }
    }

    static func background(_ kind: DesktopPolicyDiff.Kind) -> Color {
        switch kind {
        case .add: DesktopTheme.success.opacity(0.12)
        case .remove: DesktopTheme.dangerSurface
        case .same: .clear
        }
    }

    /// The line's text, with the characters that changed on a replaced line emphasized.
    static func text(_ line: DesktopPolicyDiff.Line) -> AttributedString {
        guard let spans = line.visibleSpans else { return AttributedString(line.text.isEmpty ? " " : line.text) }
        var result = AttributedString()
        for span in spans {
            var part = AttributedString(span.value)
            if span.kind != .same {
                part.backgroundColor = line.kind == .add ? DesktopTheme.success.opacity(0.3) : DesktopTheme.danger.opacity(0.25)
                part.font = .system(size: 12, weight: .semibold, design: .monospaced)
            }
            result += part
        }
        return result.characters.isEmpty ? AttributedString(" ") : result
    }

    static func spoken(_ line: DesktopPolicyDiff.Line) -> String {
        switch line.kind {
        case .add: "Added, new line \(line.newLine ?? 0): \(line.text)"
        case .remove: "Removed, old line \(line.oldLine ?? 0): \(line.text)"
        case .same: "Unchanged, line \(line.newLine ?? 0): \(line.text)"
        }
    }
}
