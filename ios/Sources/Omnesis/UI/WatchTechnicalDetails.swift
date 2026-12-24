// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI
import UIKit

/// What only someone looking into the watch needs: the name it is stored
/// under, the gateway's own words on it, and the definition it runs.
///
/// Closed, and the definition is not fetched until it is opened: it is by far
/// the largest field a watch has, and the page is about what the watch said.
@available(iOS 17.0, *)
struct WatchTechnicalDetails: View {
    let watch: WatchRecord?
    let page: WatchPage?
    let definition: String?
    let loading: Bool
    let error: Error?
    let onOpen: () -> Void
    /// Previews and snapshots cannot tap, so they say what state to render.
    var initiallyExpanded = false

    @State private var expanded = false
    @State private var copied = false

    var body: some View {
        GroupedDisclosure(
            title: String(localized: "Technical details"),
            symbol: "info.circle",
            identifier: "watch-technical",
            isExpanded: $expanded
        ) {
            if let name = page?.name ?? watch?.name, !name.isEmpty { fact(String(localized: "Name"), name) }
            if let note = page?.note ?? watch?.note, !note.isEmpty { fact(String(localized: "Note"), note) }
            if let verdict = watch?.verdict { fact(String(localized: "Assessment"), verdict.because) }
            definitionRows
        }
        .onChange(of: expanded) { _, isOpen in
            if isOpen { onOpen() }
        }
        .onAppear { if initiallyExpanded { expanded = true } }
    }

    @ViewBuilder
    private var definitionRows: some View {
        if loading {
            LoadingSkeleton(style: .compact, count: 2)
        } else if let error {
            GroupedOutcome(text: GatewayErrorView.classify(error).detail(for: "load the definition"), failed: true)
        } else if let definition {
            VStack(alignment: .leading, spacing: 6) {
                Text(String(localized: "Definition")).font(.footnote).foregroundStyle(Theme.textSecondary)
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
            }
            GroupedActionRow(
                title: copied ? String(localized: "Copied") : String(localized: "Copy definition"),
                symbol: copied ? "checkmark" : "doc.on.doc"
            ) {
                UIPasteboard.general.string = definition
                copied = true
            }
        }
    }

    private func fact(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.footnote).foregroundStyle(Theme.textSecondary)
            Text(verbatim: value)
                .font(.system(.footnote, design: .monospaced))
                .foregroundStyle(Theme.textPrimary)
                .textSelection(.enabled)
        }
    }
}

// MARK: - Previews

#if DEBUG
@available(iOS 17.0, *)
#Preview("Watch technical details — open") {
    Form {
        Section {
            WatchTechnicalDetails(
                watch: PreviewMocks.watches[2],
                page: nil,
                definition: "{ \"when\": \"spend.month\" }",
                loading: false,
                error: nil,
                onOpen: {},
                initiallyExpanded: true
            )
        }
        .groupedRows()
    }
    .groupedPage()
}
#endif
#endif
