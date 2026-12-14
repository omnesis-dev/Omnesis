// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// A person screen to open from a document.
struct DocumentPersonRoute: Hashable, Identifiable {
    let id: String
    let name: String?
}

/// The words the app adds around an item: who wrote it, when, and what it answers.
@available(iOS 17.0, *)
enum DocumentItemText {
    /// The name an item's author is shown under, where the app names them itself.
    static func authorName(_ author: DocumentItemAuthor?) -> String? {
        guard let author else { return nil }
        if author.isSelf { return String(localized: "You") }
        if let name = author.personName ?? author.name, !name.isEmpty { return name }
        return author.isAgent ? String(localized: "Agent") : nil
    }

    /// A clock time, with the date in front when the time alone would not place it.
    static func time(_ date: Date, withDay: Bool) -> String {
        date.formatted(date: withDay ? .abbreviated : .omitted, time: .shortened)
    }

    /// Who and when, for a caption the app writes itself.
    static func byline(for item: DocumentItem, singleDay: Bool) -> String {
        [authorName(item.author), time(item.at, withDay: !singleDay)]
            .compactMap { $0 }
            .joined(separator: " · ")
    }

    /// What VoiceOver says for an item's caption: author, time and markers.
    static func accessibilityLabel(for item: DocumentItem, singleDay: Bool) -> String {
        var parts = [authorName(item.author), time(item.at, withDay: !singleDay)].compactMap { $0 }
        if item.flags.contains(.edited) { parts.append(String(localized: "Edited")) }
        if item.flags.contains(.mentionsSelf) { parts.append(String(localized: "Mentions you")) }
        if item.isAutomated { parts.append(String(localized: "Automated")) }
        return parts.joined(separator: ", ")
    }

    static func replyTitle(_ reply: DocumentBodyLayout.Reply, from item: DocumentItem) -> String {
        switch reply {
        case .here(_, let author, let at, _):
            let sameDay = Calendar.current.isDate(at, inSameDayAs: item.at)
            let lead = authorName(author).map { String(localized: "In reply to \($0)") }
                ?? String(localized: "In reply to an earlier entry")
            return "\(lead) · \(time(at, withDay: !sameDay))"
        case .elsewhere(let route, let at):
            let lead = route.title.flatMap { $0.isEmpty ? nil : $0 }.map { String(localized: "In reply to \($0)") }
                ?? String(localized: "In reply to an entry in another document")
            return at.map { "\(lead) · \(time($0, withDay: true))" } ?? lead
        case .unavailable:
            return String(localized: "In reply to an entry that is not available here")
        }
    }
}

/// The rows of an itemized body, one per segment. It is a bare `ForEach` so
/// a lazy stack around it builds only the rows on screen, and each row's
/// identity is its segment id, which a `ScrollViewProxy` can scroll to.
@available(iOS 17.0, *)
struct DocumentItemRows: View {
    let layout: DocumentBodyLayout
    /// The anchor of the row to draw highlighted.
    var highlighted: String?
    /// Whether rows may leave this document (people, other documents).
    var leavesDocument = true
    var onOpenPerson: (DocumentPersonRoute) -> Void = { _ in }
    var onOpenReply: (DocumentBodyLayout.Reply) -> Void = { _ in }

    var body: some View {
        ForEach(layout.segments) { segment in
            switch segment {
            case .text(_, let markdown):
                MarkdownView(text: markdown)
            case .item(let block):
                DocumentItemRow(
                    block: block,
                    singleDay: layout.singleDay,
                    marksOwnItems: layout.mixedAuthorship,
                    highlighted: highlighted == block.anchor,
                    leavesDocument: leavesDocument,
                    onOpenPerson: onOpenPerson,
                    onOpenReply: onOpenReply
                )
            }
        }
    }
}

/// One item of a document: what the source wrote around the words as a quiet
/// caption, the words themselves, and the markers and links the app adds.
@available(iOS 17.0, *)
struct DocumentItemRow: View {
    let block: DocumentBodyLayout.ItemBlock
    let singleDay: Bool
    /// Whether the owner's own items are set apart from the others.
    var marksOwnItems = true
    var highlighted = false
    var leavesDocument = true
    var onOpenPerson: (DocumentPersonRoute) -> Void = { _ in }
    var onOpenReply: (DocumentBodyLayout.Reply) -> Void = { _ in }

    @State private var cache = MarkdownCache()

    private var item: DocumentItem {
        block.item
    }

    private var isSystem: Bool {
        item.flags.contains(.system)
    }

    private var isMarkedOwn: Bool {
        marksOwnItems && item.isFromSelf && !isSystem
    }

