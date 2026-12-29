// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// The sources an assistant would receive with a held answer. Approving shares each title, date and link shown here, so
/// links are printed in full rather than behind a label.
struct DesktopHeldAnswerSources: View {
    @Environment(DesktopStore.self) private var store
    let citations: [AnswerCitation]

    var body: some View {
        DesktopSection(title: "Sources it would receive") {
            DesktopRowGroup {
                ForEach(Array(citations.enumerated()), id: \.offset) { index, citation in
                    if index > 0 { DesktopRowSeparator() }
                    row(citation)
                }
            }
        }
        .documentPictures(for: citations.compactMap(pictureId))
        .accessibilityIdentifier("held-answer-sources")
    }

    private func row(_ citation: AnswerCitation) -> some View {
        let source = store.sourceIdentity(type: citation.sourceType)
        return HStack(alignment: .top, spacing: DesktopDesignTokens.Space.medium) {
            DesktopDocumentIcon(documentId: pictureId(citation), size: 20, pictureSize: 34) {
                DesktopIdentityIcon(art: source.art, size: 20).accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(shown(citation.title) ?? "Untitled").font(DesktopDesignTokens.Typography.body.weight(.medium))
                Text([source.name, privacyCitationDate(citation.timestamp)].compactMap { $0 }.joined(separator: " · "))
                    .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                ForEach([citation.sourceUrl, citation.appUrl].compactMap(shown), id: \.self) { link in
                    Text(verbatim: link).font(.system(size: 11, design: .monospaced)).foregroundStyle(DesktopTheme.secondary)
                }
            }
            .textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(DesktopDesignTokens.Space.medium)
        .accessibilityElement(children: .combine)
    }

    /// The document whose picture may stand beside the row: none when its title is not shared.
    private func pictureId(_ citation: AnswerCitation) -> String? {
        shown(citation.title) == nil ? nil : citation.documentId
    }

    private func shown(_ value: String?) -> String? {
        guard let value = value?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty else { return nil }
        return value
    }
}
