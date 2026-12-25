// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Text as its UTF-16 units. A Swift string joins "\r\n" into one character and calls two spellings of "é" equal;
/// a policy has to come back exactly as it was, so it is read and cut as units.
typealias PolicyUnits = [UInt16]

extension StringProtocol {
    var policyUnits: PolicyUnits {
        Array(utf16)
    }

    /// The same text unit for unit, where `==` would also accept another spelling of an accented letter.
    func isIdentical(to other: some StringProtocol) -> Bool {
        utf8.elementsEqual(other.utf8)
    }
}

extension UInt16 {
    static let newline: UInt16 = 10
    static let carriageReturn: UInt16 = 13
    static let space: UInt16 = 32
    static let hash: UInt16 = 35
    static let bar: UInt16 = 124

    /// What the gateway trims from the cells of a table.
    var isPolicyWhitespace: Bool {
        switch self {
        case 0x9 ... 0xD, 0x20, 0xA0, 0x1680, 0x2000 ... 0x200A, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF: true
        default: false
        }
    }

    /// What makes a line blank between sections.
    var isPolicyBlank: Bool {
        self == .space || self == 0x9 || self == .carriageReturn || self == .newline
    }
}

extension PolicyUnits {
    var policyString: String {
        String(decoding: self, as: UTF16.self)
    }

    var isBlankPolicyText: Bool {
        allSatisfy(\.isPolicyBlank)
    }

    /// The lines between line feeds, each keeping its carriage return.
    var policyLines: [PolicyUnits] {
        split(separator: .newline, omittingEmptySubsequences: false).map(Array.init)
    }

    var trimmedPolicyText: PolicyUnits {
        guard let first = firstIndex(where: { !$0.isPolicyWhitespace }),
              let last = lastIndex(where: { !$0.isPolicyWhitespace }) else { return [] }
        return Array(self[first ... last])
    }

    var withoutCarriageReturn: PolicyUnits {
        last == .carriageReturn ? Array(dropLast()) : self
    }

    func firstPlace(of search: PolicyUnits, from start: Int = 0) -> Int? {
        guard let first = search.first, count >= search.count else { return nil }
        var at = start
        while at <= count - search.count {
            if self[at] == first, self[at ..< at + search.count].elementsEqual(search) { return at }
            at += 1
        }
        return nil
    }

    func containsText(_ search: PolicyUnits) -> Bool {
        firstPlace(of: search) != nil
    }

    func replacingFirst(_ search: PolicyUnits, with replacement: PolicyUnits) -> PolicyUnits {
        guard let at = firstPlace(of: search) else { return self }
        return replacing(at ..< at + search.count, with: replacement)
    }

    func replacing(_ place: Range<Int>, with words: PolicyUnits) -> PolicyUnits {
        var next = self
        next.replaceSubrange(place, with: words)
        return next
    }
}

extension [PolicyUnits] {
    var joinedPolicyLines: PolicyUnits {
        [UInt16](joined(separator: [UInt16.newline]))
    }
}
