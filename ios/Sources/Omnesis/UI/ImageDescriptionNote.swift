// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// What a model wrote about a picture, apart from the document's own text and
/// saying who wrote it. `compact` fits it under a timeline entry.
@available(iOS 17.0, *)
struct ImageDescriptionNote: View {
    let caption: DocumentCaption
    let compact: Bool

    @State private var expanded: Bool
    /// Whether the text is longer than the lines a compact note shows.
    @State private var cut: Bool

    init(caption: DocumentCaption, compact: Bool = false, expanded: Bool = false) {
        self.caption = caption
        self.compact = compact
        _expanded = State(initialValue: expanded)
        _cut = State(initialValue: expanded)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: compact ? 2 : Theme.Spacing.sm) {
            if compact {
                Text(PictureCopy.descriptionTitle)
                    .scaledFont(size: 11, weight: .semibold)
                    .foregroundStyle(Theme.textSecondary)
            }
            text
            Text(caption.attribution)
                .scaledFont(size: compact ? 11 : 12)
                .foregroundStyle(Theme.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: compact ? .contain : .combine)
    }

    /// Takes the room of the shown lines: the whole text fits there, or it is cut.
    private var cutCheck: some View {
        ViewThatFits(in: .vertical) {
            Text(verbatim: caption.text).scaledFont(size: 12).hidden().onAppear { cut = false }
            Color.clear.onAppear { cut = true }
        }
        .accessibilityHidden(true)
    }

    @ViewBuilder
    private var text: some View {
        if compact {
            Text(verbatim: caption.text)
                .scaledFont(size: 12)
                .foregroundStyle(Theme.textSecondary)
                .lineLimit(expanded ? nil : 4)
                // Beside something that takes any height, such as the bar of a
                // quote, the text would give up its lines.
                .fixedSize(horizontal: false, vertical: true)
                .background { if !expanded { cutCheck } }
            if cut {
                Button(expanded ? String(localized: "Show less") : String(localized: "Show more")) { expanded.toggle() }
                    .buttonStyle(.borderless)
                    .scaledFont(size: 12, weight: .medium)
                    .foregroundStyle(Theme.accent)
                    .frame(minHeight: 28)
                    .accessibilityIdentifier("image-description.expand")
            }
        } else {
            Text(verbatim: caption.text)
                .scaledFont(size: 14)
                .foregroundStyle(Theme.textPrimary)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("Image description — page and timeline") {
    VStack(alignment: .leading, spacing: 24) {
        FlatSection(PictureCopy.descriptionTitle) { ImageDescriptionNote(caption: PreviewMocks.bicycleCaption) }
        ImageDescriptionNote(caption: PreviewMocks.bicycleCaption, compact: true)
        ImageDescriptionNote(caption: PreviewMocks.longCaption, compact: true, expanded: true)
    }
    .padding()
    .background(Theme.bgPrimary)
}
#endif
#endif
