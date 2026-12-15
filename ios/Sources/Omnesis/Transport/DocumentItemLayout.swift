// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// A document body cut along its items: the text outside any item, and one
/// block per item, in body order. Built once per document so a reading view
/// never slices `content` while it scrolls.
///
/// A block is shown one of two ways, decided by the item's facts alone and
/// never by reading what the source wrote. An item with an author and words
/// of its own shows those words under a byline the app writes; the source's
/// label and quote lines in front of them restate that byline and the reply
/// link, and are left out. Any other item (a system line, an attachment, a
/// call) shows everything its range covers, as written.
public struct DocumentBodyLayout: Sendable, Equatable {
    /// What an item answers, resolved against this document.
    public enum Reply: Sendable, Equatable {
        /// The parent is `anchor` in this document. `author` is the parent
        /// item's own; `authorName` is the gateway's name for its writer.
        case here(anchor: String, author: DocumentItemAuthor?, authorName: String?, excerpt: String?)
        /// The parent is an item of another readable document.
        case elsewhere(route: DocumentRoute, authorName: String?)
        /// The parent is not in this document and no readable document holds it.
        case unavailable
    }

    /// What a block shows.
    public enum Content: Sendable, Equatable {
        /// The author's own words, as Markdown unless `literal` (the source
        /// put them inside a code fence), then each non-empty line the source
        /// wrote after them (an edit marker, reactions, attachments).
        case words(String, literal: Bool, trail: [String])
        /// Everything the item's range covers, as inline Markdown.
        case whole(String)
    }

    public struct ItemBlock: Sendable, Equatable {
        public let item: DocumentItem
        /// The scroll target of this block, unique within the layout.
        public let anchor: String
        public let content: Content
        public let reply: Reply?
    }

    public enum Segment: Sendable, Equatable, Identifiable {
        /// Markdown outside any item.
        case text(id: String, markdown: String)
        case item(ItemBlock)

        public var id: String {
            switch self {
            case .text(let id, _): id
            case .item(let block): block.anchor
            }
        }
    }

    public let segments: [Segment]
    /// Whether every item falls on one calendar day, so a time alone places it.
    public let singleDay: Bool
    /// Whether some item is not the owner's own, so marking the owner's items
    /// tells them apart from the rest.
    public let mixedAuthorship: Bool
    private let anchors: [String: String]

    /// The scroll target of the item `id`, when this layout holds it.
    public func anchor(forItem id: String) -> String? {
        anchors[id]
    }

    /// Cuts `content` along `items`. Returns nil — the caller renders the
    /// body whole — when there are no items, or when any range is out of
    /// bounds, reversed, overlapping its predecessor, or lands inside a
    /// character.
    public static func make(
        content: String,
        items: [DocumentItem]?,
        calendar: Calendar = .current
    )
        -> DocumentBodyLayout? {
        guard let items, !items.isEmpty else { return nil }
        var cursor = Cursor(content: content)
        var pieces: [Piece] = []
        pieces.reserveCapacity(items.count)
        for item in items {
            guard item.start >= cursor.offset, item.end >= item.start else { return nil }
            guard let gap = cursor.advance(to: item.start) else { return nil }
            let start = cursor.position
            var before: Substring?
            var words: Substring?
            var wordsStartLine = true
            if let range = item.textRange {
                guard range.lowerBound >= item.start, range.upperBound <= item.end else { return nil }
                guard let lead = cursor.advance(to: range.lowerBound) else { return nil }
                wordsStartLine = cursor.isAtLineStart
                guard let text = cursor.advance(to: range.upperBound) else { return nil }
                before = lead
                words = text
            }
            guard let rest = cursor.advance(to: item.end) else { return nil }
            pieces.append(Piece(
                item: item,
                gap: gap,
                whole: cursor.text(since: start),
                lead: before,
                words: words,
                rest: rest,
                wordsStartLine: wordsStartLine
            ))
        }
        return assemble(pieces, tail: cursor.remainder, calendar: calendar)
    }

    private struct Piece {
        let item: DocumentItem
        /// The text between the previous item and this one.
        let gap: Substring
        /// Everything the item's range covers.
        let whole: Substring
        /// Before the words. Nil for an item without a text range.
        let lead: Substring?
        let words: Substring?
        /// After the words; the whole range when the item has no text range.
        let rest: Substring

        /// Whether the words start a line of the body. Words that start
        /// partway through one are inline text, whatever they open with.
        let wordsStartLine: Bool

        /// The words, when the item has some of its author's own.
        var ownWords: Substring? {
            guard let words, !words.isEmpty else { return nil }
            return words
        }
    }

