// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// What the owner decides about a device that stopped reporting.
public enum SourceWaitingDecision: String, Equatable, Hashable, Sendable {
    case keepWaiting = "keep-waiting"
    case stopWaiting = "stop-waiting"
}

/// How current a source is, or one device's part of it. Mirrors
/// `SourceCurrencyView` in packages/types/src/source-frontier.ts. Times are
/// ISO 8601.
public struct SourceCurrency: Decodable, Equatable, Sendable {
    /// `vouched`, `read` or `clock`: what the source's reads can prove.
    public let standard: String
    /// When the last completed read began.
    public let checkedThrough: String?
    /// Everything up to here is known to have arrived.
    public let vouchedThrough: String?
    /// The owner chose not to wait for this device.
    public let setAside: Bool

    public init(
        standard: String,
        checkedThrough: String? = nil,
        vouchedThrough: String? = nil,
        setAside: Bool = false
    ) {
        self.standard = standard
        self.checkedThrough = checkedThrough
        self.vouchedThrough = vouchedThrough
        self.setAside = setAside
    }

    private enum CodingKeys: String, CodingKey {
        case standard, checkedThrough, vouchedThrough, setAside
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        standard = try container.decode(String.self, forKey: .standard)
        checkedThrough = try container.decodeIfPresent(String.self, forKey: .checkedThrough)
        vouchedThrough = try container.decodeIfPresent(String.self, forKey: .vouchedThrough)
        setAside = try container.decodeIfPresent(Bool.self, forKey: .setAside) ?? false
    }
}

extension SourceSyncStatus {
    /// How current each device leaves the source, or the source as a whole
    /// when one device reads it or none is told apart.
    var currencyByDevice: [(deviceId: String?, currency: SourceCurrency)] {
        let parts = (members ?? []).compactMap { member in
            member.currency.map { (deviceId: member.deviceId, currency: $0) }
        }
        if parts.count > 1 { return parts }
        if let currency { return [(deviceId, currency)] }
        return parts
    }

    var saysHowCurrent: Bool {
        !currencyByDevice.isEmpty
    }
}

/// What a `SourceCurrency` says to a person: its dates, the strongest claim
/// first, then a sentence where the dates alone would claim too much or say
/// nothing.
struct SourceCurrencyFacts: Equatable {
    let dates: [String]
    let note: String?

    /// Two dates closer than this read as the same moment.
    private static let sameMoment: TimeInterval = 60

    init(dates: [String], note: String?) {
        self.dates = dates
        self.note = note
    }

    init(_ currency: SourceCurrency, format: (Date) -> String = Self.dateTime) {
        guard currency.standard != "clock" else {
            dates = []
            note = SourceAdminCopy.currencyClock
            return
        }
        let vouched = parseISODate(currency.vouchedThrough)
        let checked = parseISODate(currency.checkedThrough).flatMap { checked in
            vouched.map { checked.timeIntervalSince($0) < Self.sameMoment } == true ? nil : checked
        }
        dates = [
            vouched.map { SourceAdminCopy.currencyEverythingThrough(format($0)) },
            checked.map { SourceAdminCopy.currencyLastLooked(format($0)) },
        ].compactMap { $0 }
        note = if currency.setAside {
            SourceAdminCopy.currencySetAside
        } else if dates.isEmpty {
            SourceAdminCopy.currencyNever
        } else if currency.standard == "read" {
            SourceAdminCopy.currencyRead
        } else if currency.standard == "vouched", vouched == nil {
            SourceAdminCopy.currencyUnconfirmed
        } else {
            nil
        }
    }

    private static func dateTime(_ date: Date) -> String {
        date.formatted(date: .abbreviated, time: .shortened)
    }
}

extension SourceAdminCopy {
    static func currencyEverythingThrough(_ time: String) -> String {
        String(localized: "Everything through \(time)")
    }

    static func currencyLastLooked(_ time: String) -> String {
        String(localized: "Last looked \(time)")
    }

    static var currencyRead: String {
        String(localized: "This source can be read, but it can’t prove that nothing is missing.")
    }

    static var currencyClock: String {
        String(localized: "The device that reads this source runs a version that doesn’t report how current it is.")
    }

    static var currencyNever: String {
        String(localized: "No read has finished yet.")
    }

    static var currencyUnconfirmed: String {
        String(localized: "No read has confirmed yet that everything arrived.")
    }

    static var currencySetAside: String {
        String(localized: "Omnesis is not waiting for this device.")
    }

    static var keepWaiting: String {
        String(localized: "Keep waiting")
    }

    static var stopWaiting: String {
        String(localized: "Stop waiting")
    }

    static var waitAgain: String {
        String(localized: "Wait for it again")
    }
}
