// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import SwiftUI

/// The models a service serves but does not suggest for one kind of work, hidden behind "Show N
/// other models" as on the portal. Each can still be used, with "Use anyway". A model of these that
/// is already in use keeps the list open.
struct DesktopModelOtherChoices: View {
    let role: String
    let others: [DesktopModelChoice]
    let applying: String?
    let isCurrent: (DesktopModelChoice) -> Bool
    let choose: (DesktopModelChoice) -> Void
    @State private var shown = false

    private var expanded: Bool {
        shown || others.contains(where: isCurrent)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            if expanded {
                DesktopRowGroup {
                    ForEach(Array(others.enumerated()), id: \.element.id) { index, choice in
                        if index > 0 { DesktopRowSeparator() }
                        row(choice)
                    }
                }
            }
            if !others.contains(where: isCurrent) {
                Button {
                    shown.toggle()
                } label: {
                    Label(
                        shown ? "Hide other models" : Self.showTitle(others.count),
                        systemImage: shown ? "chevron.up" : "chevron.down"
                    )
                    .font(DesktopDesignTokens.Typography.secondary)
                }
                .buttonStyle(.link)
                .accessibilityIdentifier("model-others-toggle-" + role)
            }
        }
    }

    private func row(_ choice: DesktopModelChoice) -> some View {
        HStack(spacing: DesktopDesignTokens.Space.medium) {
            VStack(alignment: .leading, spacing: 2) {
                Text(choice.model.isEmpty ? choice.title : choice.model)
                    .font(DesktopDesignTokens.Typography.body.weight(.medium)).lineLimit(1)
                Text(Self.detail(choice))
                    .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary).lineLimit(1)
            }
            Spacer(minLength: DesktopDesignTokens.Space.medium)
            if applying == choice.id {
                DesktopActivityIndicator().controlSize(.small)
            } else if isCurrent(choice) {
                DesktopStatusBadge(kind: .ready, label: "In use", compact: true)
            } else {
                Button("Use anyway") { choose(choice) }
                    .buttonStyle(DesktopButtonStyle())
                    .disabled(applying != nil)
                    .accessibilityIdentifier("model-use-anyway-\(role)-\(choice.id)")
            }
        }
        .padding(.horizontal, DesktopDesignTokens.Space.medium)
        .padding(.vertical, 8)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("model-other-\(role)-\(choice.id)")
    }

    /// "Show 1 other model", "Show 12 other models".
    static func showTitle(_ count: Int) -> String {
        count == 1 ? "Show 1 other model" : "Show \(count) other models"
    }

    /// What a model the service does not suggest says under its name.
    static func detail(_ choice: DesktopModelChoice) -> String {
        let place = choice.onHost ? "Stays on your library’s computer" : "Sends information to \(choice.provider)"
        return "Not typically used for this · " + place
    }
}