    private var person: DocumentPersonRoute? {
        // The owner's own items are marked as theirs; a link to themselves adds nothing.
        guard leavesDocument, let author = item.author, !author.isSelf, let personId = author.personId else { return nil }
        return DocumentPersonRoute(id: personId, name: author.personName ?? author.name)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let reply = block.reply {
                DocumentItemReplyLink(
                    reply: reply,
                    item: item,
                    // A quote line from the source already shows the original's words.
                    showsExcerpt: !block.lead.contains { $0.kind == .quote },
                    leavesDocument: leavesDocument,
                    action: { onOpenReply(reply) }
                )
            }
            if let words = block.words {
                ForEach(Array(leadAbove.enumerated()), id: \.offset) { _, line in
                    contextLine(line)
                }
                caption
                wordsView(words)
                ForEach(Array(block.trail.enumerated()), id: \.offset) { _, line in
                    contextLine(line)
                }
            } else if let whole = block.whole {
                wholeView(whole)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.leading, 10)
        .overlay(alignment: .leading) {
            if isMarkedOwn {
                RoundedRectangle(cornerRadius: 1)
                    .fill(Theme.accent.opacity(0.55))
                    .frame(width: 2)
            }
        }
        .padding(.vertical, 4)
        .padding(.horizontal, 6)
        .background {
            RoundedRectangle(cornerRadius: 8)
                .fill(Theme.accent.opacity(highlighted ? 0.16 : 0))
        }
        .padding(.horizontal, -6)
    }

    // MARK: - Caption

    /// The source's own label line for the words, when it wrote one right
    /// before them.
    private var labelLine: DocumentBodyLayout.ContextLine? {
        guard let last = block.lead.last, last.kind == .plain else { return nil }
        return last
    }

    private var leadAbove: [DocumentBodyLayout.ContextLine] {
        labelLine == nil ? block.lead : Array(block.lead.dropLast())
    }

