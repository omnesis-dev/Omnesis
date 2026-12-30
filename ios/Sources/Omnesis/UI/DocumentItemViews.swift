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

/// The rows of an itemized body, one per segment. It is a bare `ForEach` so
/// a lazy stack around it builds only the rows on screen, and each row's
/// identity is its segment id, which a `ScrollViewProxy` can scroll to.
@available(iOS 17.0, *)
struct DocumentItemRows: View {
    let layout: DocumentBodyLayout
    /// What the source calls one item, as the gateway serves it.
    var noun: String?
    /// The anchor of the row to draw highlighted.
    var highlighted: String?
    /// Where VoiceOver stands, by row anchor.
    let focus: AccessibilityFocusState<String?>.Binding
    /// Whether rows may leave this document (people, other documents).
    var leavesDocument = true
    var onOpenPerson: (DocumentPersonRoute) -> Void = { _ in }
    var onOpenReply: (DocumentBodyLayout.Reply) -> Void = { _ in }
    /// Told when the row at an anchor comes on or leaves the screen.
    var onVisibility: (String, Bool) -> Void = { _, _ in }

    @Environment(\.locale) private var locale
    @Environment(\.timeZone) private var timeZone

    var body: some View {
        let wording = DocumentItemWording(noun: noun, showsDay: !layout.singleDay, locale: locale, timeZone: timeZone)
        ForEach(layout.segments) { segment in
            switch segment {
            case .text(_, let markdown):
                MarkdownView(text: markdown)
            case .item(let block):
                DocumentItemRow(
                    block: block,
                    wording: wording,
                    marksOwnItems: layout.mixedAuthorship,
                    highlighted: highlighted == block.anchor,
                    leavesDocument: leavesDocument,
                    onOpenPerson: onOpenPerson,
                    onOpenReply: onOpenReply
                )
                .accessibilityFocused(focus, equals: block.anchor)
                .onAppear { onVisibility(block.anchor, true) }
                .onDisappear { onVisibility(block.anchor, false) }
            }
        }
    }
}

/// One item of a document. An item with a named author and words of its own
/// shows a byline the app writes, the words, and what the source wrote after
/// them; any other item shows its whole line as the source wrote it, set
/// quietly, with the app's time beside it. VoiceOver reads a row as one
/// element and reaches its links as actions.
@available(iOS 17.0, *)
struct DocumentItemRow: View {
    let block: DocumentBodyLayout.ItemBlock
    let wording: DocumentItemWording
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

    private var isMarkedOwn: Bool {
        guard marksOwnItems, item.isFromSelf else { return false }
        if case .words = block.content { return true }
        return false
    }

    private var person: DocumentPersonRoute? {
        // The owner's own items are marked as theirs; a link to themselves adds nothing.
        guard leavesDocument, let author = item.author, !author.isSelf, let personId = author.personId else { return nil }
        return DocumentPersonRoute(id: personId, name: author.displayName)
    }

