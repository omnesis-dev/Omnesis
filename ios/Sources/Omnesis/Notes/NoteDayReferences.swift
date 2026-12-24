// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// What the gateway has made of one day's notes. References belong to the
/// document that keeps the day together, not to a single note.
struct NoteDayReferences: Decodable, Equatable {
    /// One date the notes mention, or one dated fact the Brain recorded from them.
    struct Moment: Decodable, Equatable, Identifiable {
        let id: String
        let kind: String?
        let label: String
        /// ISO-8601.
        let start: String?
    }

    struct Loop: Decodable, Equatable, Identifiable {
        let id: String
        let title: String
        let status: String?
    }

    /// The document every note of the day is kept together in; nil until the gateway has made it.
    let documentId: String?
    let mentions: [Moment]
    let annotations: [Moment]
    let loops: [Loop]

    init(documentId: String?, mentions: [Moment] = [], annotations: [Moment] = [], loops: [Loop] = []) {
        self.documentId = documentId
        self.mentions = mentions
        self.annotations = annotations
        self.loops = loops
    }

    private enum CodingKeys: String, CodingKey {
        case documentId, mentions, annotations, loops
    }

    /// A list this build cannot read is left out; the link to the document stays.
    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        documentId = try container.decodeIfPresent(String.self, forKey: .documentId)
        mentions = container.lenient([Moment].self, forKey: .mentions) ?? []
        annotations = container.lenient([Moment].self, forKey: .annotations) ?? []
        loops = container.lenient([Loop].self, forKey: .loops) ?? []
    }
}

/// One line under a day's notes.
struct NoteReferenceRow: Equatable, Identifiable {
    let id: String
    let label: String
    /// What it is, such as a mentioned date and its kind.
    let kind: String
    let detail: String?
}

extension NoteDayReferences {
    /// Dates first, then what the Brain made of them, which shows only while the Brain is on.
    func rows(showsBrain: Bool, locale: Locale = .current, timeZone: TimeZone = .current) -> [NoteReferenceRow] {
        func moments(_ moments: [Moment], origin: String) -> [NoteReferenceRow] {
            moments.map { moment in
                NoteReferenceRow(
                    id: moment.id,
                    label: moment.label,
                    kind: [origin, moment.kind?.nilIfBlank.map(Self.kindLabel)].compactMap(\.self).joined(separator: " · "),
                    detail: moment.start.flatMap(NotesTime.date(fromISO:)).map {
                        $0.formatted(Date.FormatStyle(locale: locale, timeZone: timeZone).year().month(.abbreviated).day())
                    }
                )
            }
        }
        let dates = moments(mentions, origin: String(localized: "Date mention"))
        guard showsBrain else { return dates }
        return dates
            + moments(annotations, origin: String(localized: "Agent interpretation"))
            + loops.map {
                NoteReferenceRow(id: $0.id, label: $0.title, kind: String(localized: "Open loop"), detail: $0.status?.nilIfBlank)
            }
    }

    /// A kind this build has no words for is shown as the gateway named it.
    private static func kindLabel(_ kind: String) -> String {
        switch kind {
        case "visit": String(localized: "Visit")
        case "calendar_event": String(localized: "Calendar")
        case "event": String(localized: "Event")
        case "deadline": String(localized: "Deadline")
        case "reminder": String(localized: "Reminder")
        case "expiry": String(localized: "Expires")
        case "appointment": String(localized: "Appointment")
        case "episode", "episodic": String(localized: "Activity")
        default: kind
        }
    }
}

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// "Related to this day": the dates a day's notes mention. Absent when they mention none.
@available(iOS 17.0, *)
struct NoteDayReferencesDisclosure: View {
    let references: NoteDayReferences
    let showsBrain: Bool
    let refresh: () async -> Void
    @State var open = false

    var body: some View {
        let rows = references.rows(showsBrain: showsBrain)
        if !rows.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                Button { open.toggle() } label: {
                    HStack(spacing: Theme.Spacing.sm) {
                        Text(String(localized: "Related to this day"))
                            .foregroundStyle(Theme.accent)
                        Text(rows.count.formatted())
                            .foregroundStyle(Theme.textMuted)
                        Spacer(minLength: 0)
                        Image(systemName: open ? "chevron.up" : "chevron.down")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(Theme.textMuted)
                    }
                    .scaledFont(size: 13, weight: .medium)
                    .frame(minHeight: Theme.tapTarget)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("notes.references")
                if open {
                    ForEach(rows) { row($0) }
                        .task {
                            // Dates are found some time after a note is saved.
                            while await (try? Task.sleep(for: .seconds(30))) != nil {
                                await refresh()
                            }
                        }
                }
            }
        }
    }

    private func row(_ row: NoteReferenceRow) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: Theme.Spacing.md) {
            VStack(alignment: .leading, spacing: 2) {
                Text(row.label)
                    .scaledFont(size: 13)
                    .foregroundStyle(Theme.textPrimary)
                Text(row.kind)
                    .scaledFont(size: 11)
                    .foregroundStyle(Theme.textMuted)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if let detail = row.detail {
                Text(detail)
                    .scaledFont(size: 12)
                    .foregroundStyle(Theme.textSecondary)
            }
        }
        .padding(.vertical, Theme.Spacing.sm)
        .overlay(alignment: .top) { Rectangle().fill(Theme.borderLight).frame(height: 1) }
        .accessibilityElement(children: .combine)
    }
}
#endif