    private static func assemble(_ pieces: [Piece], tail: Substring, calendar: Calendar) -> DocumentBodyLayout {
        var anchors: [String: String] = [:]
        var anchorOfPiece: [String] = []
        anchorOfPiece.reserveCapacity(pieces.count)
        for (index, piece) in pieces.enumerated() {
            if anchors[piece.item.id] == nil {
                let anchor = "item:\(piece.item.id)"
                anchors[piece.item.id] = anchor
                anchorOfPiece.append(anchor)
            } else {
                // A repeated id keeps its own row; links resolve to the first.
                anchorOfPiece.append("item:\(piece.item.id)#\(index)")
            }
        }
        var firstByItemId: [String: Piece] = [:]
        for piece in pieces where firstByItemId[piece.item.id] == nil {
            firstByItemId[piece.item.id] = piece
        }

        var segments: [Segment] = []
        segments.reserveCapacity(pieces.count * 2 + 1)
        for (index, piece) in pieces.enumerated() {
            appendText(piece.gap, id: "text:\(index)", to: &segments)
            guard let content = content(of: piece) else { continue }
            let reply = piece.item.parent.map { parent -> Reply in
                if let documentId = parent.documentId {
                    return .elsewhere(
                        route: DocumentRoute(documentId: documentId, itemId: parent.id, title: parent.title),
                        authorName: parent.authorName
                    )
                }
                // An item that names itself as its parent answers nothing this document shows.
                guard parent.id != piece.item.id, let target = firstByItemId[parent.id], let anchor = anchors[parent.id] else {
                    return .unavailable
                }
                return .here(
                    anchor: anchor,
                    author: target.item.author,
                    authorName: parent.authorName,
                    excerpt: target.ownWords.flatMap(excerpt(of:))
                )
            }
            segments.append(.item(ItemBlock(item: piece.item, anchor: anchorOfPiece[index], content: content, reply: reply)))
        }
        appendText(tail, id: "text:\(pieces.count)", to: &segments)

        let days = Set(pieces.map { calendar.startOfDay(for: $0.item.at) })
        return DocumentBodyLayout(
            segments: segments,
            singleDay: days.count <= 1,
            mixedAuthorship: pieces.contains { !$0.item.isFromSelf },
            anchors: anchors
        )
    }

    private static func appendText(_ text: Substring, id: String, to segments: inout [Segment]) {
        let trimmed = text.trimmingCharacters(in: .newlines)
        guard trimmed.contains(where: { !$0.isWhitespace }) else { return }
        segments.append(.text(id: id, markdown: trimmed))
    }

    /// What the row of `piece` shows, or nil when its range holds nothing to show.
    private static func content(of piece: Piece) -> Content? {
        guard piece.item.hasAuthor, let lead = piece.lead, let words = piece.ownWords else {
            let whole = rowMarkdown(piece.whole)
            return whole.isEmpty ? nil : .whole(whole)
        }
        if let afterFence = textAfterClosingFence(lead: lead, rest: piece.rest) {
            return .words(String(words), literal: true, trail: trailLines(afterFence))
        }
        return .words(
            piece.wordsStartLine ? String(words) : asInlineStart(words),
            literal: false,
            trail: trailLines(piece.rest)
        )
    }

    private static func trailLines(_ text: Substring) -> [String] {
        lines(of: text).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    }

