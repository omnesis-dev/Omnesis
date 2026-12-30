// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The words the app writes around an item of a document: who wrote it, when,
/// what it answers, and what VoiceOver says for its row. Times are written in
/// the reader's locale and time zone, whatever zone the source labelled its
/// lines in.
public struct DocumentItemWording: Sendable {
    /// What the source calls one item, as the gateway serves it: "message",
    /// "call". Nil when it names none.
    public let noun: String?
    /// Whether a time carries its date, because the time alone would not place it.
    public let showsDay: Bool
    public let locale: Locale
    public let timeZone: TimeZone

    public init(noun: String?, showsDay: Bool, locale: Locale = .current, timeZone: TimeZone = .current) {
        self.noun = noun.flatMap { $0.isEmpty ? nil : $0 }
        self.showsDay = showsDay
        self.locale = locale
        self.timeZone = timeZone
    }

    /// The nouns this build has sentences for. Any other word, and a source
    /// that names none, reads as an entry: a word nobody translated would
    /// stand untranslated in the reader's sentence.
    private enum Noun: String {
        case message, call, voicemail, turn, comment, entry
    }

    private var knownNoun: Noun {
        noun.flatMap(Noun.init(rawValue:)) ?? .entry
    }

    /// "In reply to an earlier message", in the source's own word for one item.
    public var replyToEarlier: String {
        switch knownNoun {
        case .message: String(localized: "In reply to an earlier message")
        case .call: String(localized: "In reply to an earlier call")
        case .voicemail: String(localized: "In reply to an earlier voicemail")
        case .turn: String(localized: "In reply to an earlier turn")
        case .comment: String(localized: "In reply to an earlier comment")
        case .entry: String(localized: "In reply to an earlier entry")
        }
    }

    /// The same, for an item of the document titled `title`.
    public func replyToEarlier(in title: String) -> String {
        switch knownNoun {
        case .message: String(localized: "In reply to an earlier message in \(title)")
        case .call: String(localized: "In reply to an earlier call in \(title)")
        case .voicemail: String(localized: "In reply to an earlier voicemail in \(title)")
        case .turn: String(localized: "In reply to an earlier turn in \(title)")
        case .comment: String(localized: "In reply to an earlier comment in \(title)")
        case .entry: String(localized: "In reply to an earlier entry in \(title)")
        }
    }

    /// The name an author is shown under.
    public func authorName(_ author: DocumentItemAuthor?) -> String? {
        guard let author else { return nil }
        if author.isSelf { return String(localized: "You") }
        if let name = author.displayName { return name }
        return author.isAgent ? String(localized: "Agent") : nil
    }

    /// The name the writer of `item` is shown under.
    public func authorName(of item: DocumentItem) -> String? {
        item.isFromSelf ? String(localized: "You") : authorName(item.author)
    }

    /// When `date` was, on the reader's clock.
    public func time(_ date: Date) -> String {
        date.formatted(Date.FormatStyle(
            date: showsDay ? .abbreviated : .omitted,
            time: .shortened,
            locale: locale,
            timeZone: timeZone
        ))
    }

    /// "In reply to …" above `item`: the parent's author where one is named,
    /// and the document that holds the parent when it is another one.
    public func replyTitle(_ reply: DocumentBodyLayout.Reply, from item: DocumentItem) -> String {
        let toSelf = item.flags.contains(.repliesToSelf)
        switch reply {
        case .here(_, let author, let servedName, _):
            if toSelf || author?.isSelf == true { return String(localized: "In reply to you") }
            guard let name = named(author?.displayName ?? servedName) else { return replyToEarlier }
            return String(localized: "In reply to \(name)")
        case .elsewhere(let route, let servedName):
            let title = named(route.title)
            if toSelf {
                return title.map { String(localized: "In reply to you in \($0)") } ?? String(localized: "In reply to you")
            }
            switch (named(servedName), title) {
            case (let name?, let title?): return String(localized: "In reply to \(name) in \(title)")
            case (let name?, nil): return String(localized: "In reply to \(name)")
            case (nil, let title?): return replyToEarlier(in: title)
            case (nil, nil): return replyToEarlier
            }
        case .unavailable:
            return "\(replyToEarlier) · \(String(localized: "Not available here"))"
        }
    }

    /// Whether the app marks `block` as edited itself. A source that writes
    /// something after the words says so there, and a second marker would
    /// repeat it.
    public func marksEdited(_ block: DocumentBodyLayout.ItemBlock) -> Bool {
        guard block.item.flags.contains(.edited), case .words(_, _, let trail) = block.content else { return false }
        return trail.isEmpty
    }

    /// What the mark on an item whose words were spoken is called.
    public var voiceNote: String {
        String(localized: "Voice note")
    }

    private func named(_ text: String?) -> String? {
        text.flatMap { $0.isEmpty ? nil : $0 }
    }

    /// What VoiceOver says for the row of `block`: its author, its time and
    /// its words, then what the app marks on it and what the source wrote
    /// after the words.
    public func accessibilityLabel(for block: DocumentBodyLayout.ItemBlock) -> String {
        let item = block.item
        var parts: [String] = []
        switch block.content {
        case .words(let words, let literal, let trail):
            parts = [authorName(of: item), time(item.at)].compactMap { $0 }
            if item.isTranscribed { parts.append(voiceNote) }
            parts.append(literal ? words : Self.spoken(words))
            if marksEdited(block) { parts.append(String(localized: "Edited")) }
            if item.flags.contains(.mentionsSelf) { parts.append(String(localized: "Mentions you")) }
            if item.isAutomated { parts.append(String(localized: "Automated")) }
            parts.append(contentsOf: trail.map(Self.spoken))
        case .whole(let whole):
            parts = [time(item.at), Self.spoken(whole)]
        }
        return parts
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
            .joined(separator: ", ")
    }

    /// Markdown as the text it shows, without its markup.
    static func spoken(_ markdown: String) -> String {
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        guard let parsed = try? AttributedString(markdown: markdown, options: options) else { return markdown }
        return String(parsed.characters)
    }
}
