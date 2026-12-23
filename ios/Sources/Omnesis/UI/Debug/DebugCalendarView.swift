// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The dates found in the owner's data, by day, by month, or as a list of what comes next.
struct DebugCalendarView: View {
    @Environment(AppStore.self) private var store
    @State var zoom = CalendarZoom.week
    @State var anchor = Date()
    /// Nil shows every origin.
    @State var origin: String?
    @State var loader = DebugLoader<CalendarWindow>()
    @State var opened: DatesFound.Entry?
    /// The clock, which previews hold still.
    var now: () -> Date = Date.init

    private let rules = CalendarRules()

    private struct Shown: Equatable {
        let zoom: CalendarZoom
        let anchor: Date
    }

    private var entries: [DatesFound.Entry] {
        (loader.value?.entries ?? []).filter { origin == nil || $0.origin == origin }
    }

    private var days: [Date] {
        rules.visibleDays(zoom, anchor: anchor)
    }

    private var today: Date {
        rules.startOfDay(now())
    }

    var body: some View {
        DebugScreen(title: DebugText.calendar, refresh: { await load(clear: false) }, content: {
            Choices(
                options: [
                    (.day, DebugText.day), (.week, DebugText.week), (.month, DebugText.month), (.upcoming, DebugText.upcoming),
                ],
                selection: $zoom
            )
            if zoom != .upcoming { periodBar }
            Choices(
                options: [
                    (nil, DebugText.originAll), ("projection", DebugText.originSource),
                    ("annotation", DebugText.originAgent), ("mention", DebugText.originMentions),
                ],
                selection: $origin
            )
            DebugLoaded(load: loader, what: "load the calendar", retry: { await load(clear: false) }, content: { window })
        })
        .loadOnce(loader) { await load(clear: false) }
        .onChange(of: Shown(zoom: zoom, anchor: anchor)) { Task { await load(clear: true) } }
        .sheet(item: $opened) { CalendarEntrySheet(entry: $0, among: loader.value?.entries ?? []) }
    }

    private func load(clear: Bool) async {
        let request = rules.request(zoom, anchor: anchor, now: now())
        await loader.load(clear: clear) {
            try await store.debug { client in
                try await CalendarRules.read { cursor in
                    try await client.calendarPage(
                        from: request.from,
                        to: request.to,
                        timeZone: rules.calendar.timeZone.identifier,
                        kinds: request.kinds,
                        cursor: cursor
                    )
                }
            }
        }
    }

    private var periodBar: some View {
        HStack {
            Button { anchor = rules.shifted(anchor, zoom: zoom, by: -1) } label: {
                Image(systemName: "chevron.backward").frame(width: 44, height: 44)
            }
            .accessibilityLabel(DebugText.previous)
            Text(periodLabel)
                .scaledFont(size: 15, weight: .medium)
                .foregroundStyle(Theme.textPrimary)
                .multilineTextAlignment(.center)
                .frame(maxWidth: .infinity)
            Button { anchor = rules.shifted(anchor, zoom: zoom, by: 1) } label: {
                Image(systemName: "chevron.forward").frame(width: 44, height: 44)
            }
            .accessibilityLabel(DebugText.next)
            Button(DebugText.today) { anchor = now() }.disabled(days.contains(today))
        }
    }

    private var periodLabel: String {
        switch zoom {
        case .month: anchor.formatted(.dateTime.month(.wide).year())
        case .week: "\(DebugFormat.day(days.first ?? anchor)) – \(DebugFormat.day(days.last ?? anchor))"
        case .day, .upcoming: anchor.formatted(date: .complete, time: .omitted)
        }
    }

    @ViewBuilder
    private var window: some View {
        if let window = loader.value {
            if window.capped {
                Notice(DebugText.calendarCapped(DebugFormat.number(window.entries.count)), tint: Theme.warning)
            }
            if zoom == .upcoming {
                upcoming
            } else {
                period
            }
            if window.mentionsHidden { Secondary(DebugText.mentionsHidden) }
        }
    }