    @ViewBuilder
    private var caption: some View {
        let label = DocumentItemText.accessibilityLabel(for: item, singleDay: singleDay)
        if let person {
            Button {
                onOpenPerson(person)
            } label: {
                captionLine(linksPerson: true)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(label)
            .accessibilityHint(String(localized: "Opens this person"))
        } else {
            captionLine(linksPerson: false)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(label)
        }
    }

    private func captionLine(linksPerson: Bool) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Group {
                if let labelLine {
                    Text(cache.inline(labelLine.text))
                } else {
                    Text(DocumentItemText.byline(for: item, singleDay: singleDay))
                }
            }
            .scaledFont(size: 12)
            .foregroundStyle(Theme.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
            DocumentItemMarkers(item: item, showsPersonLink: linksPerson)
            Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
    }

    // MARK: - Content

    @ViewBuilder
    private func wordsView(_ words: String) -> some View {
        if block.wordsAreLiteral {
            Text(words)
                .scaledFont(size: 14)
                .foregroundStyle(Theme.textPrimary)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
        } else {
            MarkdownView(text: words)
        }
    }

    /// An item without words of its own: the line as the source wrote it,
    /// with the app's markers beside it.
    private func wholeView(_ whole: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            if isSystem {
                Text(cache.inline(whole))
                    .scaledFont(size: 12)
                    .foregroundStyle(Theme.textMuted)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                MarkdownView(text: whole)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let person {
                Button {
                    onOpenPerson(person)
                } label: {
                    DocumentItemMarkers(item: item, showsPersonLink: true)
                        .frame(minWidth: 28, minHeight: 28)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(DocumentItemText.accessibilityLabel(for: item, singleDay: singleDay))
                .accessibilityHint(String(localized: "Opens this person"))
            } else {
                DocumentItemMarkers(item: item, showsPersonLink: false)
            }
        }
    }

    @ViewBuilder
    private func contextLine(_ line: DocumentBodyLayout.ContextLine) -> some View {
        switch line.kind {
        case .plain:
            Text(cache.inline(line.text))
                .scaledFont(size: 12)
                .foregroundStyle(Theme.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
        case .quote:
            Text(cache.inline(line.text))
                .scaledFont(size: 12)
                .italic()
                .foregroundStyle(Theme.textMuted)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.leading, 8)
                .overlay(alignment: .leading) {
                    Rectangle()
                        .fill(Theme.borderLight)
                        .frame(width: 2)
                }
        }
    }
}

/// The small markers the app sets beside an item: an automated author, an
/// edit, a mention of the owner, a link to the author.
@available(iOS 17.0, *)
struct DocumentItemMarkers: View {
    let item: DocumentItem
    let showsPersonLink: Bool

    var body: some View {
        HStack(spacing: 5) {
            if item.isAutomated {
                glyph("sparkles", tint: Theme.textMuted)
            }
            if item.flags.contains(.edited) {
                glyph("pencil", tint: Theme.textMuted)
            }
            if item.flags.contains(.mentionsSelf) {
                glyph("at", tint: Theme.accent)
            }
            if showsPersonLink {
                glyph("person.crop.circle", tint: Theme.accent)
            }
        }
        .fixedSize()
        .accessibilityHidden(true)
    }

    private func glyph(_ name: String, tint: Color) -> some View {
        Image(systemName: name)
            .scaledFont(size: 10, weight: .semibold)
            .foregroundStyle(tint)
    }
}

/// "In reply to …" above an item. It scrolls to a parent in this document,
/// opens the document that holds a parent elsewhere, and is a plain label
/// when the parent cannot be shown.
@available(iOS 17.0, *)
struct DocumentItemReplyLink: View {
    let reply: DocumentBodyLayout.Reply
    let item: DocumentItem
    var showsExcerpt = true
    var leavesDocument = true
    let action: () -> Void

    @State private var cache = MarkdownCache()

    private var title: String {
        DocumentItemText.replyTitle(reply, from: item)
    }

    var body: some View {
        switch reply {
        case .here(_, _, _, let original):
            let excerpt = showsExcerpt ? original : nil
            Button(action: action) {
                label(tint: Theme.accent, excerpt: excerpt, chevron: false)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(excerpt.map { "\(title): \($0)" } ?? title)
            .accessibilityHint(String(localized: "Shows the original in this document"))
        case .elsewhere where leavesDocument:
            Button(action: action) {
                label(tint: Theme.accent, excerpt: nil, chevron: true)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(title)
            .accessibilityHint(String(localized: "Opens the document that holds the original"))
        case .elsewhere, .unavailable:
            label(tint: Theme.textMuted, excerpt: nil, chevron: false)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(title)
        }
    }

    private func label(tint: Color, excerpt: String?, chevron: Bool) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                Image(systemName: "arrowshape.turn.up.left")
                    .scaledFont(size: 9, weight: .semibold)
                Text(title)
                    .scaledFont(size: 11, weight: .medium)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
                if chevron {
                    Image(systemName: "chevron.right")
                        .scaledFont(size: 8, weight: .semibold)
                }
            }
            .foregroundStyle(tint)
            if let excerpt {
                Text(cache.inline(excerpt))
                    .scaledFont(size: 11)
                    .italic()
                    .foregroundStyle(Theme.textMuted)
                    .lineLimit(1)
                    .padding(.leading, 14)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
    }
}

/// "Part 2 of 3" for a document its source split, with the neighbouring parts
/// one tap away.
@available(iOS 17.0, *)
struct DocumentContinuationBar: View {
    let continuation: DocumentContinuation
    var leavesDocument = true
    var onOpen: (DocumentContinuation.Part) -> Void = { _ in }

    var body: some View {
        HStack(spacing: Theme.Spacing.sm) {
            step(to: continuation.previous, icon: "chevron.left", label: String(localized: "Previous part"))
            Spacer(minLength: 0)
            Text(String(localized: "Part \(continuation.part) of \(continuation.parts)"))
                .scaledFont(size: 12, weight: .medium)
                .foregroundStyle(Theme.textSecondary)
                .monospacedDigit()
            Spacer(minLength: 0)
            step(to: continuation.next, icon: "chevron.right", label: String(localized: "Next part"))
        }
        .padding(.horizontal, 4)
        .background(Theme.bgSecondary, in: RoundedRectangle(cornerRadius: 8))
    }

    private func step(to part: DocumentContinuation.Part?, icon: String, label: String) -> some View {
        Button {
            if let part { onOpen(part) }
        } label: {
            Image(systemName: icon)
                .scaledFont(size: 13, weight: .semibold)
                .frame(width: 44, height: 36)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(part == nil || !leavesDocument ? Theme.textMuted.opacity(0.4) : Theme.accent)
        .disabled(part == nil || !leavesDocument)
        .accessibilityLabel(label)
    }
}

#if DEBUG
@available(iOS 17.0, *)
private struct DocumentItemsPreviewPage: View {
    let document: DocumentDetail
    var highlightItemId: String?

    var body: some View {
        NavigationStack {
            DocumentDetailView(previewDocument: document, highlightItemId: highlightItemId)
                .environment(AppStore.preview())
        }
    }
}

@available(iOS 17.0, *)
#Preview("Items — chat day") {
    DocumentItemsPreviewPage(document: PreviewMocks.itemsChatDay)
}

@available(iOS 17.0, *)
#Preview("Items — chat day, opened at an item") {
    DocumentItemsPreviewPage(document: PreviewMocks.itemsChatDay, highlightItemId: PreviewMocks.itemsChatFocusId)
}

@available(iOS 17.0, *)
#Preview("Items — chat day, largest text") {
    DocumentItemsPreviewPage(document: PreviewMocks.itemsChatDay)
        .environment(\.dynamicTypeSize, .accessibility3)
}

@available(iOS 17.0, *)
#Preview("Items — notes day") {
    DocumentItemsPreviewPage(document: PreviewMocks.itemsNotesDay)
}

@available(iOS 17.0, *)
#Preview("Items — call log") {
    DocumentItemsPreviewPage(document: PreviewMocks.itemsCallLog)
}

@available(iOS 17.0, *)
#Preview("Items — agent conversation") {
    DocumentItemsPreviewPage(document: PreviewMocks.itemsAgentConversation)
}

@available(iOS 17.0, *)
#Preview("Items — reply to another document") {
    DocumentItemsPreviewPage(document: PreviewMocks.itemsCrossDocumentReply)
}

@available(iOS 17.0, *)
#Preview("Items — split document") {
    DocumentItemsPreviewPage(document: PreviewMocks.itemsSplitDocument)
}

@available(iOS 17.0, *)
#Preview("Items — ranges that do not fit the body") {
    DocumentItemsPreviewPage(document: PreviewMocks.itemsInvalidRanges)
}
#endif
#endif
