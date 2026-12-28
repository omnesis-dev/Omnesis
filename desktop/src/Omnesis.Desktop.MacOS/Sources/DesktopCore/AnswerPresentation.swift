// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// A small text-only Markdown projection. Images and HTML never create remote resources.
public enum DesktopAnswerBlock: Equatable, Sendable {
    case paragraph(String), heading(String), quote(String), rule
    /// A list item; `depth` counts the levels it is nested under another item.
    case bullet(String, depth: Int = 0)
    case numbered(String, String, depth: Int = 0)
    case code(String, language: String = "")
    /// A pipe table. Rows are padded or trimmed to the header's width.
    case table(header: [String], rows: [[String]])

    public static func parse(_ source: String) -> [Self] {
        let lines = source.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        var blocks: [Self] = [], paragraph: [String] = [], code: [String] = [], quote: [String] = []
        var fence: (marker: Character, length: Int)?, language = ""
        func flush() {
            if !paragraph.isEmpty {
                blocks.append(.paragraph(paragraph.joined(separator: "\n")))
                paragraph = []
            }
            if !quote.isEmpty {
                blocks.append(.quote(quote.joined(separator: "\n")))
                quote = []
            }
        }
        var index = 0
        while index < lines.count {
            if Task.isCancelled { return [] }
            let line = lines[index]
            index += 1
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if let open = fence {
                // Only a bare run of the opening character, at least as long, closes the block; a line such as
                // "```swift" inside it is code.
                if trimmed.count >= open.length, trimmed.allSatisfy({ $0 == open.marker }) {
                    blocks.append(.code(code.joined(separator: "\n"), language: language))
                    code = []
                    fence = nil
                } else { code.append(line) }
                continue
            }
            if let marker = trimmed.first, marker == "`" || marker == "~" {
                let length = trimmed.prefix(while: { $0 == marker }).count
                if length >= 3 {
                    flush()
                    fence = (marker, length)
                    language = trimmed.dropFirst(length).trimmingCharacters(in: .whitespaces)
                    continue
                }
            }
            if trimmed.isEmpty {
                flush()
                continue
            }
            if trimmed.hasPrefix(">") {
                if !paragraph.isEmpty { flush() }
                quote.append(String(trimmed.dropFirst().drop(while: { $0 == " " })))
                continue
            }
            if !quote.isEmpty { flush() }
            if isRule(trimmed) {
                flush()
                blocks.append(.rule)
                continue
            }
            let hashes = trimmed.prefix(while: { $0 == "#" }).count
            if (1 ... 6).contains(hashes), trimmed.dropFirst(hashes).first == " " {
                flush()
                blocks.append(.heading(String(trimmed.dropFirst(hashes + 1))))
                continue
            }
            if trimmed.hasPrefix("|"), index < lines.count, let columns = separatorColumns(lines[index]) {
                flush()
                let header = cells(trimmed)
                index += 1
                var rows: [[String]] = []
                while index < lines.count {
                    let row = lines[index].trimmingCharacters(in: .whitespaces)
                    guard row.hasPrefix("|") else { break }
                    rows.append(fit(cells(row), to: max(columns, header.count)))
                    index += 1
                }
                blocks.append(.table(header: fit(header, to: max(columns, header.count)), rows: rows))
                continue
            }
            let depth = indentation(line)
            if trimmed.hasPrefix("- ") || trimmed.hasPrefix("* ") || trimmed.hasPrefix("+ ") {
                flush()
                blocks.append(.bullet(String(trimmed.dropFirst(2)), depth: depth))
                continue
            }
            let digits = trimmed.prefix(while: { $0.isASCII && $0.isNumber })
            if !digits.isEmpty, digits.count < 10, trimmed.dropFirst(digits.count).hasPrefix(". ") {
                flush()
                blocks.append(.numbered(String(digits), String(trimmed.dropFirst(digits.count + 2)), depth: depth))
                continue
            }
            paragraph.append(line)
        }
        flush()
        if fence != nil { blocks.append(.code(code.joined(separator: "\n"), language: language)) }
        return blocks
    }

    public static func allowsLink(_ url: URL) -> Bool {
        url.scheme?.lowercased() == "https" && url.host != nil && url.user == nil && url.password == nil
    }

    private static func isRule(_ trimmed: String) -> Bool {
        let compact = trimmed.filter { $0 != " " }
        guard compact.count >= 3, let first = compact.first, "-*_".contains(first) else { return false }
        return compact.allSatisfy { $0 == first }
    }

    /// Nesting level of a list item: two spaces, or one tab, per level.
    private static func indentation(_ line: String) -> Int {
        var width = 0
        for character in line {
            if character == " " { width += 1 } else if character == "\t" { width += 2 } else { break }
        }
        return min(width / 2, 4)
    }

    private static func cells(_ row: String) -> [String] {
        var body = Substring(row)
        if body.hasPrefix("|") { body = body.dropFirst() }
        if body.hasSuffix("|") { body = body.dropLast() }
        return body.split(separator: "|", omittingEmptySubsequences: false)
            .map { $0.trimmingCharacters(in: .whitespaces) }
    }

    /// The column count of a `| --- | :---: |` separator row, or nil when the line is not one. A cell needs
    /// one dash at least, so a compact `|--|` counts.
    private static func separatorColumns(_ line: String) -> Int? {
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        guard trimmed.hasPrefix("|") || trimmed.hasPrefix(":") || trimmed.hasPrefix("-") else { return nil }
        let columns = cells(trimmed)
        guard !columns.isEmpty, columns.allSatisfy({ cell in
            cell.contains("-") && cell.allSatisfy { "-: ".contains($0) }
        }) else { return nil }
        return columns.count
    }

    private static func fit(_ row: [String], to width: Int) -> [String] {
        row.count >= width ? Array(row.prefix(width)) : row + Array(repeating: "", count: width - row.count)
    }
}