    @ViewBuilder
    private var upcoming: some View {
        let sorted = entries.sorted { ($0.listedAt ?? .distantFuture) < ($1.listedAt ?? .distantFuture) }
        let facts = sorted.filter { !$0.isMention }
        let mentions = sorted.filter(\.isMention)
        if sorted.isEmpty { EmptyNote(DebugText.calendarEmpty) }
        if !facts.isEmpty {
            DebugCard { ForEach(facts) { CalendarEntryRow(entry: $0, showsDate: true, open: open) } }
        }
        if !mentions.isEmpty { DebugCard { MentionsRow(entries: mentions, showsDate: true, open: open) } }
    }

    @ViewBuilder
    private var period: some View {
        let shown = days
        let banners = entries.filter { $0.isBanner && rules.overlaps($0, shown) }
        let byDay = entriesByDay
        if !banners.isEmpty { bannerCard(banners) }
        if zoom == .month {
            MonthGrid(days: shown, month: anchor, today: today, byDay: byDay, calendar: rules.calendar) { day in
                anchor = day
                zoom = .day
            }
        } else if banners.isEmpty, shown.allSatisfy({ byDay[$0] == nil }) {
            EmptyNote(DebugText.calendarEmpty)
        } else {
            ForEach(shown.filter { byDay[$0] != nil }, id: \.self) { dayCard($0, byDay[$0] ?? []) }
        }
    }

    private var entriesByDay: [Date: [DatesFound.Entry]] {
        var byDay: [Date: [DatesFound.Entry]] = [:]
        for entry in entries {
            for day in rules.days(of: entry) {
                byDay[day, default: []].append(entry)
            }
        }
        return byDay
    }

    private func dayCard(_ day: Date, _ entries: [DatesFound.Entry]) -> some View {
        let groups = CalendarDayGroups(entries)
        return DebugCard {
            CardTitle(day.formatted(.dateTime.weekday(.wide).day().month(.wide))) {
                if day == today { TonePill(DebugText.today, .active) }
            }
            group(DebugText.groupTimed, groups.timed)
            group(DebugText.groupAllDay, groups.allDay)
            group(DebugText.groupActivity, groups.activity)
            MentionsRow(entries: groups.mentions, open: open)
        }
    }

    @ViewBuilder
    private func group(_ title: String, _ entries: [DatesFound.Entry]) -> some View {
        if !entries.isEmpty {
            Secondary(title)
            ForEach(entries) { CalendarEntryRow(entry: $0, open: open) }
        }
    }

    private func bannerCard(_ banners: [DatesFound.Entry]) -> some View {
        let facts = banners.filter { !$0.isMention }
        let more = facts.dropFirst(4)
        return DebugCard {
            CardTitle(DebugText.groupSpanning)
            ForEach(facts.prefix(4)) { CalendarEntryRow(entry: $0, showsDate: true, open: open) }
            if !more.isEmpty {
                Disclosure("+\(DebugFormat.number(more.count))") {
                    ForEach(more) { CalendarEntryRow(entry: $0, showsDate: true, open: open) }
                }
            }
            MentionsRow(entries: banners.filter(\.isMention), showsDate: true, open: open)
        }
    }

    private func open(_ entry: DatesFound.Entry) {
        opened = entry
    }
}

private struct CalendarEntryRow: View {
    @Environment(AppStore.self) private var store
    let entry: DatesFound.Entry
    var showsDate = false
    let open: (DatesFound.Entry) -> Void