    /// The reply link, when following it leads somewhere from here.
    private var followableReply: DocumentBodyLayout.Reply? {
        switch block.reply {
        case .here: block.reply
        case .elsewhere: leavesDocument ? block.reply : nil
        case .unavailable, nil: nil
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let reply = block.reply {
                DocumentItemReplyLink(
                    reply: reply,
                    title: wording.replyTitle(reply, from: item),
                    followable: followableReply != nil,
                    action: { onOpenReply(reply) }
                )
            }
            switch block.content {
            case .words(let words, let literal, let trail):
                byline
                wordsView(words, literal: literal)
                ForEach(Array(trail.enumerated()), id: \.offset) { _, line in
                    quiet(line)
                }
            case .whole(let whole):
                wholeLine(whole)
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
                .fill(Theme.accent.opacity(highlighted ? 0.14 : 0))
        }
        .overlay {
            // The outline marks the opened item for a reader who cannot tell the tint apart.
            RoundedRectangle(cornerRadius: 8)
                .strokeBorder(Theme.accent.opacity(highlighted ? 1 : 0), lineWidth: 1.5)
        }
        .padding(.horizontal, -6)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(wording.accessibilityLabel(for: block))
        .accessibilityAddTraits(highlighted ? .isSelected : [])
        .accessibilityActions {
            if let person {
                Button(String(localized: "Open this person")) { onOpenPerson(person) }
            }
            if let reply = followableReply {
                Button(String(localized: "Show the original")) { onOpenReply(reply) }
            }
        }
    }

    // MARK: - Byline

    @ViewBuilder
    private var byline: some View {
        if let person {
            Button {
                onOpenPerson(person)
            } label: {
                bylineLine(linksPerson: true)
            }
            .buttonStyle(.plain)
        } else {
            bylineLine(linksPerson: false)
        }
    }

    private func bylineLine(linksPerson: Bool) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            bylineText
                .scaledFont(size: 12)
                .foregroundStyle(Theme.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
            DocumentItemMarkers(
                item: item,
                showsTranscribed: item.isTranscribed,
                showsEdited: wording.marksEdited(block),
                showsPersonLink: linksPerson
            )
            Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
    }

    private var bylineText: Text {
        let time = AttributedString(wording.time(item.at))
        guard let author = wording.authorName(of: item) else { return Text(time) }
        var name = AttributedString(author)
        name.inlinePresentationIntent = .stronglyEmphasized
        return Text(name + AttributedString(" · ") + time)
    }

    // MARK: - Content

    @ViewBuilder
    private func wordsView(_ words: String, literal: Bool) -> some View {
        if literal {
            Text(verbatim: words)
                .scaledFont(size: 14)
                .foregroundStyle(Theme.textPrimary)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
        } else {
            MarkdownView(text: words)
        }
    }

    private func quiet(_ markdown: String) -> some View {
        Text(cache.inline(markdown))
            .scaledFont(size: 12)
            .foregroundStyle(Theme.textMuted)
            .fixedSize(horizontal: false, vertical: true)
    }

    /// An item shown as the source wrote it, with the app's time beside it.
    private func wholeLine(_ whole: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            quiet(whole)
            if let person {
                Button {
                    onOpenPerson(person)
                } label: {
                    DocumentItemMarkers(item: item, showsEdited: false, showsPersonLink: true)
                        .frame(minWidth: 28, minHeight: 28)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            } else {
                DocumentItemMarkers(item: item, showsEdited: false, showsPersonLink: false)
            }
            Spacer(minLength: 4)
            Text(verbatim: wording.time(item.at))
                .scaledFont(size: 11)
                .foregroundStyle(Theme.textMuted)
                .monospacedDigit()
                .fixedSize()
        }
    }
}

/// The small markers the app sets beside an item: words that were spoken, an
/// automated author, an edit, a mention of the owner, a link to the author.
@available(iOS 17.0, *)
struct DocumentItemMarkers: View {
    let item: DocumentItem
    /// Whether the row shows words that were transcribed from a recording.
    var showsTranscribed = false
    /// Whether the app marks the edit itself; a source that wrote its own marker already shows one.
    let showsEdited: Bool
    let showsPersonLink: Bool

    var body: some View {
        HStack(spacing: 5) {
            if showsTranscribed {
                glyph("mic", tint: Theme.textMuted)
            }
            if item.isAutomated {
                glyph("sparkles", tint: Theme.textMuted)
            }
            if showsEdited {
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
    }

    private func glyph(_ name: String, tint: Color) -> some View {
        Image(systemName: name)
            .scaledFont(size: 10, weight: .semibold)
            .foregroundStyle(tint)
    }
}

/// "In reply to …" above an item. It scrolls to a parent in this document,
/// opens the document that holds a parent elsewhere, and is a plain label
/// when following it leads nowhere.
@available(iOS 17.0, *)
struct DocumentItemReplyLink: View {
    let reply: DocumentBodyLayout.Reply
    let title: String
    let followable: Bool
    let action: () -> Void

    @State private var cache = MarkdownCache()

    private var excerpt: String? {
        if case .here(_, _, _, let excerpt) = reply { return excerpt }
        return nil
    }

    private var leavesDocument: Bool {
        if case .elsewhere = reply { return followable }
        return false
    }

    var body: some View {
        if followable {
            Button(action: action) { label(tint: Theme.accent) }
                .buttonStyle(.plain)
        } else {
            label(tint: Theme.textMuted)
        }
    }

    private func label(tint: Color) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                Image(systemName: "arrowshape.turn.up.left")
                    .scaledFont(size: 9, weight: .semibold)
                Text(verbatim: title)
                    .scaledFont(size: 11, weight: .medium)
                    .lineLimit(3)
                    .multilineTextAlignment(.leading)
                if leavesDocument {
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
            DocumentDetailView(previewDocument: document, highlightItemId: highlightItemId, timeZone: PreviewMocks.itemsTimeZone)
                .environment(AppStore.preview())
                .environment(\.timeZone, PreviewMocks.itemsTimeZone)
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
#Preview("Items — voice notes") {
    DocumentItemsPreviewPage(document: PreviewMocks.itemsVoiceNotes)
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
