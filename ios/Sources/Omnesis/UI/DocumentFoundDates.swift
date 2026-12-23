// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

extension DocumentFoundDate {
    /// What the date resolved to: one date, both ends of a range, or the known
    /// end of an open one after its word. Nil when the gateway resolved nothing.
    func label(locale: Locale = .current) -> String? {
        let start = resolvedStart?.nilIfBlank.map { Self.format($0, locale: locale) }
        let end = resolvedEnd?.nilIfBlank.map { Self.format($0, locale: locale) }
        guard kind == "range" else { return start ?? end }
        if let start, let end { return "\(start) – \(end)" }
        guard let only = start ?? end else { return nil }
        return mod.map { "\(Self.word($0)) \(only)" } ?? only
    }

    private static func word(_ mod: String) -> String {
        switch mod {
        case "before": String(localized: "before")
        case "after": String(localized: "after")
        case "since": String(localized: "since")
        case "until": String(localized: "until")
        default: mod
        }
    }

    /// `2026`, `2026-08` or `2026-08-04` written at its own precision; anything else as it came.
    static func format(_ value: String, locale: Locale) -> String {
        let fields = value.split(separator: "-", omittingEmptySubsequences: false)
        let numbers = fields.compactMap { Int($0) }
        guard numbers.count == fields.count, (2 ... 3).contains(numbers.count) else { return value }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        let parts = DateComponents(
            calendar: calendar,
            year: numbers[0],
            month: numbers[1],
            day: numbers.count == 3 ? numbers[2] : 1
        )
        guard parts.isValidDate, let date = parts.date else { return value }
        var style = Date.FormatStyle(locale: locale, calendar: calendar, timeZone: .gmt).year().month(.abbreviated)
        if numbers.count == 3 { style = style.day() }
        return date.formatted(style)
    }
}

extension DocumentDetail {
    /// The device this copy came from, by name; nil unless several devices share the source.
    var deviceLabel: String? {
        streamId?.nilIfBlank.map { deviceName?.nilIfBlank ?? $0 }
    }

    /// The source's own relevance score as a whole percentage.
    var relevancePercent: Int? {
        guard case .object(let metadata) = metadata else { return nil }
        let score: Double
        switch metadata["relevanceScore"] {
        case .double(let value): score = value
        case .int(let value): score = Double(value)
        default: return nil
        }
        return (0 ... 1).contains(score) ? Int((score * 100).rounded()) : nil
    }
}

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The dates the gateway found in a document, each over the words it was read from.
@available(iOS 17.0, *)
struct DocumentFoundDatesSection: View {
    let dates: [DocumentFoundDate]

    var body: some View {
        let rows = dates.compactMap { date in date.label().map { (label: $0, words: date.text?.nilIfBlank) } }
        if !rows.isEmpty {
            FlatSection(String(localized: "Dates mentioned")) {
                VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
                    ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(row.label)
                                .scaledFont(size: 13, weight: .medium)
                                .foregroundStyle(Theme.textPrimary)
                            if let words = row.words {
                                Text(words)
                                    .scaledFont(size: 12)
                                    .italic()
                                    .foregroundStyle(Theme.textSecondary)
                            }
                        }
                    }
                }
            }
        }
    }
}

/// Copies a document's ID, and says so for a moment.
@available(iOS 17.0, *)
struct CopyDocumentIdButton: View {
    let documentId: String
    @State private var copied = false

    var body: some View {
        Button {
            UIPasteboard.general.string = documentId
            copied = true
        } label: {
            Label(
                copied ? String(localized: "Copied") : String(localized: "Copy document ID"),
                systemImage: copied ? "checkmark" : "doc.on.doc"
            )
            .scaledFont(size: 12, weight: .semibold)
            .foregroundStyle(Theme.accent)
            .frame(minHeight: 36)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .task(id: copied) {
            guard copied, await (try? Task.sleep(for: .seconds(2))) != nil else { return }
            copied = false
        }
    }
}
#endif
