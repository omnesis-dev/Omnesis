// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import SwiftUI

/// Adding Omnesis to ChatGPT, in ChatGPT's own words for each control.
struct DesktopChatGPTInstructions: View {
    let mcpURL: URL
    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            DesktopAssistantStep(number: 1) {
                Text("Open ChatGPT plugins, select +, then Add custom MCP server.")
                Link("Open ChatGPT Plugins", destination: URL(string: "https://chatgpt.com/plugins")!).desktopButtonLink()
                    .accessibilityIdentifier("assistant-plugins-link")
            }
            DesktopAssistantStep(number: 2) {
                Text("Name it Omnesis, paste this address into Server URL and choose OAuth.")
                HStack(spacing: DesktopDesignTokens.Space.medium) {
                    Text(mcpURL.absoluteString).font(.system(.body, design: .monospaced)).textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                    DesktopCopyButton(title: "Copy Address", value: mcpURL.absoluteString).accessibilityIdentifier("copy-mcp-address")
                }
            }
            DesktopAssistantStep(number: 3) {
                Text("Select I understand and want to continue, then Create as a plugin, and finish the sign-in that opens.")
            }
            HStack(spacing: 4) {
                Text("No Add custom MCP server?").foregroundStyle(DesktopTheme.secondary)
                Link("ChatGPT connection requirements", destination: URL(
                    string: "https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt"
                )!).desktopTextLink().accessibilityIdentifier("assistant-requirements-link")
            }.font(DesktopDesignTokens.Typography.secondary)
            Text("Other assistants have their own page on Assistants.")
                .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
        }
        .padding(DesktopDesignTokens.Space.regular).frame(maxWidth: .infinity, alignment: .leading)
        .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
    }
}

/// The last step after allowing ChatGPT: install the plugin and mention it in a chat.
struct DesktopChatGPTFinishInstructions: View {
    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            Text("Install and use Omnesis in ChatGPT").font(DesktopDesignTokens.Typography.section).accessibilityAddTraits(.isHeader)
            Text("In your personal plugins, select + on Omnesis, then start a new chat and mention @Omnesis.")
                .fixedSize(horizontal: false, vertical: true)
            Link("Open My ChatGPT Plugins", destination: URL(string: "https://chatgpt.com/plugins?view=personal")!).desktopButtonLink()
                .accessibilityIdentifier("assistant-personal-plugins-link")
        }
        .padding(DesktopDesignTokens.Space.regular).frame(maxWidth: .infinity, alignment: .leading)
        .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
    }
}

struct DesktopAssistantStep<Content: View>: View {
    let number: Int
    @ViewBuilder var content: () -> Content

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: DesktopDesignTokens.Space.medium) {
            Text("\(number)").font(DesktopDesignTokens.Typography.secondary.weight(.semibold))
                .frame(width: 22, height: 22).background(DesktopTheme.accent.opacity(0.14), in: Circle())
                .foregroundStyle(DesktopTheme.accent).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 6) { content() }
                .font(DesktopDesignTokens.Typography.body).fixedSize(horizontal: false, vertical: true)
        }
    }
}
