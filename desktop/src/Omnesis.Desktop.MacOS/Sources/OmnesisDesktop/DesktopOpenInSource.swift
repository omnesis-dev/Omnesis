// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Omnesis
import SwiftUI

/// The square-with-arrow mark that opens an item in its own app or site. It goes immediately after
/// the item's title text, centred on the title's first line (see ``DesktopTitleWithOpenInSource``),
/// never pinned to the trailing edge.
struct DesktopOpenInSourceIcon: View {
    let url: URL
    /// Names the app or site, as in "Open in Mail"; nil says "Open in source".
    var sourceName: String?
    var size: CGFloat = 12
    var identifier: String?
    /// The item's title, so VoiceOver says which item opens ("Open Q4 budget in Mail").
    var itemTitle: String?
    /// Opens the link through the caller (the store's `openURL`, say); nil hands it to the system.
    var open: ((URL) -> Void)?

    var body: some View {
        Group {
            if let open {
                Button { open(url) } label: { mark }
            } else {
                Link(destination: url) { mark }
            }
        }
        .buttonStyle(.plain)
        .help(label)
        .accessibilityLabel(itemTitle.map { "Open \($0) in \(sourceName ?? "source")" } ?? label)
        .accessibilityIdentifier(identifier ?? "open-in-source")
    }

    private var mark: some View {
        Image(systemName: "arrow.up.forward.square")
            .font(.system(size: size, weight: .medium))
            .foregroundStyle(DesktopTheme.secondary)
            .frame(minWidth: size + 6, minHeight: size + 6)
            .contentShape(Rectangle())
    }

    private var label: String {
        sourceName.map { "Open in \($0)" } ?? "Open in source"
    }

    /// The link a document opens in its own app or site: its app link when an app on this Mac opens it, else its web
    /// address. An app link nothing opens still counts when it is all there is. Nil hides the mark.
    static func url(
        appUrl: String?, sourceUrl: String?,
        opens: (URL) -> Bool = { NSWorkspace.shared.urlForApplication(toOpen: $0) != nil }
    )
        -> URL? {
        let candidates = [appUrl, sourceUrl].compactMap(ItemAddress.original)
        guard candidates.count > 1 else { return candidates.first }
        return candidates.first(where: opens) ?? candidates.first
    }
}

/// A title followed by its open-in-source mark, the mark centred on the title's first line and the
/// title wrapping under it.
struct DesktopTitleWithOpenInSource<Title: View>: View {
    let url: URL?
    var sourceName: String?
    var iconSize: CGFloat = 12
    /// How far above the first line's baseline its visual middle sits, for the title's font.
    var lift: CGFloat?
    var identifier: String?
    var itemTitle: String?
    var open: ((URL) -> Void)?
    @ViewBuilder let title: () -> Title

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            title()
            if let url {
                DesktopOpenInSourceIcon(
                    url: url, sourceName: sourceName, size: iconSize, identifier: identifier, itemTitle: itemTitle, open: open
                )
                    .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + (lift ?? iconSize * 0.35) }
            }
        }
    }
}
