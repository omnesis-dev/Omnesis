// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

final class DebugCalendarModelTests: XCTestCase {
    private let utc = CalendarRules(timeZone: .gmt)

    private func at(_ text: String) -> Date {
        WireInstant.parse(text.count == 10 ? text + "T00:00:00Z" : text)!
    }

    private func entry(
        _ start: String,
        _ end: String,
        precision: String = "day",
        kind: String = "event",
        origin: String = "projection",
        allDay: Bool = true
    )
        -> DatesFound.Entry {
        DatesFound.Entry(
            id: "e",
            origin: origin,
            kind: kind,
            precision: precision,
            start: WireInstant(at(start)),
            endExclusive: WireInstant(at(end)),
            allDay: allDay
        )
    }

    func testADayEndsBeforeTheMidnightThatClosesIt() {
        XCTAssertEqual(utc.days(of: entry("2027-03-01", "2027-03-02")), [at("2027-03-01")])
    }

    func testARangeSitsOnEachOfItsDays() {
        XCTAssertEqual(utc.days(of: entry("2027-03-01", "2027-03-04", precision: "range")).count, 3)
    }

    func testAMomentSomewhereInARangeSitsOnItsLastDay() {
        let expiry = entry("2027-03-01", "2027-04-01", precision: "range", kind: "expiry")
        XCTAssertTrue(expiry.isMomentWindow)
        XCTAssertEqual(utc.days(of: expiry), [at("2027-03-31")])
    }

    func testLooseDatesAreBannersAndSitOnNoDay() {
        XCTAssertTrue(entry("2027-03-01", "2027-04-01", precision: "month").isBanner)
        XCTAssertTrue(entry("2027-01-01", "2027-03-01", precision: "range").isBanner)
        let mention = entry("2027-01-01", "2027-01-10", precision: "range", origin: "mention")
        XCTAssertTrue(mention.isBanner)
        XCTAssertEqual(utc.days(of: mention), [])
        XCTAssertTrue(utc.overlaps(mention, [at("2027-01-09")]))
        XCTAssertFalse(utc.overlaps(mention, [at("2027-01-10")]))
        XCTAssertFalse(entry("2027-01-01", "2027-01-10", precision: "range").isBanner)
    }

    func testATimeFallsOnTheDayItIsInTheReadersZone() throws {
        let call = entry("2027-03-01T23:30:00Z", "2027-03-02", precision: "instant", allDay: false)
        XCTAssertEqual(utc.days(of: call), [at("2027-03-01")])
        let tokyo = try CalendarRules(timeZone: XCTUnwrap(TimeZone(identifier: "Asia/Tokyo")))
        XCTAssertEqual(tokyo.days(of: call), [at("2027-03-02T00:00:00+09:00")])
    }

    func testAnEntryWithNoReadableDatesSitsNowhere() {
        XCTAssertEqual(utc.days(of: DatesFound.Entry(id: "x")), [])
        XCTAssertFalse(utc.overlaps(DatesFound.Entry(id: "x"), [at("2027-01-01")]))
    }

    func testWeeksStartOnMondayAndMonthsShowSixOfThem() {
        XCTAssertEqual(utc.visibleDays(.week, anchor: at("2027-03-07")).first, at("2027-03-01"))
        let month = utc.visibleDays(.month, anchor: at("2027-05-20"))
        XCTAssertEqual(month.count, 42)
        XCTAssertEqual(month.first, at("2027-04-26"))
    }

    func testTheWindowAskedForReachesPastWhatIsShown() {
        let request = utc.request(.day, anchor: at("2027-03-10"), now: at("2027-03-10"))
        XCTAssertEqual(request.from, at("2027-03-09"))
        XCTAssertEqual(request.to, at("2027-03-12"))
        XCTAssertEqual(request.kinds, [])
        let upcoming = utc.request(.upcoming, anchor: at("2027-03-10"), now: at("2027-03-10"))
        XCTAssertEqual(upcoming.from, at("2027-03-09"))
        XCTAssertEqual(upcoming.kinds, CalendarRules.momentKinds)
    }

    func testMovingByAMonthFromItsLastDayDoesNotSkipOne() {
        XCTAssertEqual(utc.shifted(at("2027-01-31"), zoom: .month, by: 1), at("2027-02-01"))
    }

    func testPagesAreJoinedAndTheirOverlapDropped() async throws {
        let window = try await CalendarRules.read { cursor in
            cursor == nil
                ? DatesFound.Page(items: [.init(id: "a"), .init(id: "b")], nextCursor: "2")
                : DatesFound.Page(items: [.init(id: "b"), .init(id: "c")])
        }
        XCTAssertEqual(window.entries.map(\.id), ["a", "b", "c"])
        XCTAssertFalse(window.capped)
    }

    func testReadingStopsAtThePageLimitAndSaysSo() async throws {
        var page = 0
        let window = try await CalendarRules.read(maxPages: 3) { _ in
            page += 1
            return DatesFound.Page(items: [.init(id: "e\(page)")], nextCursor: "\(page)")
        }
        XCTAssertEqual(window.entries.count, 3)
        XCTAssertTrue(window.capped)
    }

    func testACursorThatComesBackFailsRatherThanLoops() async {
        do {
            _ = try await CalendarRules.read { _ in DatesFound.Page(nextCursor: "same") }
            XCTFail("a repeated cursor must fail")
        } catch {
            XCTAssertEqual(error as? GatewayClient.Error, .invalidResponse)
        }
    }

    func testADayIsGroupedByWhatItsEntriesAre() {
        let groups = CalendarDayGroups([
            .init(id: "call", kind: "event"),
            .init(id: "due", kind: "deadline"),
            .init(id: "holiday", kind: "event", allDay: true),
            .init(id: "walk", kind: "visit"),
            .init(id: "said", origin: "mention"),
        ])
        XCTAssertEqual(groups.timed.map(\.id), ["call"])
        XCTAssertEqual(groups.allDay.map(\.id), ["due", "holiday"])
        XCTAssertEqual(groups.activity.map(\.id), ["walk"])
        XCTAssertEqual(groups.mentions.map(\.id), ["said"])
    }

    func testAReadingAndTheRecordItIsAboutFindEachOther() {
        let record = DatesFound.Entry(id: "r", origin: "projection")
        let reading = DatesFound.Entry(id: "a", origin: "annotation", annotation: .init(projectionIds: ["r"]))
        let all = [record, reading, .init(id: "other", origin: "projection")]
        XCTAssertEqual(record.related(in: all), [reading])
        XCTAssertEqual(reading.related(in: all), [record])
    }
}
