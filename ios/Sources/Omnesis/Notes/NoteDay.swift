// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// One day's loaded notes.
struct NoteDay: Identifiable {
    /// `YYYY-MM-DD`, in the zone the notes were taken in.
    let day: String
    let notes: [NoteEntry]
    /// Whether older pages may hold more of this day's notes than are loaded.
    let partial: Bool

    var id: String {
        day
    }

    /// Changes when a note of the day is added, removed, edited or transcribed.
    var revision: [String] {
        notes.map { [$0.id, $0.updatedAt, $0.transcription ?? ""].joined(separator: " ") }
    }

    /// The history by day, in the order the days first appear.
    static func group(_ entries: [NoteEntry], hasMore: Bool) -> [NoteDay] {
        var order: [String] = []
        var byDay: [String: [NoteEntry]] = [:]
        for entry in entries {
            if byDay[entry.day] == nil { order.append(entry.day) }
            byDay[entry.day, default: []].append(entry)
        }
        return order.map { NoteDay(day: $0, notes: byDay[$0] ?? [], partial: hasMore && $0 == order.last) }
    }

    enum Recent { case today, yesterday }

    func recent(now: Date = Date(), timeZone: TimeZone = .current) -> Recent? {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        if day == Self.key(now, calendar) { return .today }
        let before = calendar.date(byAdding: .day, value: -1, to: now)
        return before.map { Self.key($0, calendar) } == day ? .yesterday : nil
    }

    private static func key(_ date: Date, _ calendar: Calendar) -> String {
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }

    /// The date in full, or the key itself when it is not one.
    func fullDate(locale: Locale = .current) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        let numbers = day.split(separator: "-").compactMap { Int($0) }
        guard numbers.count == 3,
              let date = calendar.date(from: DateComponents(year: numbers[0], month: numbers[1], day: numbers[2]))
        else { return day }
        let style = Date.FormatStyle(date: .complete, time: .omitted, locale: locale, calendar: calendar, timeZone: .gmt)
        return date.formatted(style)
    }

    var countLabel: String {
        if notes.count == 1 {
            return partial ? String(localized: "1 note shown") : String(localized: "1 note")
        }
        return partial
            ? String(localized: "\(notes.count) notes shown")
            : String(localized: "\(notes.count) notes")
    }
}

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// A day's heading in the notes history, with a way into the one document that
/// keeps the day's notes together.
@available(iOS 17.0, *)
struct NoteDayHeader: View {
    let day: NoteDay
    let combinedNoteId: String?

    private var recent: String? {
        switch day.recent() {
        case .today: String(localized: "Today")
        case .yesterday: String(localized: "Yesterday")
        case .none: nil
        }
    }

    var body: some View {
        let date = day.fullDate()
        HStack(spacing: Theme.Spacing.md) {
            VStack(alignment: .leading, spacing: 2) {
                Text(recent ?? date)
                    .scaledFont(size: 15, weight: .semibold)
                    .foregroundStyle(Theme.textPrimary)
                Text([recent == nil ? nil : date, day.countLabel].compactMap(\.self).joined(separator: " · "))
                    .scaledFont(size: 12)
                    .foregroundStyle(Theme.textSecondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
            if let combinedNoteId {
                NavigationLink {
                    DocumentDetailView(documentId: combinedNoteId)
                } label: {
                    Text(String(localized: "View combined note"))
                        .scaledFont(size: 13)
                        .foregroundStyle(Theme.accent)
                        .frame(minHeight: Theme.tapTarget)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("notes.combined.\(day.day)")
            }
        }
        .frame(minHeight: Theme.tapTarget)
    }
}
#endif
