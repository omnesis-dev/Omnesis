// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// What image search needs, and how to get there from nothing.
@available(iOS 17.0, *)
struct ImageSearchSteps: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(ImageSearchCopy.needs)
            ForEach(Array(ImageSearchCopy.steps.enumerated()), id: \.offset) { index, step in
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(verbatim: "\((index + 1).formatted()).").monospacedDigit()
                    Text(step)
                }
                .accessibilityElement(children: .combine)
            }
        }
        .font(.footnote)
        .foregroundStyle(Theme.textSecondary)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        Link(destination: ImageSearchCopy.guide) {
            GroupedRow(
                title: String(localized: "Show me how"),
                symbol: "arrow.up.right",
                titleColor: Theme.accent,
                symbolColor: Theme.accent
            )
        }
        .accessibilityIdentifier("models.imageSearch.guide")
    }
}

/// Has the model read every small copy from the beginning, once agreed.
@available(iOS 17.0, *)
struct ReadPicturesAgainRow: View {
    let work: PictureWork
    /// A service outside the gateway's machine reads them.
    let paid: Bool

    @State private var confirms = false

    var body: some View {
        GroupedActionRow(
            title: String(localized: "Read all pictures again"), symbol: "arrow.clockwise", running: work.readingAgain
        ) {
            confirms = true
        }
        .accessibilityIdentifier("models.imageSearch.readAgain")
        .alert(String(localized: "Read all pictures again?"), isPresented: $confirms) {
            Button(String(localized: "Read again")) { Task { await work.readImagesAgain() } }
            Button(String(localized: "Cancel"), role: .cancel) {}
        } message: {
            Text(ImageSearchCopy.readAgainMessage(paid: paid))
        }
        if let failure = work.readingAgainFailure { GroupedOutcome(text: failure, failed: true) }
    }
}

/// The small copies the gateway keeps, by source, each with its own way to
/// delete them.
@available(iOS 17.0, *)
struct PictureCopiesSection: View {
    let work: PictureWork

    var body: some View {
        if !work.copies.isEmpty {
            Section {
                ForEach(work.copies) { PictureCopiesRow(copies: $0, work: work) }
            } header: {
                GroupHeading(String(localized: "Small copies"))
            } footer: {
                Text(String(localized: "One small copy of each picture, kept on this gateway. Originals stay where they are."))
                    .foregroundStyle(Theme.textSecondary)
            }
            .groupedRows()
        }
    }
}

@available(iOS 17.0, *)
private struct PictureCopiesRow: View {
    @Environment(AppStore.self) private var store: AppStore?
    let copies: KeptPictureCopies
    let work: PictureWork

    @State private var confirms = false

    var body: some View {
        LeadingRow(symbolOnTop: true) {
            PictureSourceIcon(sourceId: copies.sourceId)
        } content: {
            VStack(alignment: .leading, spacing: 4) {
                Text(source.name).foregroundStyle(Theme.textPrimary)
                Text(ImageSearchCopy.size(copies)).font(.footnote).foregroundStyle(Theme.textSecondary)
                if let failure = work.copiesFailures[copies.sourceId] {
                    Text(failure).font(.footnote).foregroundStyle(Theme.danger)
                }
                if work.deletesCopies { delete }
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityIdentifier("models.pictureCopies.\(copies.sourceId)")
    }

    private var delete: some View {
        HStack(spacing: Theme.Spacing.sm) {
            Button(String(localized: "Delete copies"), role: .destructive) { confirms = true }
                .buttonStyle(.borderless)
                .font(.body.weight(.medium))
                .foregroundStyle(Theme.danger)
                .accessibilityLabel(String(localized: "Delete the small copies of \(source.fullName)"))
            if work.deletingCopies.contains(copies.sourceId) { ProgressView().controlSize(.small) }
        }
        .frame(minHeight: 32)
        .disabled(work.deletingCopies.contains(copies.sourceId))
        .alert(String(localized: "Delete the small copies of \(source.fullName)?"), isPresented: $confirms) {
            Button(String(localized: "Delete copies"), role: .destructive) {
                Task { await work.deleteCopies(copies.sourceId) }
            }
            Button(String(localized: "Cancel"), role: .cancel) {}
        } message: {
            Text(ImageSearchCopy.deleteMessage(
                sentByDevice: store?.sources.first { $0.id == copies.sourceId }?.pushBased == true,
                keepsDescriptions: work.descriptions != nil
            ))
        }
    }

    private var source: PictureSourceName {
        PictureSourceName(sourceId: copies.sourceId, store: store)
    }
}

/// The icon a source's pictures are listed under.
@available(iOS 17.0, *)
struct PictureSourceIcon: View {
    @Environment(AppStore.self) private var store: AppStore?
    let sourceId: String

    var body: some View {
        if let store {
            SourceIconView(sourceId: sourceId, store: store, size: 22).alignmentGuide(.firstTextBaseline) { $0[.bottom] - 4 }
        } else {
            Image(systemName: "photo.on.rectangle")
        }
    }
}

/// How the rows of the picture pages name a source.
@available(iOS 17.0, *)
@MainActor
struct PictureSourceName {
    let sourceId: String
    let store: AppStore?

    /// "Gmail · maya.reeves@example.org"
    var name: String {
        account.map { "\(type) · \($0)" } ?? type
    }

    /// "Gmail (maya.reeves@example.org)", inside a question.
    var fullName: String {
        account.map { "\(type) (\($0))" } ?? type
    }

    private var type: String {
        store.map { $0.sourceLabel(forSourceId: sourceId) ?? $0.sourceDisplayName(forType: sourceTypeFromId(sourceId)) } ?? sourceId
    }

    /// Tells two sources of one type apart. A source that exists once on a
    /// device has none to name.
    private var account: String? {
        let account = store?.sources.first { $0.id == sourceId }?.accountId ?? sourceAccountOf(sourceId)
        return account.isEmpty || account == "local" ? nil : account
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("Image search — copies by source") {
    Form { PictureCopiesSection(work: PictureWorkPreview.searching()) }
        .groupedPage()
        .environment(AppStore.preview())
}
#endif
#endif
