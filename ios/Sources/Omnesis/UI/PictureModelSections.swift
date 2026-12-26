// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// What the model pages of image search and image descriptions add to an
/// ordinary model page: how far the model has got, and the sources whose older
/// pictures can be fetched, which stays in view right after a model is chosen.
@available(iOS 17.0, *)
struct PictureModelSections: View {
    static let describerRole = CapabilityMeta.imageDescriptionsRole

    let role: String
    var imageSearch: ImageSearchStatus?
    var descriptions: ImageCaptionsStatus?
    var work: PictureWork?

    @State private var confirmsAgain = false

    /// Whether `role` works on the small copies the gateway keeps.
    static func serves(_ role: String) -> Bool {
        role == ImageSearchProgressRows.role || role == describerRole
    }

    var body: some View {
        if role == ImageSearchProgressRows.role, let imageSearch {
            Section { ImageSearchProgressRows(status: imageSearch, listsOlderPictures: work?.older != nil) }.groupedRows()
        }
        if role == Self.describerRole, let descriptions = work?.descriptions ?? descriptions {
            Section {
                ImageDescriptionProgressRows(status: descriptions)
                if let work, descriptions.images > 0, descriptions.state == .ready || descriptions.state == .describing {
                    Group {
                        if descriptions.describeExisting == false {
                            GroupedActionRow(title: PictureCopy.describeExisting, symbol: "photo.stack", running: false) {
                                Task { await work.includeExisting() }
                            }
                            .accessibilityIdentifier("models.describeExisting")
                        }
                        GroupedActionRow(
                            title: PictureCopy.describeAgain, symbol: "arrow.clockwise", running: work.startingDescriptions
                        ) {
                            confirmsAgain = true
                        }
                        .accessibilityIdentifier("models.describeAgain")
                    }
                    .disabled(work.startingDescriptions)
                }
            } footer: {
                Text(PictureCopy.writtenByAI)
            }
            .groupedRows()
            .alert(PictureCopy.describeAgainTitle, isPresented: $confirmsAgain) {
                Button(PictureCopy.describeAgainConfirm) { Task { await work?.describeAgain() } }
                Button(String(localized: "Cancel"), role: .cancel) {}
            } message: {
                Text(PictureCopy.describeAgainMessage)
            }
        }
        if let work {
            if let failure = work.failure { Section { GroupedOutcome(text: failure, failed: true) }.groupedRows() }
            if let older = work.older { OlderPicturesSection(older: older, work: work) }
        }
    }
}

