// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Finds the web addresses written in plain text, for text that is shown
/// word for word: a citation's quotes, notes and record fields.
public enum TextLinks {
    /// The text with each web address as a link; everything else is unchanged.
    public static func attributed(_ text: String) -> AttributedString {
        var result = AttributedString()
        var end = text.startIndex
        for link in links(in: text) {
            result += AttributedString(String(text[end ..< link.range.lowerBound]))
            var address = AttributedString(String(text[link.range]))
            address.link = link.url
            result += address
            end = link.range.upperBound
        }
        return result + AttributedString(String(text[end...]))
    }

    /// Addresses that start with `http://`, `https://` or `www.`. One that
    /// carries a user name can pass for another site, so it stays text.
    public static func links(in text: String) -> [(range: Range<String.Index>, url: URL)] {
        guard let pattern = try? NSRegularExpression(
            pattern: #"\b(?:https?://|www\.(?=[\p{L}\p{N}]))[^\s<>"“”]+"#,
            options: .caseInsensitive
        ) else { return [] }
        return pattern.matches(in: text, range: NSRange(text.startIndex..., in: text)).compactMap { match in
            guard let found = Range(match.range, in: text) else { return nil }
            let shown = withoutTrailingPunctuation(text[found])
            let address = shown.lowercased().hasPrefix("www.") ? "https://\(shown)" : String(shown)
            guard let url = URL(string: address), url.host?.isEmpty == false,
                  url.user == nil, url.password == nil else { return nil }
            return (shown.startIndex ..< shown.endIndex, url)
        }
    }

    /// A sentence's own punctuation is not part of the address it ends with.
    private static func withoutTrailingPunctuation(_ address: Substring) -> Substring {
        var link = address
        while let last = link.last {
            let closesNothing = last == ")"
                && link.filter { $0 == ")" }.count > link.filter { $0 == "(" }.count
            guard closesNothing || ".,;:!?'\"*_~".contains(last) else { break }
            link = link.dropLast()
        }
        return link
    }
}
