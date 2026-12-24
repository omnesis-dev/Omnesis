// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// What changed between two texts of a policy, line by line: removed lines, added lines and the
/// unchanged ones around them, with the changed characters of a replaced line marked.
@available(iOS 17.0, *)
struct PrivacyPolicyDiffView: View {
    private struct Request: Hashable {
        let before: String
        let after: String
        let page: Int
    }

    /// Texts up to this size compare within a frame; longer ones compare off the main thread.
    private static let immediateLimit = 8000

    let before: String
    let after: String

    @State private var pageIndex = 0
    @State private var result: PrivacyPolicyDiff.Page?

    init(before: String, after: String) {
        self.before = before
        self.after = after
        let immediate = before.utf8.count + after.utf8.count <= Self.immediateLimit
        _result = State(initialValue: immediate ? PrivacyPolicyDiff.page(before: before, after: after) : nil)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            if let result {
                if result.added == 0, result.removed == 0 {
                    Text(String(localized: "These texts are the same."))
                        .padding(Theme.Spacing.lg)
                        .foregroundStyle(Theme.textSecondary)
                } else {
                    legend(result)
                    LazyVStack(alignment: .leading, spacing: 0) {
                        ForEach(Array(result.rows.enumerated()), id: \.offset) { _, row in
                            PrivacyPolicyDiffRow(row: row)
                        }
                    }
                    if result.totalPages > 1 { pages(result) }
                }
            } else {
                LoadingSkeleton(style: .detail, label: String(localized: "Comparing…")).padding(Theme.Spacing.lg)
            }
        }
        .padding(.bottom, Theme.Spacing.sm)
        .frame(maxWidth: .infinity, alignment: .leading)
        // The colour of a changed line reaches both edges of its group.
        .listRowInsets(EdgeInsets())
        .task(id: Request(before: before, after: after, page: pageIndex)) {
            let (before, after, page) = (before, after, pageIndex)
            let fresh = await Task.detached(priority: .userInitiated) {
                PrivacyPolicyDiff.page(before: before, after: after, page: page)
            }.value
            if !Task.isCancelled { result = fresh }
        }
    }

    private func legend(_ result: PrivacyPolicyDiff.Page) -> some View {
        HStack(spacing: Theme.Spacing.md) {
            Text(String(localized: "Added \(result.added)")).foregroundStyle(Theme.success)
            Text(String(localized: "Removed \(result.removed)")).foregroundStyle(Theme.danger)
        }
        .font(.subheadline.weight(.medium))
        .monospacedDigit()
        .padding(.horizontal, Theme.Spacing.lg)
        .padding(.top, Theme.Spacing.md)
    }

    private func pages(_ result: PrivacyPolicyDiff.Page) -> some View {
        HStack {
            Button(String(localized: "Previous")) { pageIndex = result.page - 1 }
                .disabled(result.page == 0)
            Spacer()
            Text(String(localized: "Page \(result.page + 1) of \(result.totalPages)"))
                .foregroundStyle(Theme.textSecondary)
                .monospacedDigit()
            Spacer()
            Button(String(localized: "Next")) { pageIndex = result.page + 1 }
                .disabled(result.page + 1 >= result.totalPages)
        }
        .font(.subheadline)
        .buttonStyle(.borderless)
        .padding(.horizontal, Theme.Spacing.lg)
        .frame(minHeight: Theme.tapTarget)
    }
}

@available(iOS 17.0, *)
private struct PrivacyPolicyDiffRow: View {
    let row: PrivacyPolicyDiff.Row

    var body: some View {
        switch row {
        case .omitted(let count):
            Text(String(localized: "\(count) unchanged lines"))
                .scaledFont(size: 12)
                .foregroundStyle(Theme.textMuted)
                .padding(.vertical, Theme.Spacing.xs)
                .frame(maxWidth: .infinity)
                .background(Theme.bgTertiary)
        case .line(let line):
            HStack(alignment: .firstTextBaseline, spacing: Theme.Spacing.sm) {
                Text(line.kind.marker)
                    .foregroundStyle(line.kind.tint)
                    .frame(width: 10)
                    .accessibilityHidden(true)
                text(line)
                    .foregroundStyle(line.kind == .same ? Theme.textSecondary : Theme.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .scaledFont(size: 12, design: .monospaced)
            .padding(.horizontal, Theme.Spacing.lg)
            .padding(.vertical, 3)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(line.kind == .same ? Theme.bgSecondary : line.kind.tint.opacity(0.12))
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(line.kind.spoken + ": " + line.text)
        }
    }

    private func text(_ line: PrivacyPolicyDiff.Line) -> Text {
        guard let spans = line.visibleSpans else { return Text(verbatim: line.text) }
        var marked = AttributedString()
        for span in spans {
            var part = AttributedString(span.value)
            if span.kind != .same { part.backgroundColor = line.kind.tint.opacity(0.35) }
            marked.append(part)
        }
        return Text(marked)
    }
}

@available(iOS 17.0, *)
extension PrivacyPolicyDiff.Kind {
    fileprivate var marker: String {
        switch self {
        case .same: " "
        case .add: "+"
        case .remove: "−"
        }
    }

    fileprivate var tint: Color {
        switch self {
        case .same: Theme.textMuted
        case .add: Theme.success
        case .remove: Theme.danger
        }
    }

    fileprivate var spoken: String {
        switch self {
        case .same: String(localized: "Unchanged")
        case .add: String(localized: "Added")
        case .remove: String(localized: "Removed")
        }
    }
}

#endif
