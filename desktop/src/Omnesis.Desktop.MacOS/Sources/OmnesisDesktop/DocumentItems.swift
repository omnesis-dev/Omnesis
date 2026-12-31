// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// A document can span several readable parts. Only offer links the library returned.
struct DesktopDocumentBody: View {
    let content: DesktopDocumentContent
    let itemId: String?
    let proxy: ScrollViewProxy
    @Environment(\.desktopLibraryNavigator) private var navigator
    @Environment(\.locale) private var locale
    @Environment(\.timeZone) private var timeZone
    @State private var highlighted: String?
    @AccessibilityFocusState private var focused: String?

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.regular) {
            parts(place: "")
            if let itemId, content.itemLayout?.anchor(forItem: itemId) == nil {
                Text("The original entry isn’t available here.")
                    .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
            }
            let segments = content.segments
            if let layout = content.itemLayout, !segments.isEmpty {
                let wording = DocumentItemWording(
                    noun: content.document.itemNoun, showsDay: !layout.singleDay, locale: locale, timeZone: timeZone
                )
                LazyVStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
                    ForEach(segments) { segment in
                        switch segment {
                        case .text(_, let markdown): DesktopAnswerText(text: markdown).textSelection(.enabled)
                        case .item(let block):
                            row(block, wording: wording)
                                .accessibilityFocused($focused, equals: block.anchor)
                                .id(block.anchor)
                        }
                    }
                }
                .task(id: itemId) {
                    guard let itemId, let anchor = layout.anchor(forItem: itemId) else { return }
                    await Task.yield()
                    if !Task.isCancelled { show(anchor) }
                }
            } else {
                let text = content.text
                DesktopAnswerText(text: text.isEmpty ? "This document has no text." : text)
                    .lineSpacing(3).textSelection(.enabled)
            }
            parts(place: "-end")
        }
        .environment(\.desktopLibraryLink) { url in
            guard let navigator, let ref = content.document(linkedAs: url), let id = ref.targetDocId else { return false }
            navigator.open(.document(.init(id: id, title: ref.targetTitle ?? "Document", originalURL: nil)))
            return true
        }
    }

    /// Above the text, and again where the reader reaches its end.
    @ViewBuilder private func parts(place: String) -> some View {
        if let series = content.document.continuation, series.parts > 1, (1 ... series.parts).contains(series.part) {
            parts(series, place: place)
        }
    }

    private func parts(_ series: DocumentContinuation, place: String) -> some View {
        HStack(spacing: DesktopDesignTokens.Space.medium) {
            if series.part > 1, let previous = series.previous, navigator != nil {
                Button("Previous Part") { open(previous) }.accessibilityIdentifier("document-previous-part" + place)
            }
            Text("Part \(series.part) of \(series.parts)").foregroundStyle(DesktopTheme.secondary)
            if series.part < series.parts, let next = series.next, navigator != nil {
                Button("Next Part") { open(next) }.accessibilityIdentifier("document-next-part" + place)
            }
        }
        .font(DesktopDesignTokens.Typography.secondary)
    }

    private func open(_ part: DocumentContinuation.Part) {
        navigator?.open(.document(.init(id: part.id, title: content.document.title, originalURL: nil)))
    }

    private func show(_ anchor: String) {
        highlighted = anchor
        proxy.scrollTo(anchor, anchor: .center)
        focused = anchor
    }

    private func row(_ block: DocumentBodyLayout.ItemBlock, wording: DocumentItemWording) -> some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.xSmall) {
            byline(block, wording: wording)
            if let reply = block.reply {
                replyLink(reply, title: wording.replyTitle(reply, from: block.item))
                    .font(DesktopDesignTokens.Typography.secondary)
            }
            switch block.content {
            case .whole(let text):
                DesktopAnswerText(text: text).textSelection(.enabled)
            case .words(let words, let literal, let trail):
                if literal {
                    Text(verbatim: words).monospaced().textSelection(.enabled)
                } else {
                    DesktopAnswerText(text: words).textSelection(.enabled)
                }
                if !trail.isEmpty {
                    DesktopAnswerText(text: trail.joined(separator: "\n")).foregroundStyle(DesktopTheme.secondary).textSelection(.enabled)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, DesktopDesignTokens.Space.xSmall)
        .background(highlighted == block.anchor ? DesktopTheme.selected : Color.clear)
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(highlighted == block.anchor ? .isSelected : [])
    }

    private func byline(_ block: DocumentBodyLayout.ItemBlock, wording: DocumentItemWording) -> some View {
        let item = block.item
        return HStack(alignment: .firstTextBaseline, spacing: DesktopDesignTokens.Space.small) {
            if case .words = block.content, let name = wording.authorName(of: item) {
                if let id = item.author?.personId, !id.isEmpty, let navigator {
                    DocumentAuthorLink(name: name) { navigator.open(.person(.init(id: id, name: name))) }
                } else {
                    Text(name).fontWeight(.semibold).foregroundStyle(DesktopTheme.ink)
                }
            }
            if case .words = block.content, item.isTranscribed {
                Image(systemName: "mic")
                    .foregroundStyle(DesktopTheme.secondary)
                    .help(wording.voiceNote)
                    .accessibilityLabel(wording.voiceNote)
                    .accessibilityIdentifier("document-item-voice-note")
            }
            Text(metadata(block, wording: wording)).foregroundStyle(DesktopTheme.secondary)
        }
        .font(DesktopDesignTokens.Typography.secondary)
    }

    private func metadata(_ block: DocumentBodyLayout.ItemBlock, wording: DocumentItemWording) -> String {
        var details = [wording.time(block.item.at)]
        if wording.marksEdited(block) { details.append("Edited") }
        if block.item.flags.contains(.mentionsSelf) { details.append("Mentions you") }
        if block.item.isAutomated { details.append("Automated") }
        return details.joined(separator: " · ")
    }

    @ViewBuilder private func replyLink(_ reply: DocumentBodyLayout.Reply, title: String) -> some View {
        switch reply {
        case .here(let anchor, _, _, let excerpt):
            Button { show(anchor) } label: {
                Text(excerpt.map { "\(title) · \($0)" } ?? title).lineLimit(2).multilineTextAlignment(.leading)
            }
            .desktopTextLink().accessibilityIdentifier("document-item-reply")
        case .elsewhere(let route, _) where navigator != nil:
            Button(title) {
                navigator?.open(.document(.init(
                    id: route.documentId, title: route.title ?? "Document", originalURL: nil, itemId: route.itemId
                )))
            }
            .desktopTextLink().accessibilityIdentifier("document-item-other-reply")
        case .elsewhere, .unavailable:
            Text(title).foregroundStyle(DesktopTheme.secondary)
        }
    }
}

private struct DocumentAuthorLink: View {
    let name: String
    let open: () -> Void
    @State private var hovered = false
    @FocusState private var focused: Bool

    var body: some View {
        Button(action: open) {
            Text(name).fontWeight(.semibold).underline(hovered || focused)
                .foregroundStyle(hovered || focused ? DesktopTheme.accent : DesktopTheme.ink)
        }
        .buttonStyle(.plain).focused($focused)
        .onHover { hovered = $0 }
        .help("Open person")
        .accessibilityIdentifier("document-item-author")
    }
}
