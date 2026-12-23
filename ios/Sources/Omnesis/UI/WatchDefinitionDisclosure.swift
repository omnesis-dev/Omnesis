// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI
import UIKit

/// The watch as it is actually stored.
///
/// Collapsed, and not fetched until opened: the definition is by far the
/// largest field a watch has, and this screen is about what the watch has said.
/// It is here for the moment a watch is not doing what you expected and you
/// want to see what it actually says — or to send it to someone who can.
@available(iOS 17.0, *)
struct WatchDefinitionDisclosure: View {
    let definition: String?
    let loading: Bool
    let error: Error?
    let onOpen: () -> Void
    /// Previews and snapshots cannot tap, so they say what state to render.
    var initiallyExpanded = false

    @State private var expanded = false

    var body: some View {
        DisclosureGroup("Definition", isExpanded: $expanded) {
            if loading {
                LoadingSkeleton(style: .detail).padding(.vertical, 4)
            } else if let error {
                Text(GatewayErrorView.classify(error).detail(for: "load the definition"))
                    .font(.caption)
                    .foregroundStyle(Theme.textSecondary)
            } else if let definition {
                VStack(alignment: .leading, spacing: 8) {
                    // Horizontal scroll rather than wrapping: the shape of a
                    // definition is how it is read, and a wrapped brace tree is
                    // not the same document.
                    ScrollView(.horizontal, showsIndicators: true) {
                        Text(definition)
                            .font(.system(.caption, design: .monospaced))
                            .foregroundStyle(Theme.textPrimary)
                            .textSelection(.enabled)
                    }
                    .menuRevealExcluded()
                    Button {
                        UIPasteboard.general.string = definition
                    } label: {
                        Label("Copy", systemImage: "doc.on.doc")
                            .font(.caption)
                    }
                    .buttonStyle(.borderless)
                }
                .padding(.vertical, 4)
            }
        }
        .font(.subheadline)
        .foregroundStyle(Theme.textPrimary)
        .onChange(of: expanded) { _, isOpen in
            if isOpen { onOpen() }
        }
        .onAppear { if initiallyExpanded { expanded = true } }
    }
}
#endif