    var body: some View {
        Button { open(entry) } label: {
            HStack(spacing: Theme.Spacing.md) {
                RoundedRectangle(cornerRadius: 2).fill(entry.kindTint).frame(width: 3, height: 32)
                VStack(alignment: .leading, spacing: 2) {
                    BodyText(entry.isMention ? quoted(entry.mention?.text ?? entry.label) : entry.label)
                    Secondary(details)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if let sourceId = entry.sourceId { SourceIconView(sourceId: sourceId, store: store, size: 18) }
            }
            .frame(minHeight: 44)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }

    private var details: String {
        let date = showsDate ? entry.listedAt.map(DebugFormat.day) : nil
        return [date, entry.clockText, entry.kindText].compactMap(\.self).joined(separator: " · ")
    }
}

/// Dates found in text, folded away and gathered under the document they were written in.
private struct MentionsRow: View {
    let entries: [DatesFound.Entry]
    var showsDate = false
    let open: (DatesFound.Entry) -> Void

    var body: some View {
        if !entries.isEmpty {
            Disclosure("\(DebugText.groupMentions) · \(DebugFormat.number(entries.count))") {
                let deadlines = entries.count { $0.kind == "deadline" }
                Secondary(DebugText.mentionsHint)
                if deadlines > 0 { TonePill(DebugText.possibleDeadlinesN(DebugFormat.number(deadlines)), .warn) }
                ForEach(byDocument, id: \.first?.id) { mentions in
                    Secondary(mentions.first?.label ?? "", tint: Theme.textPrimary).lineLimit(2)
                    ForEach(mentions) { CalendarEntryRow(entry: $0, showsDate: showsDate, open: open) }
                }
            }
        }
    }

    private var byDocument: [[DatesFound.Entry]] {
        var order: [String] = []
        let groups = Dictionary(grouping: entries) { entry in
            let key = entry.mention?.documentId ?? entry.id
            if !order.contains(key) { order.append(key) }
            return key
        }
        return order.compactMap { groups[$0] }
    }
}

/// Six weeks of days, each with a dot per fact. A day opens in the Day view.
private struct MonthGrid: View {
    let days: [Date]
    let month: Date
    let today: Date
    let byDay: [Date: [DatesFound.Entry]]
    let calendar: Calendar
    let select: (Date) -> Void

    var body: some View {
        DebugCard {
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 0), count: 7), spacing: Theme.Spacing.xs) {
                // Named by position, because the grid draws only one cell for each identity.
                ForEach(Array(days.prefix(7).enumerated()), id: \.offset) { _, day in
                    Text(day.formatted(.dateTime.weekday(.abbreviated)))
                        .scaledFont(size: 11)
                        .foregroundStyle(Theme.textSecondary)
                        .lineLimit(1)
                        .minimumScaleFactor(0.7)
                }
                ForEach(days, id: \.self) { cell($0) }
            }
        }
    }

    private func cell(_ day: Date) -> some View {
        let entries = byDay[day] ?? []
        let facts = entries.filter { !$0.isMention }
        let more = max(facts.count - 3, 0) + entries.count - facts.count
        return Button { select(day) } label: {
            VStack(spacing: 3) {
                Text(DebugFormat.number(calendar.component(.day, from: day)))
                    .scaledFont(size: 15, weight: day == today ? .bold : .regular)
                    .foregroundStyle(tint(day))
                HStack(spacing: 2) {
                    ForEach(facts.prefix(3)) { Circle().fill($0.kindTint).frame(width: 6, height: 6) }
                }
                .frame(height: 6)
                Text(more > 0 ? "+\(DebugFormat.number(more))" : "")
                    .scaledFont(size: 11)
                    .foregroundStyle(Theme.textMuted)
            }
            .frame(maxWidth: .infinity, minHeight: 52)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(day.formatted(date: .complete, time: .omitted))
        .accessibilityValue(entries.isEmpty ? "" : DebugFormat.number(entries.count))
    }

    private func tint(_ day: Date) -> Color {
        if day == today { return Theme.accent }
        return calendar.isDate(day, equalTo: month, toGranularity: .month) ? Theme.textPrimary : Theme.textMuted
    }
}

/// One entry: what it says, how it was found, and the documents behind it.
struct CalendarEntrySheet: View {
    private static let maxTitles = 10

    @Environment(AppStore.self) private var store
    @State private var entry: DatesFound.Entry
    @State private var evidence: [DatesFound.Evidence] = []
    @State private var titles: [String: String] = [:]
    private let entries: [DatesFound.Entry]

    init(entry: DatesFound.Entry, among entries: [DatesFound.Entry]) {
        _entry = State(initialValue: entry)
        self.entries = entries
    }

