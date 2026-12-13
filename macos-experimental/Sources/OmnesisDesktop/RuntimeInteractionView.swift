// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import SwiftUI

/// A question Omnesis needs answered: choose a library, or confirm a code matches another device.
/// During setup it sits on the setup screen under that screen's title; once the library is open it is
/// a page of its own.
struct RuntimeInteractionView: View {
    @Environment(DesktopStore.self) private var store
    let interaction: RuntimeInteraction
    /// On the setup screen itself, whose header shows the title.
    var inline = false

    static func title(for interaction: RuntimeInteraction?) -> String {
        switch interaction?.kind {
        case "chooseGateway": interaction?.choices?.count == 1 ? "We found your library" : "Choose your library"
        case "compareCode": "Check that the codes match"
        default: "Omnesis needs your answer"
        }
    }

    var body: some View {
        if inline {
            content
        } else {
            DesktopPage(title: Self.title(for: interaction), width: DesktopDesignTokens.Layout.formWidth) {
                content
            }
            .accessibilityIdentifier("runtime-prompt-content")
        }
    }

    private var content: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
            if let message = interaction.message {
                Text(message).font(DesktopDesignTokens.Typography.body).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("runtime-prompt-message")
            }
            if let choices = interaction.choices, !choices.isEmpty {
                if choices.contains(where: { $0.online == false }) {
                    Text("To use an offline library, wake the computer that keeps it and sign in again.")
                        .font(DesktopDesignTokens.Typography.body)
                        .fixedSize(horizontal: false, vertical: true)
                }
                DesktopRowGroup {
                    ForEach(Array(choices.enumerated()), id: \.element.id) { index, choice in
                        if index > 0 { DesktopRowSeparator() }
                        Button { store.respond(choice.id, interactionID: interaction.id) } label: {
                            HStack(spacing: DesktopDesignTokens.Space.medium) {
                                Image(systemName: "externaldrive.connected.to.line.below").foregroundStyle(DesktopTheme.accent)
                                    .frame(width: 24).accessibilityHidden(true)
                                Text(choice.name).font(DesktopDesignTokens.Typography.body.weight(.medium))
                                Spacer()
                                if choice.online == false {
                                    Text("Offline").foregroundStyle(DesktopTheme.secondary)
                                } else {
                                    if choices.count == 1 { Text("Connect").foregroundStyle(DesktopTheme.accent) }
                                    Image(systemName: "chevron.right").font(.system(size: 11, weight: .semibold))
                                        .foregroundStyle(DesktopTheme.decorative).accessibilityHidden(true)
                                }
                            }
                            .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 12)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .disabled(choice.online == false)
                        .accessibilityLabel(choice.online == false ? "\(choice.name), offline" : choice.name)
                        .accessibilityIdentifier("runtime-prompt-choice-" + choice.id)
                    }
                }
            }
            if interaction.kind == "chooseGateway", interaction.payload["canCreateSeparate"] == .bool(true) {
                Button("Create a separate library instead…") { store.respond("createSeparate", interactionID: interaction.id) }
                    .buttonStyle(.link).foregroundStyle(DesktopTheme.accent)
                    .accessibilityIdentifier("create-separate-library")
            }
            if interaction.kind == "compareCode" { comparison }
            HStack(spacing: DesktopDesignTokens.Space.medium) {
                Button("Cancel") { store.cancelInteraction(interaction.id) }
                    .buttonStyle(DesktopButtonStyle()).controlSize(.large).keyboardShortcut(.cancelAction)
                    .accessibilityIdentifier("runtime-prompt-cancel")
                if interaction.kind == "compareCode" {
                    Button("The Codes Match") { store.respond("approve", interactionID: interaction.id) }
                        .buttonStyle(DesktopButtonStyle(primary: true)).controlSize(.large)
                        .accessibilityIdentifier("runtime-prompt-approve")
                }
            }
        }
    }

    private var comparison: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.regular) {
            if let code = interaction.code {
                Text(code).font(.system(size: 40, weight: .semibold, design: .monospaced)).tracking(4).textSelection(.enabled)
                    .frame(maxWidth: .infinity).padding(.vertical, DesktopDesignTokens.Space.regular)
                    .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
                    .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
                    .accessibilityIdentifier("comparison-code")
            }
            Text("Approve only if your other device shows the same code.")
                .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
        }
    }
}
