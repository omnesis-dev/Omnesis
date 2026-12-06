// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Omnesis
import SwiftUI

struct DesktopChatSourcesView: View {
    @Environment(DesktopStore.self) private var store
    let references: [AgentDocRef]
    let close: () -> Void
    @State private var selected: AgentDocRef?
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("Documents used").font(DesktopDesignTokens.Typography.body.weight(.medium))
                    .accessibilityIdentifier("chat-sources-title").accessibilityAddTraits(.isHeader)
                Spacer()
                Button("Close sources", systemImage: "xmark", action: close).labelStyle(.iconOnly)
                    .buttonStyle(DesktopButtonStyle(iconOnly: true)).help("Close sources")
                    .accessibilityIdentifier("chat-sources-close")
            }.padding(DesktopDesignTokens.Space.large)
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(references) { ref in
                        Button { selected = ref } label: {
                            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
                                Text(ref.title ?? "Source document").font(DesktopDesignTokens.Typography.body.weight(.medium))
                                    .foregroundStyle(DesktopTheme.ink).multilineTextAlignment(.leading)
                                Text(store.descriptors.first(where: { $0.id == ref.sourceType })?.name ?? ref.sourceType)
                                    .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                                if let snippet = ref.snippet, !snippet.isEmpty {
                                    Text(snippet).font(DesktopDesignTokens.Typography.secondary).lineLimit(3)
                                        .foregroundStyle(DesktopTheme.secondary)
                                        .multilineTextAlignment(.leading)
                                }
                                Text("Read document").font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.primary)
                            }.frame(maxWidth: .infinity, alignment: .leading).padding(DesktopDesignTokens.Space.large)
                                .contentShape(Rectangle())
                        }.buttonStyle(.plain).accessibilityIdentifier("chat-document-" + ref.documentId)
                        Divider().padding(.horizontal, DesktopDesignTokens.Space.large)
                    }
                    Text("Only documents explicitly cited in this conversation appear here.")
                        .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                        .padding(DesktopDesignTokens.Space.large)
                }
            }
        }.background(DesktopTheme.panel)
            .desktopPage(item: $selected) { ref in
                DesktopDocumentView(selection: DesktopDocumentSelection(
                    id: ref.documentId,
                    title: ref.title ?? "Source document",
                    originalURL: ref.url.flatMap(URL.init(string:))
                ), context: store.apiContext).environment(store)
            }
    }
}