/// How far describing the pictures has got.
@available(iOS 17.0, *)
struct ImageDescriptionProgressRows: View {
    let status: ImageCaptionsStatus

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(status.summary)
                .font(.body)
                .foregroundStyle(status.state == .unavailable ? Theme.warning : Theme.textPrimary)
            if status.state == .describing {
                ProgressView(value: status.fraction)
                    .tint(Theme.accent)
                    .accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 4) {
                if status.again > 0 { Text(PictureCopy.againKeeps) }
                if status.nothing > 0 { Text(PictureCopy.nothingToSay(status.nothing)) }
                if status.failed > 0 { Text(PictureCopy.couldNotDescribe(status.failed)) }
                if status.describeExisting == false, status.state == .describing || status.state == .ready {
                    Text(PictureCopy.newPicturesOnly)
                }
                if let recipient = status.recipientLine { Text(recipient) }
            }
            .font(.footnote)
            .foregroundStyle(Theme.textSecondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// The sources with pictures from before small copies were kept, each with its
/// own button. Nothing starts until one is pressed.
@available(iOS 17.0, *)
struct OlderPicturesSection: View {
    let older: [OlderPictures]
    let work: PictureWork

    var body: some View {
        Section {
            if !older.isEmpty { GatewaySettingsNote(text: PictureCopy.olderIntroduction) }
            ForEach(older) { source in
                OlderPicturesRow(source: source, asking: work.asking.contains(source.id)) {
                    Task { await work.includeOlder(source.id) }
                } onStop: {
                    Task { await work.stopOlder(source.id) }
                }
            }
            GatewaySettingsNote(text: PictureCopy.phonesCatchUp, symbol: "iphone")
        } header: {
            GroupHeading(PictureCopy.olderTitle)
        } footer: {
            if !older.isEmpty { Text(PictureCopy.nothingDeleted) }
        }
        .groupedRows()
    }
}

@available(iOS 17.0, *)
private struct OlderPicturesRow: View {
    @Environment(AppStore.self) private var store: AppStore?
    let source: OlderPictures
    let asking: Bool
    let onStart: () -> Void
    let onStop: () -> Void

    var body: some View {
        LeadingRow(symbolOnTop: true) {
            if let store {
                SourceIconView(sourceId: source.sourceId, store: store, size: 22).alignmentGuide(.firstTextBaseline) { $0[.bottom] - 4 }
            } else {
                Image(systemName: "photo.on.rectangle")
            }
        } content: {
            VStack(alignment: .leading, spacing: 6) {
                Text(name).foregroundStyle(Theme.textPrimary)
                VStack(alignment: .leading, spacing: 2) {
                    if let progress = source.progress {
                        Text(progress).foregroundStyle(source.state == .failed ? Theme.warning : Theme.textSecondary)
                    }
                    ForEach(source.cautions, id: \.self) { Text($0) }
                }
                .font(.footnote)
                .foregroundStyle(Theme.textSecondary)
                button
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityIdentifier("models.olderPictures.\(source.sourceId)")
    }

    private var name: String {
        store?.sourceLabel(forSourceId: source.sourceId)
            ?? store?.sourceDisplayName(forType: sourceTypeFromId(source.sourceId))
            ?? source.sourceId
    }

    @ViewBuilder
    private var button: some View {
        if let title = source.startTitle ?? (source.canStop ? PictureCopy.stop : nil) {
            HStack(spacing: Theme.Spacing.sm) {
                Button(title, action: source.canStop ? onStop : onStart)
                    .buttonStyle(.borderless)
                    .font(.body.weight(.medium))
                    .foregroundStyle(Theme.accent)
                    .disabled(asking)
                    .accessibilityLabel("\(title), \(name)")
                if asking || (source.state == .running && !source.paused) { ProgressView().controlSize(.small) }
            }
            .frame(minHeight: 32)
        }
    }
}

/// Asked before a model is given the pictures to describe: how many there are
/// already, whether to describe those too, and who else receives them.
@available(iOS 17.0, *)
struct DescribePicturesSheet: View {
    @Environment(\.dismiss) private var dismiss

    let option: ModelManagement.PickerOption
    /// Who receives the pictures, when the model runs elsewhere.
    let recipient: String?
    let existing: Int
    let onConfirm: (_ describeExisting: Bool) -> Void

    @State private var describesExisting: Bool

    init(
        option: ModelManagement.PickerOption,
        recipient: String?,
        existing: Int,
        describesExisting: Bool = true,
        onConfirm: @escaping (_ describeExisting: Bool) -> Void
    ) {
        self.option = option
        self.recipient = recipient
        self.existing = existing
        self.onConfirm = onConfirm
        _describesExisting = State(initialValue: describesExisting)
    }

    var body: some View {
        GroupedQuestionSheet(
            title: PictureCopy.descriptionsTitle,
            cancelTitle: String(localized: "Cancel"),
            confirm: GroupedQuestionConfirm(
                title: recipient == nil ? String(localized: "Use this model") : String(localized: "Send copies and use")
            ) {
                onConfirm(describesExisting)
                dismiss()
            },
            // At half height the button would cover the switch below the longer text.
            detents: recipient == nil ? [.medium, .large] : [.large]
        ) {
            Section {
                VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
                    if let recipient { Text(PictureCopy.remoteDescriber(recipient)) }
                    Text(PictureCopy.whereKept + " " + PictureCopy.writtenByAI)
                }
                .foregroundStyle(Theme.textPrimary)
                if existing > 0 {
                    Text(PictureCopy.existingPictures(existing)).foregroundStyle(Theme.textPrimary)
                    Toggle(PictureCopy.describeExisting, isOn: $describesExisting).tint(Theme.accent)
                }
            } header: {
                GroupHeading(option.label)
            } footer: {
                if existing > 0 { Text(PictureCopy.describeExistingHint) }
            }
            .groupedRows()
        }
    }
}

#if DEBUG
@available(iOS 17.0, *)
enum PictureWorkPreview {
    static let describing = ImageCaptionsStatus(
        state: .describing,
        described: 412,
        images: 3410,
        model: "northstar/vision-chat-2",
        recipient: "api.northstar.example",
        describeExisting: true,
        waiting: 2996,
        failed: 2
    )

    static let descriptionStates: [ImageCaptionsStatus] = [
        ImageCaptionsStatus(state: .off, images: 0),
        ImageCaptionsStatus(state: .off, images: 3410),
        describing,
        ImageCaptionsStatus(state: .describing, described: 0, images: 3410, model: "studio/vision-chat-2", waiting: 3410, again: 3410),
        ImageCaptionsStatus(state: .ready, described: 3391, images: 3410, nothing: 17, model: "studio/vision-chat-2", failed: 2),
        ImageCaptionsStatus(state: .unavailable, described: 412, images: 3410, reason: "Studio could not be reached."),
    ]

    /// One source in every state a row can be in.
    static let older = [
        OlderPictures(sourceId: PreviewMocks.sourceGmail.id, narrow: true, state: .offered, note: .mayMissInline),
        OlderPictures(sourceId: "imessage:local", narrow: false, state: .offered, note: .wholeSource),
        OlderPictures(sourceId: "whatsapp:example", narrow: true, state: .offered, note: .mayMissExpired),
        OlderPictures(sourceId: "telegram:example", narrow: true, state: .waiting),
        OlderPictures(sourceId: "outlook:example", narrow: true, state: .running, seen: 1840, added: 212),
        OlderPictures(sourceId: "onedrive:example", narrow: true, state: .done, seen: 960, added: 75),
        OlderPictures(sourceId: "imap:example", narrow: true, state: .done, seen: 412, added: 38, failed: 6),
        OlderPictures(sourceId: "gdrive:example", narrow: true, state: .waiting, paused: true),
        OlderPictures(sourceId: "apple-notes:local", narrow: false, state: .running, seen: 220, added: 9),
        OlderPictures(sourceId: "maildir:example", narrow: true, state: .failed, seen: 31, added: 4),
    ]

    @MainActor
    static func work(_ descriptions: ImageCaptionsStatus? = describing) -> PictureWork {
        PictureWork(descriptions: descriptions, older: older)
    }
}

@available(iOS 17.0, *)
#Preview("Image descriptions — every state") {
    Form {
        Section {
            ForEach(Array(PictureWorkPreview.descriptionStates.enumerated()), id: \.offset) { _, status in
                ImageDescriptionProgressRows(status: status)
            }
        }
        .groupedRows()
    }
    .groupedPage()
}

@available(iOS 17.0, *)
#Preview("Older pictures — every state") {
    Form { OlderPicturesSection(older: PictureWorkPreview.older, work: PictureWorkPreview.work()) }
        .groupedPage()
        .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Before describing pictures") {
    DescribePicturesSheet(
        option: ModelManagement.PickerOption(
            id: "northstar/vision-chat-2",
            providerId: "northstar",
            label: "vision-chat-2",
            detail: "",
            apply: .assign(value: "northstar/vision-chat-2")
        ),
        recipient: "api.northstar.example",
        existing: 3410,
        onConfirm: { _ in }
    )
}
#endif
#endif
