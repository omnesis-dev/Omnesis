// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// Only ask for the owner’s audit after an explicit action in the reader.
struct DesktopDocumentAccessLink: View {
    let context: DesktopAPIContext
    let document: DocumentDetail
    @State private var showing = false

    var body: some View {
        Button("Who can read this?") { showing = true }
            .buttonStyle(DesktopButtonStyle())
            .accessibilityIdentifier("document-access")
            .desktopPage(isPresented: $showing) {
                DesktopDocumentAccessPage(
                    client: DesktopFilterClient(context: context), documentId: document.id, sourceId: document.sourceId
                )
            }
    }
}

struct DesktopDocumentAccessPage: View {
    let client: DesktopFilterClient
    let documentId: String
    let sourceId: String
    @State private var audit: DocumentAccessAudit?
    @State private var failure: String?
    @State private var attempt = 0
    @State private var showingDetails = false

    var body: some View {
        DesktopPage(title: "Who can read this?", width: DesktopDesignTokens.Layout.readingWidth) {
            if let audit {
                VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
                    Text(audit.title.isEmpty ? "Untitled document" : audit.title)
                        .font(DesktopDesignTokens.Typography.section)
                        .foregroundStyle(DesktopTheme.ink)
                    Text(audit.sourceLine)
                    Text(audit.notes.answer)
                    Text(audit.notes.owner)
                }
                .font(DesktopDesignTokens.Typography.secondary)
                .foregroundStyle(DesktopTheme.secondary)
                if audit.levels.isEmpty {
                    Text("There are no access levels, so no assistant can read this document.")
                }
                ForEach(audit.levels) { level in
                    DesktopSection(title: level.name) {
                        Text(level.agents.isEmpty ? "No connections" : level.agents.map {
                            $0.kind == "device" ? "\($0.name) (integration)" : $0.name
                        }.joined(separator: ", "))
                        .font(DesktopDesignTokens.Typography.secondary)
                        .foregroundStyle(DesktopTheme.secondary)
                        DesktopRowGroup {
                            verdict("Use for answers", level.answer)
                            DesktopRowSeparator()
                            verdict("Read the original", level.direct)
                        }
                    }
                }
                DisclosureGroup("Filter details", isExpanded: $showingDetails) {
                    if showingDetails { DesktopDocumentFilterDetails(client: client, documentId: documentId) }
                }
            } else if let failure {
                DesktopInlineFailure(message: failure, retryTitle: "Try Again") { attempt += 1 }
            } else {
                Text("Checking each access level…").foregroundStyle(DesktopTheme.secondary)
            }
        }
        .task(id: attempt) {
            failure = nil
            do {
                audit = try await client.documentAccess(documentId, expectedSourceId: sourceId)
            } catch GatewayClient.Error.forbidden {
                failure = "Only the library owner can check who can read this document."
            } catch GatewayClient.Error.notFound {
                failure = "This document or its access information is no longer available."
            } catch {
                guard !Task.isCancelled, client.isCurrent else { return }
                failure = "Couldn’t check access to this document. Try again."
            }
        }
    }

    private func verdict(_ action: String, _ value: DocumentAccessVerdict) -> some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.xSmall) {
            Label(action + (value.readable ? " · Allowed" : " · Blocked"),
                  systemImage: value.readable ? "checkmark.circle" : "lock")
                .font(DesktopDesignTokens.Typography.body.weight(.medium))
            Text(value.text)
                .font(DesktopDesignTokens.Typography.secondary)
                .foregroundStyle(DesktopTheme.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(DesktopDesignTokens.Space.medium)
        .accessibilityElement(children: .combine)
    }
}

private struct DesktopDocumentFilterDetails: View {
    let client: DesktopFilterClient
    let documentId: String
    @State private var details: DocumentFilterDetails?
    @State private var failed = false
    @State private var attempt = 0

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            if let details {
                if details.fields.isEmpty { Text("This document has no filter details.") }
                ForEach(details.fields, id: \.field) { field in
                    DesktopInspectorField(label: field.noun.many, value: description(field))
                }
            } else if failed {
                DesktopInlineFailure(message: "Couldn’t load filter details.", retryTitle: "Try Again") { attempt += 1 }
            } else {
                Text("Loading filter details…")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, DesktopDesignTokens.Space.small)
        .task(id: attempt) {
            failed = false
            do { details = try await client.filterDetails(documentId) }
            catch { if !Task.isCancelled, client.isCurrent { failed = true } }
        }
    }

    private func description(_ field: DocumentFilterDetails.Field) -> String {
        guard field.state == "present" else { return field.stateText.isEmpty ? "Not recorded" : field.stateText }
        return field.items.isEmpty ? "None" : field.items.map { $0.listed ? $0.label : "No longer listed" }.joined(separator: ", ")
    }
}
