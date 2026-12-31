// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// How far the model has got on the small copies the gateway keeps, which its
/// page shows above the ordinary choice of a model.
@available(iOS 17.0, *)
struct PictureModelSections: View {
    static let describerRole = CapabilityMeta.imageDescriptionsRole

    let role: String
    var imageSearch: ImageSearchStatus?
    var descriptions: ImageCaptionsStatus?
    var work: PictureWork?
    /// The work waiting for the model (nil from a gateway that does not say).
    var pending: ModelPending?

    @State private var confirmsAgain = false

    /// Whether `role` works on the small copies the gateway keeps.
    static func serves(_ role: String) -> Bool {
        role == ImageSearchProgressRows.role || role == describerRole
    }

    /// Whether the page of `role` says how far the model has got on them.
    static func shows(role: String, imageSearch: ImageSearchStatus?, descriptions: ImageCaptionsStatus?) -> Bool {
        role == ImageSearchProgressRows.role ? imageSearch != nil : role == describerRole && descriptions != nil
    }

    /// Whether the page of `role` offers the pictures from before copies were
    /// kept. Nothing would describe them while no model does.
    static func offersOlderPictures(role: String, descriptions: ImageCaptionsStatus?) -> Bool {
        role != describerRole || descriptions?.state != .off
    }

    var body: some View {
        if role == ImageSearchProgressRows.role, let imageSearch {
            searching(imageSearch)
        }
        if role == Self.describerRole, let descriptions = work?.descriptions ?? descriptions {
            describing(descriptions)
        }
    }

    private func searching(_ status: ImageSearchStatus) -> some View {
        Section {
            ImageSearchProgressRows(status: status, listsOlderPictures: work?.older != nil, pending: pending)
            if status.state == .off { ImageSearchSteps() }
            if let work, status.canReadAgain { ReadPicturesAgainRow(work: work, paid: status.remote) }
        }
        .groupedRows()
    }

    private func describing(_ status: ImageCaptionsStatus) -> some View {
        Section {
            ImageDescriptionProgressRows(
                status: status,
                pending: pending,
                retrying: work?.startingDescriptions ?? false,
                onRetryFailed: work.map { work in { Task { await work.retryFailed() } } }
            )
            if let failure = work?.failure { GroupedOutcome(text: failure, failed: true) }
            if let work {
                Group {
                    if status.images > 0, status.describeExisting == false, status.state == .ready || status.state == .describing {
                        GroupedActionRow(title: PictureCopy.describeExisting, symbol: "photo.stack", running: false) {
                            Task { await work.includeExisting() }
                        }
                        .accessibilityIdentifier("models.describeExisting")
                    }
                    if status.canDescribeAgain {
                        GroupedActionRow(
                            title: PictureCopy.describeAgain, symbol: "arrow.clockwise", running: work.startingDescriptions
                        ) {
                            confirmsAgain = true
                        }
                        .accessibilityIdentifier("models.describeAgain")
                    }
                }
                .disabled(work.startingDescriptions)
            }
        } footer: {
            Text(PictureCopy.writtenByAI).foregroundStyle(Theme.textSecondary)
        }
        .groupedRows()
        .alert(PictureCopy.describeAgainTitle, isPresented: $confirmsAgain) {
            Button(PictureCopy.describeAgainConfirm) { Task { await work?.describeAgain() } }
            Button(String(localized: "Cancel"), role: .cancel) {}
        } message: {
            Text(PictureCopy.describeAgainMessage)
        }
    }
}

