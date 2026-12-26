// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if DEBUG && canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Renders the same composition as `DocumentDetailView` body but
/// against pre-loaded mock state, so the preview shows the lean
/// document surface (header + content body + quick-facts strip).
/// People, attachments and refs are shown by the tabbed
/// `DocumentInspectorSheet` behind the toolbar (i) button, which has
/// its own preview.
@available(iOS 17.0, *)
struct DocumentDetailPreviewWrapper: View {
    @Environment(AppStore.self) private var store
    var doc: DocumentDetail = PreviewMocks.documentDetail
    var meta = "Gmail · Email · 3d ago"
    var annotations = PreviewMocks.documentAnnotations
    var attachments: [DocumentAttachment] = []

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Spacing.md) {
                if let preview = doc.preview {
                    DocumentPreviewBanner(
                        preview: preview,
                        title: doc.title,
                        subject: DocumentPreviewSubject(documentType: doc.documentType)
                    )
                }
                HStack(alignment: .top, spacing: 10) {
                    SourceIconView(sourceId: doc.sourceId, store: store, size: 32)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(doc.title)
                            .font(.title3.bold())
                            .foregroundStyle(Theme.textPrimary)
                        Text(meta)
                            .scaledFont(size: 12)
                            .foregroundStyle(Theme.textSecondary)
                    }
                }
                .padding(.leading, 13)
                .padding(.vertical, 4)
                .overlay(alignment: .leading) {
                    Theme.docTypeAccent(doc.documentType)
                        .frame(width: 3)
                        .clipShape(RoundedRectangle(cornerRadius: 1.5))
                }
                HStack(spacing: 8) {
                    PreviewQuickFact(icon: "person.2", count: PreviewMocks.documentPeople.count, label: "people")
                    PreviewQuickFact(
                        icon: "paperclip",
                        count: attachments.isEmpty ? PreviewMocks.documentAttachments.count : attachments.count,
                        label: attachments.count > 1 ? "attachments" : "attachment"
                    )
                    PreviewQuickFact(icon: "arrow.up.right", count: PreviewMocks.documentRefs.outbound.count, label: "out")
                    PreviewQuickFact(icon: "arrow.down.left", count: PreviewMocks.documentRefs.inbound.count, label: "in")
                    Spacer()
                }
                if !attachments.isEmpty {
                    DocumentAttachmentStrip(attachments: attachments)
                }
                FlatSection("Content") {
                    MarkdownView(text: doc.content)
                }
                if !annotations.isEmpty {
                    AnnotationsSection(title: "Enriched by Omnesis", annotations: annotations)
                }
            }
            .padding(Theme.Spacing.lg)
        }
        .background(Theme.bgPrimary.ignoresSafeArea())
        .navigationTitle(doc.title)
        .navigationBarTitleDisplayMode(.inline)
        .preferredColorScheme(.dark)
    }
}

@available(iOS 17.0, *)
#Preview("Document detail — notes day") {
    NavigationStack {
        NotesDayPreviewWrapper()
            .environment(AppStore.preview())
    }
}

/// Static render of a generated Notes day document: header + content plus
/// the Manage-notes toolbar action. The live view shows the same button
/// when its `manageNotesLink()` resolves (Notes source + paired device);
/// the predicate itself is unit-tested in `NotesManageLinkTests`.
@available(iOS 17.0, *)
struct NotesDayPreviewWrapper: View {
    @Environment(AppStore.self) private var store

    var body: some View {
        let doc = PreviewMocks.notesDayDocument
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Spacing.md) {
                HStack(alignment: .top, spacing: 10) {
                    SourceIconView(sourceId: doc.sourceId, store: store, size: 32)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(doc.title)
                            .font(.title3.bold())
                            .foregroundStyle(Theme.textPrimary)
                        Text(verbatim: "Notes · note")
                            .scaledFont(size: 12)
                            .foregroundStyle(Theme.textSecondary)
                    }
                }
                .padding(.leading, 13)
                .padding(.vertical, 4)
                .overlay(alignment: .leading) {
                    Theme.docTypeAccent(doc.documentType)
                        .frame(width: 3)
                        .clipShape(RoundedRectangle(cornerRadius: 1.5))
                }
                FlatSection("Content") {
                    MarkdownView(text: doc.content)
                }
            }
            .padding(Theme.Spacing.lg)
        }
        .background(Theme.bgPrimary.ignoresSafeArea())
        .navigationTitle(doc.title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Image(systemName: "square.and.pencil")
                    .tint(Theme.accent)
                    .accessibilityLabel("Manage notes")
            }
        }
        .preferredColorScheme(.dark)
    }
}

private struct PreviewQuickFact: View {
    let icon: String
    let count: Int
    let label: String
    var body: some View {
        HStack(spacing: 4) {
            Image(systemName: icon)
                .font(.system(size: 9))
                .foregroundStyle(Theme.accent)
            Text(verbatim: "\(count)")
                .scaledFont(size: 11, weight: .semibold)
                .foregroundStyle(Theme.textPrimary)
                .monospacedDigit()
            Text(label)
                .scaledFont(size: 11)
                .foregroundStyle(Theme.textMuted)
        }
        .padding(.horizontal, 6)
        .padding(.vertical, 2)
    }
}
#endif
