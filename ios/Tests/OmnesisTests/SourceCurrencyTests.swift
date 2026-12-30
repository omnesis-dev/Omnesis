// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// How current a source is, as the gateway serves it and as the app words it.
final class SourceCurrencyTests: XCTestCase {
    private func decode(_ json: String) throws -> SourceSyncStatus {
        try JSONDecoder().decode(SourceSyncStatus.self, from: Data(json.utf8))
    }

    private func facts(_ currency: SourceCurrency) -> SourceCurrencyFacts {
        SourceCurrencyFacts(currency) { $0.formatted(Date.ISO8601FormatStyle(timeZone: .gmt)) }
    }

    func testAGatewayThatSaysNothingLeavesNothingToShow() throws {
        let status = try decode(#"{"sourceId":"notes:a","state":"synced","members":[]}"#)
        XCTAssertNil(status.currency)
        XCTAssertFalse(status.saysHowCurrent)
    }

    func testEachDeviceIsToldApartOnlyWhenSeveralRead() throws {
        let shared = try decode("""
        {"sourceId":"notes:a","state":"synced","currency":{"standard":"read","stopped":true},"members":[
          {"sourceId":"notes:a","deviceId":"d1","state":"synced","currency":{"standard":"vouched"}},
          {"sourceId":"notes:a","deviceId":"d2","state":"synced","currency":{"standard":"read","setAside":true}}]}
        """)
        XCTAssertEqual(shared.currencyByDevice.map(\.deviceId), ["d1", "d2"])
        XCTAssertEqual(shared.currencyByDevice.map(\.currency.setAside), [false, true])
        let alone = try decode(#"{"sourceId":"notes:a","deviceId":"d1","state":"synced","currency":{"standard":"read"}}"#)
        XCTAssertEqual(alone.currencyByDevice.map(\.currency), [SourceCurrency(standard: "read")])
    }

    func testValuesThisBuildDoesNotKnowNeverLoseTheStatus() throws {
        let later = try decode("""
        {"sourceId":"notes:a","state":"synced",
         "currency":{"standard":"witnessed","checkedThrough":"2030-01-02T03:04:05Z","seal":{"by":"x"}},
         "notices":[{"kind":"k","severity":"info","title":"T","actions":["ask-later","stop-waiting"]},
                    {"kind":"k","severity":"info","title":"T","actions":"later"}]}
        """)
        XCTAssertEqual(try facts(XCTUnwrap(later.currency)), .init(dates: ["Last looked 2030-01-02T03:04:05Z"], note: nil))
        XCTAssertEqual(later.displayNotices.map(\.actions), [[.stopWaiting], []])
        let malformed = try decode(#"{"sourceId":"notes:a","state":"synced","currency":{"standard":7}}"#)
        XCTAssertNil(malformed.currency)
    }

    func testWhatEachStandardSays() {
        let early = "2030-01-02T03:00:00.000Z"
        let late = "2030-01-02T04:00:00.000Z"
        let everything = "Everything through 2030-01-02T03:00:00Z"
        let looked = "Last looked 2030-01-02T04:00:00Z"
        let cases: [(SourceCurrency, SourceCurrencyFacts)] = [
            (.init(standard: "vouched", checkedThrough: late, vouchedThrough: early), .init(dates: [everything, looked], note: nil)),
            (.init(standard: "vouched", checkedThrough: early, vouchedThrough: early), .init(dates: [everything], note: nil)),
            (.init(standard: "vouched", checkedThrough: late), .init(dates: [looked], note: SourceAdminCopy.currencyUnconfirmed)),
            (.init(standard: "vouched"), .init(dates: [], note: SourceAdminCopy.currencyNever)),
            (.init(standard: "read", checkedThrough: late), .init(dates: [looked], note: SourceAdminCopy.currencyRead)),
            (.init(standard: "read", checkedThrough: late, setAside: true), .init(dates: [looked], note: SourceAdminCopy.currencySetAside)),
            (.init(standard: "clock", checkedThrough: late), .init(dates: [], note: SourceAdminCopy.currencyClock)),
        ]
        for (currency, expected) in cases {
            XCTAssertEqual(facts(currency), expected, "\(currency)")
        }
    }

    func testASocketEventKeepsWhatWasLastRead() throws {
        let held = try decode(#"{"sourceId":"notes:a","state":"synced","currency":{"standard":"read"}}"#)
        let moved = try decode(#"{"sourceId":"notes:a","state":"syncing"}"#)
        XCTAssertEqual(moved.keepingCurrency(of: held).currency, held.currency)
        let fresh = try decode(#"{"sourceId":"notes:a","state":"synced","currency":{"standard":"vouched"}}"#)
        XCTAssertEqual(held.adoptingNotices(from: fresh).currency, fresh.currency)
    }
}