/// How far describing the pictures has got.
@available(iOS 17.0, *)
struct ImageDescriptionProgressRows: View {
    let status: ImageCaptionsStatus
    var pending: ModelPending?
    var retrying = false
    /// Try the pictures the model failed on again.
    var onRetryFailed: (() -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            PictureProgressRows(
                pending: pending,
                counts: status.state == .describing || status.state == .ready,
                saysItContinues: status.state == .unavailable
            ) {
                Text(status.summary)
                    .font(.body)
                    .foregroundStyle(status.state == .unavailable ? Theme.warning : Theme.textPrimary)
                if status.state == .describing {
                    ProgressView(value: status.fraction)
                        .tint(Theme.accent)
                        .accessibilityHidden(true)
                }
            }
            VStack(alignment: .leading, spacing: 4) {
                if status.state == .unavailable {
                    // The waiting work already counts what is done.
                    if status.images > 0, pending?.progress == nil { Text(PictureCopy.described(status.described)) }
                    if let reason = status.plainReason { Text(reason) }
                }
                if status.again > 0 { Text(PictureCopy.againKeeps) }
                if status.nothing > 0 { Text(PictureCopy.nothingToSay(status.nothing)) }
                if status.failed > 0 { failed }
                if status.describeExisting == false, status.state == .describing || status.state == .ready {
                    Text(PictureCopy.newPicturesOnly)
                }
                if let line = status.recipientLine { RecipientLine(line: line, addresses: [status.recipient, status.model]) }
            }
            .font(.footnote)
            .foregroundStyle(Theme.textSecondary)
        }
        // A reason that arrives while the page is open takes the lines it needs.
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// The button stands beside the sentence, or under it where both do not
    /// fit on one line.
    private var failed: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline, spacing: Theme.Spacing.sm) {
                Text(PictureCopy.couldNotDescribe(status.failed)).lineLimit(1)
                Spacer(minLength: 0)
                retry
            }
            VStack(alignment: .leading, spacing: 0) {
                Text(PictureCopy.couldNotDescribe(status.failed))
                retry
            }
        }
    }

    @ViewBuilder
    private var retry: some View {
        if status.canRetryFailed, let onRetryFailed {
            Button(PictureCopy.tryTheseAgain, action: onRetryFailed)
                .buttonStyle(.borderless)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Theme.accent)
                .disabled(retrying)
                .frame(minHeight: 32)
                .accessibilityIdentifier("models.retryFailedDescriptions")
        }
    }
}

/// A sentence that names a service and a model. SwiftUI hyphenates long words
/// in some languages, and a hyphen inside an address changes the address, so
/// each one moves to the next line whole.
@available(iOS 17.0, *)
struct RecipientLine: View {
    let line: String
    let addresses: [String?]

    var body: some View {
        Text(verbatim: Self.unhyphenated(line, addresses: addresses)).accessibilityLabel(line)
    }

    /// `line` with a word joiner between the letters of every address in it.
    static func unhyphenated(_ line: String, addresses: [String?]) -> String {
        addresses.compactMap(\.self).filter { !$0.isEmpty }.reduce(line) { text, address in
            text.replacingOccurrences(of: address, with: address.map(String.init).joined(separator: "\u{2060}"))
        }
    }
}

/// The sources with pictures from before small copies were kept, each with its
/// own button. Nothing starts until one is pressed.
@available(iOS 17.0, *)
struct OlderPicturesSection: View {
    let older: [OlderPictures]
    let work: PictureWork
    /// Both models read what is fetched, whichever page this is on.
    var imageSearch: ImageSearchStatus?

    var body: some View {
        Section {
            if !older.isEmpty { introduction }
            ForEach(older) { source in
                OlderPicturesRow(
                    source: source, asking: work.asking.contains(source.id), failure: work.olderFailures[source.id]
                ) {
                    Task { await work.includeOlder(source.id) }
                } onStop: {
                    Task { await work.stopOlder(source.id) }
                }
            }
            GatewaySettingsNote(text: PictureCopy.phonesCatchUp, symbol: "iphone")
        } header: {
            GroupHeading(PictureCopy.olderTitle)
        }
        .groupedRows()
    }

    private var introduction: some View {
        VStack(alignment: .leading, spacing: 6) {
            GatewaySettingsNote(text: PictureCopy.olderIntroduction)
            if let line = PictureCopy.fetchedAreSent(imageSearch: imageSearch, descriptions: work.descriptions) {
                RecipientLine(line: line, addresses: [imageSearch?.recipient, work.descriptions?.recipient])
                    .font(.footnote)
                    .foregroundStyle(Theme.textSecondary)
            }
        }
    }
}

