// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// A document body cut along its items: the text outside any item, and one
/// block per item, in body order. Built once per document so a reading view
/// never slices `content` while it scrolls.
///
/// Every character an item's range covers stays visible. A block separates
/// the author's own words from what the source wrote around them (its time
/// and name label, quote lines, media placeholders, reactions, edit markers)
/// and shows that surrounding text as written, because how a source labels a
/// line is its own business and differs from one source to the next.
public struct DocumentBodyLayout: Sendable, Equatable {
    /// How a line the source wrote around an item's words is set.
    public enum ContextKind: Sendable, Equatable {
        case plain
        /// A Markdown quote line, without its `>` marker.
        case quote
    }

    /// One line the source wrote around an item's words.
    public struct ContextLine: Sendable, Equatable {
        public let kind: ContextKind
        /// Inline Markdown.
        public let text: String
    }

    /// What an item answers, resolved against this document.
    public enum Reply: Sendable, Equatable {
        /// The parent is `anchor` in this document.
        case here(anchor: String, author: DocumentItemAuthor?, at: Date, excerpt: String?)
        /// The parent is an item of another readable document.
        case elsewhere(route: DocumentRoute, at: Date?)
        /// The parent is not in this document and no readable document holds it.
        case unavailable
    }

    public struct ItemBlock: Sendable, Equatable {
        public let item: DocumentItem
        /// The scroll target of this block, unique within the layout.
        public let anchor: String
        /// What the source wrote before the words.
        public let lead: [ContextLine]
        /// The author's own words, as Markdown unless `wordsAreLiteral`.
        /// Nil for an item without a text range.
        public let words: String?
        /// The source put the words inside a code fence: they are shown as
        /// written, never interpreted as Markdown.
        public let wordsAreLiteral: Bool
        /// What the source wrote after the words.
        public let trail: [ContextLine]
        /// The whole range of an item without a text range, as Markdown.
        public let whole: String?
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
            var before: Substring?
            var words: Substring?
            if let range = item.textRange {
                guard range.lowerBound >= item.start, range.upperBound <= item.end else { return nil }
                guard let lead = cursor.advance(to: range.lowerBound),
                      let text = cursor.advance(to: range.upperBound) else { return nil }
                before = lead
                words = text
            }
            guard let rest = cursor.advance(to: item.end) else { return nil }
            pieces.append(Piece(item: item, gap: gap, lead: before, words: words, rest: rest))
        }
        return assemble(pieces, tail: cursor.remainder, calendar: calendar)
    }

    private struct Piece {
        let item: DocumentItem
        /// The text between the previous item and this one.
        let gap: Substring
        let lead: Substring?
        let words: Substring?
        /// After the words; the whole range when the item has no words.
        let rest: Substring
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
            guard piece.item.end > piece.item.start else { continue }
            let reply = piece.item.parent.map { parent -> Reply in
                if let documentId = parent.documentId {
                    return .elsewhere(
                        route: DocumentRoute(documentId: documentId, itemId: parent.id, title: parent.title),
                        at: parent.at
                    )
                }
                guard let target = firstByItemId[parent.id], let anchor = anchors[parent.id] else { return .unavailable }
                return .here(
                    anchor: anchor,
                    author: target.item.author,
                    at: target.item.at,
                    excerpt: target.words.flatMap(excerpt(of:))
                )
            }
            segments.append(.item(block(for: piece, anchor: anchorOfPiece[index], reply: reply)))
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

    private static func block(for piece: Piece, anchor: String, reply: Reply?) -> ItemBlock {
        guard let lead = piece.lead, let words = piece.words else {
            return ItemBlock(
                item: piece.item,
                anchor: anchor,
                lead: [],
                words: nil,
                wordsAreLiteral: false,
                trail: [],
                whole: withoutListMarker(piece.rest.trimmingCharacters(in: .whitespacesAndNewlines)),
                reply: reply
            )
        }
        var leadLines = lines(of: lead)
        var trailLines = lines(of: piece.rest)
        var literal = false
        if let openerIndex = leadLines.lastIndex(where: { !isBlank($0) }),
           let opener = fence(of: leadLines[openerIndex]),
           let closerIndex = trailLines.firstIndex(where: { !isBlank($0) }),
           let closer = fence(of: trailLines[closerIndex]),
           closer.first == opener.first, closer.count >= opener.count {
            literal = true
            leadLines.remove(at: openerIndex)
            trailLines.remove(at: closerIndex)
        }
        return ItemBlock(
            item: piece.item,
            anchor: anchor,
            lead: contextLines(leadLines),
            words: String(words),
            wordsAreLiteral: literal,
            trail: contextLines(trailLines),
            whole: nil,
            reply: reply
        )
    }

    private static func isBlank(_ line: Substring) -> Bool {
        line.allSatisfy(\.isWhitespace)
    }

    private static func lines(of text: Substring) -> [Substring] {
        text.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline)
    }

    /// The run of backticks or tildes that makes `line` a code-fence line.
    private static func fence(of line: Substring) -> Substring? {
        let trimmed = line.drop(while: { $0 == " " })
        guard let marker = trimmed.first, marker == "`" || marker == "~" else { return nil }
        let run = trimmed.prefix(while: { $0 == marker })
        guard run.count >= 3, !trimmed.dropFirst(run.count).contains(marker) else { return nil }
        return run
    }

    /// Reads lines as inline Markdown: a heading or quote marker says how the
    /// source set the line, and is not part of its text.
    private static func contextLines(_ lines: [Substring]) -> [ContextLine] {
        lines.compactMap { line in
            var text = Substring(line.trimmingCharacters(in: .whitespaces))
            var kind = ContextKind.plain
            if text.hasPrefix(">") {
                kind = .quote
                text = text.dropFirst().drop(while: { $0 == " " })
            } else {
                let hashes = text.prefix(while: { $0 == "#" })
                if (1 ... 6).contains(hashes.count), text.dropFirst(hashes.count).first == " " {
                    text = text.dropFirst(hashes.count).drop(while: { $0 == " " })
                }
            }
            if kind == .plain, text.hasSuffix(":") {
                text = text.dropLast()
            }
            let shown = text.trimmingCharacters(in: .whitespaces)
            return shown.isEmpty ? nil : ContextLine(kind: kind, text: shown)
        }
    }

    /// A one-line item is its own row, so a list marker in front of it has
    /// nothing left to say.
    private static func withoutListMarker(_ text: String) -> String {
        guard !text.contains(where: \.isNewline) else { return text }
        for marker in ["- ", "* ", "+ "] where text.hasPrefix(marker) {
            return String(text.dropFirst(marker.count))
        }
        return text
    }

    private static let excerptLength = 80

    private static func excerpt(of words: Substring) -> String? {
        guard let line = lines(of: words)
            .map({ $0.trimmingCharacters(in: .whitespaces) })
            .first(where: { !$0.isEmpty }) else { return nil }
        return line.count > excerptLength ? String(line.prefix(excerptLength)) + "…" : line
    }
}

extension DocumentItem {
    /// The owner wrote this item.
    public var isFromSelf: Bool {
        author?.isSelf == true || flags.contains(.fromSelf)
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
