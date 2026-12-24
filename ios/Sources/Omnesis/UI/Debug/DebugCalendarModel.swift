// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

enum CalendarZoom: Hashable, CaseIterable {
    case day, week, month, upcoming
}

/// The span to ask the gateway for, and the kinds to limit it to.
struct CalendarRequest: Equatable {
    let from: Date
    let to: Date
    var kinds: [String] = []
}

/// Every entry of a window, and what the gateway left out of it.
struct CalendarWindow: Equatable {
    var entries: [DatesFound.Entry] = []
    /// More entries exist than were read.
    var capped = false
    /// Dates in mail that the decision model judged not worth recording are left out.
    var mentionsHidden = false
}

/// One day's entries under the headings they are listed by.
struct CalendarDayGroups: Equatable {
    var timed: [DatesFound.Entry] = []
    var allDay: [DatesFound.Entry] = []
    var activity: [DatesFound.Entry] = []
    var mentions: [DatesFound.Entry] = []

    init(_ entries: [DatesFound.Entry]) {
        for entry in entries {
            if entry.isMention {
                mentions.append(entry)
            } else if entry.isMoment {
                allDay.append(entry)
            } else if CalendarRules.activityKinds.contains(entry.kind) {
                activity.append(entry)
            } else if entry.allDay {
                allDay.append(entry)
            } else {
                timed.append(entry)
            }
        }
    }
}

/// Which days a view shows, what to ask the gateway for, and where each entry sits.
struct CalendarRules {
    /// Kinds that name one moment to act by, such as a deadline.
    static let momentKinds = ["deadline", "expiry", "reminder"]
    /// Kinds that record something the owner did.
    static let activityKinds: Set = ["visit", "episode", "episodic"]
    static let maxPages = 20
    static let daySeconds: TimeInterval = 86400

    let calendar: Calendar

    /// Weeks start on Monday, as the portal's calendar has them.
    init(timeZone: TimeZone = .current) {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        calendar.firstWeekday = 2
        self.calendar = calendar
    }

    func startOfDay(_ date: Date) -> Date {
        calendar.startOfDay(for: date)
    }

    func adding(days: Int, to day: Date) -> Date {
        calendar.date(byAdding: .day, value: days, to: day) ?? day
    }

    /// The days a zoom shows around `anchor`; a month is six whole weeks.
    func visibleDays(_ zoom: CalendarZoom, anchor: Date) -> [Date] {
        switch zoom {
        case .day: [startOfDay(anchor)]
        case .week: days(7, from: monday(of: anchor))
        case .month: days(42, from: monday(of: firstOfMonth(anchor)))
        case .upcoming: []
        }
    }

    func shifted(_ anchor: Date, zoom: CalendarZoom, by step: Int) -> Date {
        switch zoom {
        case .day, .upcoming: adding(days: step, to: anchor)
        case .week: adding(days: 7 * step, to: anchor)
        case .month: calendar.date(byAdding: .month, value: step, to: firstOfMonth(anchor)) ?? anchor
        }
    }

    /// One day more than is shown on each side, because a day in the phone's zone can hold a date the
    /// gateway keeps in another. Upcoming looks for moments to act by from yesterday to a year ahead.
    func request(_ zoom: CalendarZoom, anchor: Date, now: Date) -> CalendarRequest {
        let days = visibleDays(zoom, anchor: anchor)
        guard let first = days.first, let last = days.last else {
            return CalendarRequest(
                from: now - Self.daySeconds,
                to: now + 399 * Self.daySeconds,
                kinds: Self.momentKinds
            )
        }
        return CalendarRequest(from: adding(days: -1, to: first), to: adding(days: 2, to: last))
    }