    var body: some View {
        DebugSheet(title: DebugText.details) {
            BodyText(entry.isMention ? quoted(entry.mention?.text ?? entry.label) : entry.label).fontWeight(.semibold)
            DebugCard {
                Fact(DebugText.when, when)
                Fact(DebugText.kind, entry.kindText)
                Fact(DebugText.precision, precision)
                Fact(DebugText.originSource, originText)
                if let sourceId = entry.sourceId {
                    Fact(DebugText.source, store.sourceLabel(forSourceId: sourceId) ?? sourceId)
                }
                if let confidence = entry.annotation?.confidence {
                    Secondary(DebugText.confidenceN(DebugFormat.percent(confidence)))
                }
            }
            if let rationale = entry.annotation?.rationale?.filled, rationale != entry.label { BodyText(rationale) }
            if entry.mention?.relative == true { Secondary(DebugText.relativeNote) }
            SectionTitle(DebugText.supportingDocs)
            if entry.documentIds.isEmpty { Secondary(DebugText.noSupportingDoc) }
            ForEach(entry.documentIds, id: \.self) { document($0) }
            let related = entry.related(in: entries)
            if !related.isEmpty {
                SectionTitle(DebugText.relatedEntries)
                DebugCard { ForEach(related) { CalendarEntryRow(entry: $0, showsDate: true, open: { entry = $0 }) } }
            }
        }
        .task(id: entry.id) { await readSupport() }
    }

    private func document(_ id: String) -> some View {
        DebugLink(route: .document(id, title: titles[id])) {
            DebugCard {
                CardTitle(titles[id] ?? DebugText.openDocument, chevron: true)
                ForEach(evidence.filter { $0.documentId == id }.compactMap { $0.quote?.filled }, id: \.self) { Secondary(quoted($0)) }
            }
        }
    }

    /// The passages and document titles behind the entry. It reads well without them, so a failure leaves them out.
    private func readSupport() async {
        let entry = entry
        evidence = []
        let zone = TimeZone.current.identifier
        if let detail = try? await store.debug({ try await $0.calendarItem(id: entry.id, timeZone: zone) }), !Task.isCancelled {
            evidence = detail.evidence
        }
        for id in entry.documentIds.prefix(Self.maxTitles) where titles[id] == nil {
            guard let search = store.search, !Task.isCancelled else { return }
            if let title = try? await search.getDocument(id: id).title.filled { titles[id] = title }
        }
    }

    private var when: String {
        let from = entry.start?.date.map(DebugFormat.day)
        let to = entry.end.map(DebugFormat.day)
        let date = entry.precision == "range" && from != to
            ? [from, to].compactMap(\.self).joined(separator: " – ")
            : from ?? DebugFormat.missing
        return [date, entry.clockText].compactMap(\.self).joined(separator: ", ")
    }

    private var precision: String {
        switch entry.precision {
        case "instant": DebugText.precisionInstant
        case "day": DebugText.precisionDay
        case "month": DebugText.month
        case "range": DebugText.precisionRange
        case "year": DebugText.precisionYear
        default: DebugFormat.humanized(entry.precision)
        }
    }

    private var originText: String {
        switch entry.origin {
        case "projection": DebugText.originProjection
        case "annotation": DebugText.originAnnotation
        case "mention": DebugText.originMention
        default: DebugFormat.humanized(entry.origin)
        }
    }
}

private func quoted(_ text: String) -> String {
    "“\(text.trimmingCharacters(in: .whitespacesAndNewlines))”"
}

extension DatesFound.Entry {
    /// The hours an entry covers, or nil when it covers whole days.
    fileprivate var clockText: String? {
        guard !allDay, let start = start?.date else { return nil }
        let from = start.formatted(date: .omitted, time: .shortened)
        guard precision != "instant", let end = endExclusive?.date else { return from }
        return "\(from)–\(end.formatted(date: .omitted, time: .shortened))"
    }

    fileprivate var kindTint: Color {
        switch kind {
        case "deadline", "expiry": Theme.danger
        case "reminder": Theme.warning
        case "visit", "episode", "episodic": Theme.success
        default: Theme.accent
        }
    }

    fileprivate var kindText: String {
        switch kind {
        case "visit": DebugText.kindVisit
        case "event", "calendar_event": DebugText.kindEvent
        case "deadline": DebugText.kindDeadline
        case "reminder": DebugText.kindReminder
        case "expiry": DebugText.kindExpiry
        case "appointment": DebugText.kindAppointment
        default: DebugFormat.humanized(kind)
        }
    }
}
#endif
