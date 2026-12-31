// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

extension String {
    private static let minorWords: Set<String> = [
        "a", "an", "the", "and", "or", "but", "to", "in", "on", "at", "for", "of", "with", "as", "by", "from", "into",
    ]

    /// English wording shared with the iPhone, which writes buttons in sentence case, as a Mac button writes it:
    /// every word starts with a capital except the small ones between the first and the last.
    public var asButtonTitle: String {
        let words = split(separator: " ", omittingEmptySubsequences: false).map(String.init)
        return words.enumerated().map { index, word in
            let inside = index > 0 && index < words.count - 1
            return inside && Self.minorWords.contains(word) ? word : word.prefix(1).uppercased() + word.dropFirst()
        }.joined(separator: " ")
    }
}