@available(iOS 17.0, *)
private struct OlderPicturesRow: View {
    @Environment(AppStore.self) private var store: AppStore?
    let source: OlderPictures
    let asking: Bool
    /// Why the last press of its button did nothing.
    let failure: String?
    let onStart: () -> Void
    let onStop: () -> Void

    @State private var confirmsReadingAll = false

    var body: some View {
        LeadingRow(symbolOnTop: true) {
            PictureSourceIcon(sourceId: source.sourceId)
        } content: {
            VStack(alignment: .leading, spacing: 6) {
                // Over the name's line, so it has no part in the baseline the icon follows.
                Text(named.name)
                    .foregroundStyle(Theme.textPrimary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.trailing, 28)
                    .overlay(alignment: .topTrailing) {
                        if asking || source.isFetching { ProgressView().controlSize(.small) }
                    }
                VStack(alignment: .leading, spacing: 2) {
                    if let progress = source.progress {
                        Text(progress).foregroundStyle(source.state == .failed ? Theme.warning : Theme.textSecondary)
                    }
                    ForEach(source.cautions, id: \.self) { Text($0) }
                    if let failure { Text(failure).foregroundStyle(Theme.danger) }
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

    @ViewBuilder
    private var button: some View {
        if let title = source.startTitle ?? (source.canStop ? PictureCopy.stop : nil) {
            Button(title, action: press)
                .buttonStyle(.borderless)
                .font(.body.weight(.medium))
                .foregroundStyle(Theme.accent)
                .disabled(asking)
                .accessibilityLabel("\(title), \(named.name)")
                .frame(minHeight: 32)
                .alert(PictureCopy.readAllQuestion(named.fullName), isPresented: $confirmsReadingAll) {
                    Button(PictureCopy.readAllConfirm, action: onStart)
                    Button(String(localized: "Cancel"), role: .cancel) {}
                } message: {
                    Text(PictureCopy.readAllMessage)
                }
        }
    }

    private var named: PictureSourceName {
        PictureSourceName(sourceId: source.sourceId, store: store)
    }

    private func press() {
        if source.canStop {
            onStop()
        } else if source.asksBeforeStarting {
            confirmsReadingAll = true
        } else {
            onStart()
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
    /// The ids of the sources those pictures come from.
    let sources: [String]
    let onConfirm: (_ describeExisting: Bool) -> Void

    @Environment(AppStore.self) private var store: AppStore?
    @State private var describesExisting: Bool

    init(
        option: ModelManagement.PickerOption,
        recipient: String?,
        existing: Int,
        sources: [String] = [],
        describesExisting: Bool = true,
        onConfirm: @escaping (_ describeExisting: Bool) -> Void
    ) {
        self.option = option
        self.recipient = recipient
        self.existing = existing
        self.sources = sources
        self.onConfirm = onConfirm
        _describesExisting = State(initialValue: describesExisting)
    }

    var body: some View {
        GroupedQuestionSheet(
            // The question names a service, which a navigation bar would cut short.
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
                Text(verbatim: question)
                    .font(.title3.weight(.semibold))
                    .foregroundStyle(Theme.textPrimary)
                    .accessibilityAddTraits(.isHeader)
                    .pageHeaderRow()
            }
            // What leaves and what it costs come first: on a small phone the
            // rest is below the button.
            if recipient != nil || existing > 0 { choice }
            Section {
                Text(PictureCopy.whereKept + " " + PictureCopy.writtenByAI).foregroundStyle(Theme.textPrimary)
            }
            .groupedRows()
        }
    }

    private var choice: some View {
        Section {
            if let recipient { Text(PictureCopy.remoteDescriber(recipient)).foregroundStyle(Theme.textPrimary) }
            if existing > 0 {
                Toggle(PictureCopy.describeExisting(existing), isOn: $describesExisting).tint(Theme.accent)
            }
        } header: {
            if recipient != nil { GroupHeading(option.label) }
        } footer: {
            if existing > 0 { Text(existingNote).foregroundStyle(Theme.textSecondary) }
        }
        .groupedRows()
    }

    private var question: String {
        guard let recipient else { return PictureCopy.useDescriberQuestion(option.label) }
        return RecipientLine.unhyphenated(PictureCopy.sendCopiesQuestion(recipient), addresses: [recipient])
    }

    private var existingNote: String {
        [
            PictureCopy.existingSources(sources.map(name)),
            recipient == nil ? nil : PictureCopy.paidPerPicture,
            PictureCopy.describeExistingHint,
        ].compactMap(\.self).joined(separator: "\n")
    }

    private func name(_ sourceId: String) -> String {
        let type = sourceTypeFromId(sourceId)
        return store?.sourceLabel(forSourceId: sourceId) ?? store?.sourceDisplayName(forType: type) ?? type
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

    static let ready = ImageCaptionsStatus(
        state: .ready,
        described: 3391,
        images: 3410,
        nothing: 17,
        model: "studio/vision-chat-2",
        failed: 2,
        retriesFailed: true
    )

    static let descriptionStates: [ImageCaptionsStatus] = [
        ImageCaptionsStatus(state: .off, images: 0),
        ImageCaptionsStatus(state: .off, images: 3410),
        describing,
        ImageCaptionsStatus(state: .describing, described: 0, images: 3410, model: "studio/vision-chat-2", waiting: 3410, again: 3410),
        ready,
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
        OlderPictures(sourceId: "imap:example", narrow: true, state: .done, seen: 412, added: 38, failed: 6, gone: 2),
        OlderPictures(sourceId: "slack:example", narrow: true, state: .done, seen: 530, added: 64, failed: 3, gone: 3),
        OlderPictures(sourceId: "dropbox:example", narrow: true, state: .offered, note: .mayMissCloudOnly),
        OlderPictures(sourceId: "gdrive:example", narrow: true, state: .waiting, paused: true),
        OlderPictures(sourceId: "apple-notes:local", narrow: false, state: .running, seen: 220, added: 9),
        OlderPictures(sourceId: "maildir:example", narrow: true, state: .failed, seen: 31, added: 4),
        OlderPictures(
            sourceId: "rss:example", narrow: true, state: .failed, seen: 12, added: 3, reason: "The server closed the connection."
        ),
    ]

    static let copies = [
        KeptPictureCopies(sourceId: PreviewMocks.sourceGmail.id, images: 1240, bytes: 81_500_000),
        KeptPictureCopies(sourceId: "whatsapp:example", images: 2169, bytes: 140_100_000),
        KeptPictureCopies(sourceId: "photos:local", images: 1, bytes: 64000),
    ]

    @MainActor
    static func searching(failures: [String: String] = [:], readingAgainFailure: String? = nil) -> PictureWork {
        PictureWork(
            descriptions: ready,
            older: [],
            copies: copies,
            copiesFailures: failures,
            readingAgainFailure: readingAgainFailure
        )
    }

    @MainActor
    static func work(_ descriptions: ImageCaptionsStatus? = describing) -> PictureWork {
        PictureWork(
            descriptions: descriptions,
            older: older,
            olderFailures: ["whatsapp:example": "The gateway could not be reached."]
        )
    }
}

@available(iOS 17.0, *)
#Preview("Image descriptions — every state") {
    Form {
        Section {
            ForEach(Array(PictureWorkPreview.descriptionStates.enumerated()), id: \.offset) { _, status in
                ImageDescriptionProgressRows(status: status) {}
            }
        }
        .groupedRows()
    }
    .groupedPage()
}

@available(iOS 17.0, *)
#Preview("Older pictures — every state") {
    Form { OlderPicturesSection(older: PictureWorkPreview.older, work: PictureWorkPreview.work(), imageSearch: PhotoCopiesPreview.remote) }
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
        sources: ["google-drive:maya.reeves@example.org", "whatsapp-messages:example", "google-drive:example"],
        onConfirm: { _ in }
    )
}
#endif
#endif