    private static func lines(of text: Substring) -> [Substring] {
        text.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline)
    }

    /// When `lead` ends with a line that opens a Markdown code fence and
    /// `rest` starts with the line that closes it, what follows that closing
    /// line; otherwise nil. Words inside a fence are literal text.
    private static func textAfterClosingFence(lead: Substring, rest: Substring) -> Substring? {
        guard lead.last == "\n" else { return nil }
        let opening = lead.dropLast().split(omittingEmptySubsequences: false, whereSeparator: { $0 == "\n" }).last ?? ""
        guard let opener = fenceRun(of: opening), !opening.dropFirst(indent(of: opening) + opener.count).contains("`"),
              rest.first == "\n" else { return nil }
        let afterBreak = rest.dropFirst()
        let closing = afterBreak.prefix(while: { $0 != "\n" })
        guard let closer = fenceRun(of: closing), closer.first == opener.first, closer.count >= opener.count,
              closing.dropFirst(indent(of: closing) + closer.count).allSatisfy({ $0 == " " || $0 == "\t" }) else { return nil }
        return afterBreak.dropFirst(closing.count)
    }

    private static func indent(of line: Substring) -> Int {
        line.prefix(while: { $0 == " " }).count
    }

    /// The run of three or more backticks or tildes `line` starts with, after
    /// at most three spaces.
    private static func fenceRun(of line: Substring) -> Substring? {
        guard indent(of: line) <= 3 else { return nil }
        let text = line.dropFirst(indent(of: line))
        guard let marker = text.first, marker == "`" || marker == "~" else { return nil }
        let run = text.prefix(while: { $0 == marker })
        return run.count >= 3 ? run : nil
    }

    /// Keeps the first line of `words` a paragraph when Markdown would read
    /// its opening characters as a heading, a quote or a list.
    private static func asInlineStart(_ words: Substring) -> String {
        let text = words.drop(while: { $0 == " " || $0 == "\t" })
        let isBreak: (Character?) -> Bool = { $0 == nil || $0 == " " || $0 == "\t" || $0?.isNewline == true }
        let hashes = text.prefix(while: { $0 == "#" }).count
        if (1 ... 6).contains(hashes), isBreak(text.dropFirst(hashes).first) { return "\\" + text }
        if text.first == ">" { return "\\" + text }
        if let first = text.first, "-+*".contains(first), isBreak(text.dropFirst().first) { return "\\" + text }
        let digits = text.prefix(while: { $0.isASCII && $0.isNumber })
        let afterDigits = text.dropFirst(digits.count)
        if (1 ... 9).contains(digits.count), let mark = afterDigits.first, mark == "." || mark == ")",
           isBreak(afterDigits.dropFirst().first) {
            return String(digits) + "\\" + afterDigits
        }
        return String(text)
    }

    /// A whole range as the inline Markdown of one row. A heading marker says
    /// how a line is set and the list marker of a single line says it is a
    /// row; neither is part of the text, and inline Markdown would print both.
    private static func rowMarkdown(_ text: Substring) -> String {
        let kept = lines(of: text)
            .map { line -> Substring in
                let hashes = line.prefix(while: { $0 == "#" })
                guard (1 ... 6).contains(hashes.count), line.dropFirst(hashes.count).first == " " else { return line }
                return line.dropFirst(hashes.count).drop(while: { $0 == " " })
            }
            .joined(separator: "\n")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !kept.contains(where: \.isNewline) else { return kept }
        for marker in ["- ", "* ", "+ "] where kept.hasPrefix(marker) {
            return String(kept.dropFirst(marker.count))
        }
        return kept
    }

    private static let excerptLength = 140

    /// The words on one line, cut to `excerptLength` characters.
    private static func excerpt(of words: Substring) -> String? {
        let line = words.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        guard !line.isEmpty else { return nil }
        guard line.count > excerptLength else { return line }
        return line.prefix(excerptLength).trimmingCharacters(in: .whitespaces) + "…"
    }
}

extension DocumentItem {
    /// The owner wrote this item.
    public var isFromSelf: Bool {
        author?.isSelf == true || flags.contains(.fromSelf)
    }

    /// The item states who wrote it: the owner, or any author the source names.
    public var hasAuthor: Bool {
        author != nil || isFromSelf
    }

    /// An agent, bot or integration wrote this item.
    public var isAutomated: Bool {
        author?.isAgent == true || flags.contains(.automated)
    }
}

/// Walks `content` forward by UTF-16 offset, handing out the text between
/// stops. A stop past the end, behind the previous stop or inside a character
/// ends the walk.
private struct Cursor {
    private let content: String
    private let length: Int
    private var index: String.Index
    private(set) var offset = 0

    init(content: String) {
        self.content = content
        length = content.utf16.count
        index = content.startIndex
    }

    var remainder: Substring {
        content[index...]
    }

    /// Where the walk stands.
    var position: String.Index {
        index
    }

    /// Whether the walk stands at the start of the body or right after a line break.
    var isAtLineStart: Bool {
        index == content.startIndex || content[content.index(before: index)].isNewline
    }

    /// The text walked over since `start`, a position this cursor handed out.
    func text(since start: String.Index) -> Substring {
        content[start ..< index]
    }

    mutating func advance(to target: Int) -> Substring? {
        guard target >= offset, target <= length else { return nil }
        let units = content.utf16
        guard let moved = units.index(index, offsetBy: target - offset, limitedBy: units.endIndex),
              isCharacterBoundary(moved) else { return nil }
        let slice = content[index ..< moved]
        index = moved
        offset = target
        return slice
    }

    /// Whether `position` sits between two characters, so cutting there
    /// splits neither a surrogate pair nor a grapheme cluster.
    private func isCharacterBoundary(_ position: String.Index) -> Bool {
        if position == content.startIndex || position == content.endIndex { return true }
        guard position.samePosition(in: content.unicodeScalars) != nil else { return false }
        return content.rangeOfComposedCharacterSequence(at: position).lowerBound == position
            && content.index(after: content.index(before: position)) == position
    }
}
