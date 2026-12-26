// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// What a model wrote about a picture, apart from the document's own text and
/// saying who wrote it. `compact` fits it under a timeline entry.
@available(iOS 17.0, *)
struct ImageDescriptionNote: View {
    let caption: DocumentCaption
    var compact = false

    var body: some View {
        VStack(alignment: .leading, spacing: compact ? 2 : Theme.Spacing.sm) {
            if compact {
                Text(PictureCopy.descriptionTitle)
                    .scaledFont(size: 11, weight: .semibold)
                    .foregroundStyle(Theme.textMuted)
            }
            text
            Text(caption.attribution)
                .scaledFont(size: compact ? 11 : 12)
                .foregroundStyle(Theme.textMuted)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private var text: some View {
        if compact {
            Text(verbatim: caption.text)
                .scaledFont(size: 12)
                .foregroundStyle(Theme.textSecondary)
                .lineLimit(4)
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
    }
    .padding()
    .background(Theme.bgPrimary)
}
#endif
#endif
