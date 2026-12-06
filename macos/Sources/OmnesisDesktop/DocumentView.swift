// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Omnesis
import SwiftUI

struct DesktopDocumentSelection: Identifiable {
    let id: String
    let title: String
    let originalURL: URL?
}

private struct DesktopDocumentRequest: Equatable {
    let id: String
    let api: ObjectIdentifier?
}

struct DesktopDocumentView: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let selection: DesktopDocumentSelection
    var context: DesktopAPIContext?
    @State private var document: DocumentDetail?
    @State private var error: String?
    @State private var loading = false
    @State private var requestGeneration = UUID()
    @State private var bodyHeight: CGFloat?
    private static let maximumBodyHeight: CGFloat = 360

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.large) {
            HStack(alignment: .top) {
                Text("Source document").font(DesktopDesignTokens.Typography.section).accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("chat-document-heading")
                Spacer()
                Button("Done") { dismiss() }.keyboardShortcut(.cancelAction).accessibilityIdentifier("chat-document-done")
            }
            ScrollView {
                VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.large) {
                    if loading { ProgressView("Opening the source document…").accessibilityIdentifier("chat-document-loading") }
                    if let error {
                        Label(error, systemImage: "exclamationmark.circle").foregroundStyle(DesktopTheme.secondary)
                            .accessibilityIdentifier("chat-document-error")
                    }
                    Text(document?.title ?? selection.title).font(DesktopDesignTokens.Typography.section).accessibilityAddTraits(.isHeader)
                        .textSelection(.enabled).accessibilityIdentifier("chat-document-title")
                    if let document {
                        DesktopAnswerText(text: document.content).padding(.trailing, DesktopDesignTokens.Space.medium)
                    }
                }.frame(maxWidth: .infinity, alignment: .leading).fixedSize(horizontal: false, vertical: true)
                    .onGeometryChange(for: CGFloat.self) { geometry in
                        geometry.size.height
                    } action: { height in
                        if height.isFinite, height >= 0, bodyHeight != height { bodyHeight = height }
                    }
            }
            .scrollBounceBehavior(.basedOnSize)
            .frame(height: min(bodyHeight ?? Self.maximumBodyHeight, Self.maximumBodyHeight))
            .accessibilityIdentifier("chat-document-content")
            if document != nil {
                if let url = selection.originalURL, DesktopAnswerBlock.allowsLink(url) {
                    Link("Open original", destination: url).desktopTextLink()
                        .accessibilityIdentifier("chat-document-original")
                }
            }
        }.padding(DesktopDesignTokens.Space.section).frame(width: 680).fixedSize(horizontal: false, vertical: true).omnesisTheme()
            .task(id: DesktopDocumentRequest(id: selection.id, api: context.map { ObjectIdentifier($0.api) })) {
                let generation = UUID()
                requestGeneration = generation
                document = nil
                error = nil
                guard let context, context.isCurrent else { error = "Reconnect to your library to read this document."
                    return
                }
                loading = true
                defer { if requestGeneration == generation { loading = false } }
                do {
                    let loaded = try await context.perform { api in
                        let client = SearchClient(baseURL: api.connection.url, token: api.connection.token, session: api.session)
                        return try await client.getDocument(id: selection.id)
                    }
                    guard !Task.isCancelled, context.isCurrent else { return }
                    guard loaded.id == selection.id else { error = "The library returned a different document. Reconnect and try again."
                        return
                    }
                    document = loaded
                } catch is CancellationError {} catch {
                    guard context.isCurrent, !Task.isCancelled else { return }
                    self.error = "This document could not be opened. It may have been removed, or your connection may be interrupted."
                }
            }
    }
}