    /// The days an entry sits on: the last one of a moment window, every one of an ordinary range.
    func days(of entry: DatesFound.Entry) -> [Date] {
        guard let start = entry.start?.date, let end = entry.end else { return [] }
        if entry.isMomentWindow { return [startOfDay(end)] }
        if entry.precision == "instant" || (!entry.allDay && end.timeIntervalSince(start) < Self.daySeconds) {
            return [startOfDay(start)]
        }
        if entry.isBanner { return [] }
        var days: [Date] = []
        var day = startOfDay(start)
        while day <= end {
            days.append(day)
            day = adding(days: 1, to: day)
        }
        return days
    }

    func overlaps(_ entry: DatesFound.Entry, _ days: [Date]) -> Bool {
        guard let first = days.first, let last = days.last, let start = entry.start?.date, let end = entry.end else {
            return false
        }
        return end >= first && start < adding(days: 1, to: last)
    }

    /// Reads the window page by page. A cursor that comes back twice fails rather than loops.
    static func read(
        maxPages: Int = maxPages,
        _ fetch: (_ cursor: String?) async throws -> DatesFound.Page
    ) async throws
        -> CalendarWindow {
        var window = CalendarWindow()
        var ids = Set<String>()
        var cursors = Set<String>()
        var cursor: String?
        for _ in 0 ..< maxPages {
            let page = try await fetch(cursor)
            window.entries += page.items.filter { ids.insert($0.id).inserted }
            window.mentionsHidden = window.mentionsHidden || page.coverage?.mentions?.unworthyHidden == true
            guard let next = page.nextCursor else {
                window.capped = page.truncated
                return window
            }
            guard cursors.insert(next).inserted else { throw GatewayClient.Error.invalidResponse }
            cursor = next
        }
        window.capped = true
        return window
    }

    private func days(_ count: Int, from first: Date) -> [Date] {
        (0 ..< count).map { adding(days: $0, to: first) }
    }

    private func monday(of day: Date) -> Date {
        let weekday = calendar.component(.weekday, from: day)
        return adding(days: -((weekday + 5) % 7), to: startOfDay(day))
    }

    private func firstOfMonth(_ day: Date) -> Date {
        calendar.date(from: calendar.dateComponents([.year, .month], from: day)) ?? day
    }
}

extension DatesFound.Entry {
    var isMention: Bool {
        origin == "mention"
    }

    var isMoment: Bool {
        CalendarRules.momentKinds.contains(kind)
    }

    /// The last instant the entry covers.
    var end: Date? {
        endExclusive?.date?.addingTimeInterval(-0.001)
    }

    private var span: TimeInterval {
        guard let start = start?.date, let end else { return 0 }
        return end.timeIntervalSince(start)
    }

    /// A window of a day or more in which one moment falls, such as "expires in March".
    var isMomentWindow: Bool {
        precision == "range" && isMoment && span + 0.001 > CalendarRules.daySeconds
    }

    /// Too loose to sit on a day: a month, a year, or a long range. It is listed above the days.
    var isBanner: Bool {
        if precision == "month" || precision == "year" { return true }
        guard precision == "range" else { return false }
        return (!isMomentWindow && span > 35 * CalendarRules.daySeconds)
            || (isMention && span > 7 * CalendarRules.daySeconds)
    }

    /// The instant the entry is listed by among others: the end of a moment window, else its start.
    var listedAt: Date? {
        isMomentWindow ? end : start?.date
    }

    var documentIds: [String] {
        let ids: [String?] = switch origin {
        case "projection": [projection?.documentId]
        case "mention": [mention?.documentId]
        default: annotation?.documentIds ?? []
        }
        var seen = Set<String>()
        return ids.compactMap { $0?.filled }.filter { seen.insert($0).inserted }
    }

    var sourceId: String? {
        projection?.sourceId ?? mention?.sourceId
    }

    /// An agent's reading and the record it is about name each other.
    func related(in entries: [Self]) -> [Self] {
        entries.filter { other in
            switch (origin, other.origin) {
            case ("annotation", "projection"): annotation?.projectionIds.contains(other.id) == true
            case ("projection", "annotation"): other.annotation?.projectionIds.contains(id) == true
            default: false
            }
        }
    }
}
