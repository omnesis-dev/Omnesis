// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// How the Debug screens write numbers, times and the gateway's own codes.
enum DebugFormat {
    /// Stands for a value that is missing or that this build cannot read.
    static let missing = "—"

    static func number(_ value: Int?) -> String {
        value?.formatted() ?? missing
    }

    /// A number with up to `digits` decimals.
    static func decimal(_ value: Double?, digits: Int = 1) -> String {
        value?.formatted(.number.precision(.fractionLength(0 ... digits))) ?? missing
    }

    /// A fraction from 0 to 1 as a percentage.
    static func percent(_ fraction: Double?) -> String {
        fraction?.formatted(.percent.precision(.fractionLength(0))) ?? missing
    }

    static func bytes(_ count: Int) -> String {
        Int64(count).formatted(.byteCount(style: .memory))
    }

    /// A duration in its largest whole unit, such as "350 ms", "12 sec" or "3 hr".
    static func duration(ms: Double?) -> String {
        guard let ms else { return missing }
        let (unit, size) = durationUnit(ms: ms)
        let tenths = (ms / size * 10).rounded() / 10
        let showsTenths = tenths < 10 && tenths != tenths.rounded()
        return Duration.seconds(ms / 1000).formatted(.units(
            allowed: [unit],
            width: .abbreviated,
            fractionalPart: .show(length: showsTenths ? 1 : 0)
        ))
    }

    static func durationUnit(ms: Double) -> (unit: Duration.UnitsFormatStyle.Unit, ms: Double) {
        switch ms {
        case ..<1000: (.milliseconds, 1)
        case ..<60000: (.seconds, 1000)
        case ..<3_600_000: (.minutes, 60000)
        case ..<86_400_000: (.hours, 3_600_000)
        default: (.days, 86_400_000)
        }
    }

    static func instant(_ instant: WireInstant?) -> String {
        instant?.date?.formatted(date: .abbreviated, time: .shortened) ?? missing
    }

    static func day(_ date: Date) -> String {
        date.formatted(date: .abbreviated, time: .omitted)
    }

    /// A date the gateway sent as text: a day or an instant, shown as a day; anything else as it is.
    static func day(text: String) -> String {
        (plainDate(text, parts: 3) ?? WireInstant.parse(text)).map(day) ?? text
    }

    /// `2026-12` in words, or as it came when it is not a month.
    static func month(text: String) -> String {
        plainDate(text, parts: 2)?.formatted(.dateTime.month(.wide).year()) ?? text
    }

    /// A date written `2026-12-23` or `2026-12`, at noon so that no time zone moves it to another day.
    private static func plainDate(_ text: String, parts: Int) -> Date? {
        let numbers = text.split(separator: "-", omittingEmptySubsequences: false).map { Int($0) }
        guard numbers.count == parts, let year = numbers[0], let month = numbers[1], year > 999 else { return nil }
        let day = parts == 3 ? numbers[2] : 1
        guard let day, (1 ... 12).contains(month), (1 ... 31).contains(day) else { return nil }
        return Calendar(identifier: .gregorian).date(from: DateComponents(year: year, month: month, day: day, hour: 12))
    }

    /// A code the gateway sent, made readable for a value this build has no words for:
    /// `near-duplicate` reads "Near duplicate".
    static func humanized(_ code: String) -> String {
        let words = code.split { $0 == "-" || $0 == "_" || $0 == " " }.joined(separator: " ")
        return capitalized(words)
    }

    static func capitalized(_ text: String) -> String {
        text.prefix(1).uppercased() + text.dropFirst()
    }
}

extension [Double] {
    /// At most `buckets` bars, each the highest of the samples it stands for, so a spike is never lost.
    func downsampled(to buckets: Int = 60) -> [Double] {
        guard count > buckets else { return self }
        let size = (count + buckets - 1) / buckets
        return stride(from: 0, to: count, by: size).map { self[$0 ..< Swift.min($0 + size, count)].max() ?? 0 }
    }
}
