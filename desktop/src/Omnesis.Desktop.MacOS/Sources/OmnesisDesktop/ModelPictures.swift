// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
import Omnesis
import SwiftUI

/// The role that writes a description of each picture.
enum DesktopImageDescriptions {
    static let role = "image-captioner"

    /// Whether `role` works on the small copies of pictures.
    static func readsPictures(_ role: String) -> Bool {
        role == Self.role || role == DesktopImageSearch.role
    }

    /// How far it has got, in one line.
    static func progress(_ status: ImageCaptionsStatus?) -> String? {
        guard let status, status.state == .describing || status.state == .ready else { return nil }
        return status.summary
    }

    /// What the progress alone does not say.
    static func notes(_ status: ImageCaptionsStatus) -> String? {
        let notes = [
            status.again > 0 ? PictureCopy.againKeeps : nil,
            status.nothing > 0 ? PictureCopy.nothingToSay(status.nothing) : nil,
        ].compactMap(\.self)
        return notes.isEmpty ? nil : notes.joined(separator: " ")
    }

    /// What turning it on would do, while no model describes pictures.
    static func whatItDoes(_ status: ImageCaptionsStatus) -> String {
        [
            "Turning this on writes a short description of each photo and picture attachment, so searching by words and the assistant can use "
                + "what it shows. The model reads the small copy your library keeps of each picture. Originals stay where they are.",
            "It needs a chat model that can read pictures. Omnesis checks this with a test picture before using a model.",
            PictureCopy.writtenByAI,
            status.images > 0
                ? "Your library already keeps \(DesktopImageSearch.count(status.images)). "
                + "You choose whether they are described too when you choose a model." : nil,
        ].compactMap(\.self).joined(separator: "\n\n")
    }

    /// How many were described before the model stopped answering, then why it did.
    /// `counts` is whether to say how many are described, which waiting work says already.
    static func unavailable(_ status: ImageCaptionsStatus, counts: Bool = true) -> String {
        [
            status.saysWhatToDo ? nil : "Your library will try again by itself.",
            counts && status.images > 0 ? PictureCopy.described(status.described) + "." : nil,
            status.plainReason,
        ].compactMap(\.self).joined(separator: "\n")
    }

    /// Who else receives the pictures, and how far to trust what is written of them.
    static func footnote(_ status: ImageCaptionsStatus) -> String {
        [
            status.recipient.map { "Your library sends the small copies to \($0), which runs \(status.model ?? "the model")." },
            PictureCopy.writtenByAI,
        ].compactMap(\.self).joined(separator: " ")
    }

    /// Whether the page of `role` offers the pictures from before copies were kept. Nothing would describe them
    /// while no model does.
    static func offersOlderPictures(_ role: String, descriptions: ImageCaptionsStatus?) -> Bool {
        readsPictures(role) && (role != Self.role || descriptions?.state != .off)
    }
}

/// How far describing the pictures has got, what it leaves out, and describing them all again.
struct DesktopImageDescriptionsSection: View {
    let model: DesktopAISettingsModel
    @State private var confirmAgain = false
    @State private var working = false
    @State private var problem: String?

    var body: some View {
        if let status = model.imageDescriptions, status.state == .off {
            DesktopStatusCard(kind: .off, title: "Image descriptions are off", message: DesktopImageDescriptions.whatItDoes(status))
                .accessibilityIdentifier("image-descriptions-state")
            if let waiting { DesktopModelPendingCard(pending: waiting) }
        }
        if let status = model.imageDescriptions, status.state != .off {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
                if let problem { DesktopInlineNotice(tone: .error, text: problem) }
                state(status)
                if status.state != .unavailable { leftOut(status) }
                Text(DesktopImageDescriptions.footnote(status))
                    .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .confirmationDialog(PictureCopy.describeAgainTitle, isPresented: $confirmAgain, titleVisibility: .visible) {
                Button(PictureCopy.describeAgainConfirm.asButtonTitle) { start { try await model.describeImagesAgain() } }
                    .accessibilityIdentifier("image-descriptions-again-confirm")
            } message: {
                Text(PictureCopy.describeAgainMessage)
            }
        }
    }

    /// The pictures waiting for the model, when there are any.
    private var waiting: ModelPending? {
        model.pending.pending(DesktopImageDescriptions.role).flatMap { $0.hasWork ? $0 : nil }
    }

    @ViewBuilder
    private func state(_ status: ImageCaptionsStatus) -> some View {
        if status.state == .unavailable {
            let title = "Pictures can’t be described right now"
            let reason = DesktopImageDescriptions.unavailable(status, counts: waiting?.progress == nil)
            if let waiting {
                DesktopModelPendingCard(pending: waiting, problem: (title, reason), saysItContinues: true)
            } else {
                DesktopStatusCard(kind: .attention, title: title, message: reason).accessibilityIdentifier("image-descriptions-state")
            }
        } else if let waiting {
            DesktopModelPendingCard(pending: waiting, notes: DesktopImageDescriptions.notes(status)) { again(status) }
        } else {
            DesktopStatusCard(
                kind: status.state == .describing ? .working : .ready, title: status.summary,
                message: DesktopImageDescriptions.notes(status),
                progress: status.state == .describing && status.images > 0 ? DesktopStatusProgress(fraction: status.fraction) : nil
            ) { again(status) }
                .accessibilityIdentifier("image-descriptions-state")
        }
    }

    @ViewBuilder
    private func again(_ status: ImageCaptionsStatus) -> some View {
        if status.canDescribeAgain {
            Button(PictureCopy.describeAgain.asButtonTitle) { confirmAgain = true }
                .buttonStyle(DesktopButtonStyle()).disabled(working)
                .accessibilityIdentifier("image-descriptions-again")
        }
    }

    /// The pictures without a description, each kind with what can be done about it beside it.
    @ViewBuilder
    private func leftOut(_ status: ImageCaptionsStatus) -> some View {
        let newOnly = status.describeExisting == false && status.images > 0
        if status.failed > 0 || newOnly {
            DesktopRowGroup {
                if status.failed > 0 {
                    leftOutRow(PictureCopy.couldNotDescribe(status.failed)) {
                        if status.canRetryFailed {
                            Button(PictureCopy.tryTheseAgain.asButtonTitle) { start { try await model.retryFailedDescriptions() } }
                                .buttonStyle(DesktopButtonStyle()).disabled(working)
                                .accessibilityIdentifier("image-descriptions-retry-failed")
                        }
                    }
                }
                if status.failed > 0, newOnly { DesktopRowSeparator() }
                if newOnly {
                    leftOutRow("Older pictures are not described", detail: PictureCopy.newPicturesOnly) {
                        Button(PictureCopy.describeExisting.asButtonTitle) { start { try await model.describeExistingImages() } }
                            .buttonStyle(DesktopButtonStyle()).disabled(working)
                            .accessibilityIdentifier("image-descriptions-include-existing")
                    }
                }
            }
        }
    }

    private func leftOutRow(_ title: String, detail: String? = nil, @ViewBuilder action: () -> some View) -> some View {
        HStack(spacing: DesktopDesignTokens.Space.medium) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(DesktopDesignTokens.Typography.body.weight(.medium))
                if let detail {
                    Text(detail).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: DesktopDesignTokens.Space.medium)
            action()
        }
        .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 10)
        .accessibilityElement(children: .contain)
    }

    private func start(_ request: @escaping @MainActor () async throws -> Void) {
        model.context?.run { _ in
            working = true
            problem = nil
            defer { working = false }
            do {
                try await request()
            } catch is CancellationError {} catch {
                problem = DesktopSettingsError.sentence(error, "Omnesis couldn’t start this. Try again.")
            }
        }
    }
}

/// The sources with pictures from before small copies were kept, each with its own button. Nothing starts until
/// one is pressed.
struct DesktopOlderPicturesSection: View {
    let model: DesktopAISettingsModel
    @Environment(DesktopStore.self) private var store
    @State private var working: Set<String> = []
    /// Why the last press in a row did nothing, by source.
    @State private var problems: [String: String] = [:]
    /// The source whose question is open: reading it means reading all of it.
    @State private var askedAbout: OlderPictures?

    var body: some View {
        if let older = model.olderPictures {
            DesktopSection(title: PictureCopy.olderTitle, footnote: PictureCopy.phonesCatchUp) {
                if !older.isEmpty {
                    Text(PictureCopy.olderIntroduction)
                        .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    // Both models read what is fetched, whichever page this is on.
                    if let sent = PictureCopy.fetchedAreSent(
                        imageSearch: model.imageSearch?.status, descriptions: model.imageDescriptions
                    ) {
                        Text(sent)
                            .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    DesktopRowList(items: older) { row($0) }
                }
            }
            .accessibilityIdentifier("older-pictures")
            .confirmationDialog(
                PictureCopy.readAllQuestion(askedAbout.map { store.sourceFullName($0.sourceId) } ?? "this source"),
                isPresented: Binding(get: { askedAbout != nil }, set: { if !$0 { askedAbout = nil } }),
                titleVisibility: .visible,
                presenting: askedAbout
            ) { source in
                Button(PictureCopy.readAllConfirm.asButtonTitle) { include(source) }
            } message: { _ in
                Text(PictureCopy.readAllMessage)
            }
        }
    }

    private func row(_ source: OlderPictures) -> some View {
        HStack(spacing: DesktopDesignTokens.Space.medium) {
            DesktopIdentityIcon(art: store.sourceIdentity(source.sourceId).art, size: 24)
            VStack(alignment: .leading, spacing: 2) {
                Text(name(source))
                    .font(DesktopDesignTokens.Typography.body.weight(.medium))
                VStack(alignment: .leading, spacing: 2) {
                    if let progress = source.progress {
                        Text(progress).foregroundStyle(source.state == .failed ? DesktopTheme.warning : DesktopTheme.secondary)
                    }
                    ForEach(source.cautions, id: \.self) { Text($0) }
                    if let problem = problems[source.id] {
                        Text(problem).foregroundStyle(DesktopTheme.danger)
                    }
                }
                .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
            }
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: DesktopDesignTokens.Space.medium)
            if working.contains(source.id) || source.isFetching { DesktopActivityIndicator().controlSize(.small) }
            if let title = source.startTitle {
                button(title, source) {
                    if source.asksBeforeStarting { askedAbout = source } else { include(source) }
                }
            } else if source.canStop {
                button(PictureCopy.stop, source) { perform(source) { try await model.stopOlderPictures(sourceId: source.sourceId) } }
            }
        }
        .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 10)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("older-pictures-row-" + source.sourceId)
    }

    private func button(_ title: String, _ source: OlderPictures, press: @escaping () -> Void) -> some View {
        Button(title.asButtonTitle, action: press)
            .buttonStyle(DesktopButtonStyle()).disabled(working.contains(source.id))
            .accessibilityLabel("\(title.asButtonTitle), \(name(source))")
            .accessibilityIdentifier("older-pictures-action-" + source.sourceId)
    }

    /// The source, and whose it is: two of one kind can be listed.
    private func name(_ source: OlderPictures) -> String {
        let account = store.sources.first { $0.id == source.sourceId }.flatMap { store.sourceAccount($0) }
        return [store.sourceIdentity(source.sourceId).name, account].compactMap(\.self).joined(separator: " · ")
    }

    private func include(_ source: OlderPictures) {
        perform(source) { try await model.includeOlderPictures(sourceId: source.sourceId) }
    }

    private func perform(_ source: OlderPictures, _ action: @escaping @MainActor () async throws -> Void) {
        model.context?.run { _ in
            working.insert(source.id)
            problems[source.id] = nil
            defer { working.remove(source.id) }
            do {
                try await action()
            } catch is CancellationError {} catch {
                let name = store.sourceIdentity(source.sourceId).name
                problems[source.id] = DesktopSettingsError.sentence(error, "Omnesis couldn’t do this for \(name). Try again.")
            }
        }
    }
}

/// Asked before a model is given the pictures to describe: who receives them, how many there are already, and
/// whether to describe those too.
struct DesktopDescribePicturesSheet: View {
    let model: String
    /// Who receives the pictures, when the model runs elsewhere.
    let recipient: String?
    let existing: Int
    /// The names of the sources those pictures come from.
    let sources: [String]
    let use: (_ describeExisting: Bool) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var describeExisting: Bool

    init(
        model: String,
        recipient: String?,
        existing: Int,
        sources: [String],
        describeExisting: Bool,
        use: @escaping (_ describeExisting: Bool) -> Void
    ) {
        self.model = model
        self.recipient = recipient
        self.existing = existing
        self.sources = sources
        self.use = use
        _describeExisting = State(initialValue: describeExisting)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            Text(recipient.map(PictureCopy.sendCopiesQuestion) ?? PictureCopy.useDescriberQuestion(model))
                .font(DesktopDesignTokens.Typography.section)
                .fixedSize(horizontal: false, vertical: true)
            if let recipient {
                Text(PictureCopy.remoteDescriber(recipient))
                    .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Text("A description of each picture is written and kept in your library. " + PictureCopy.writtenByAI)
                .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                .fixedSize(horizontal: false, vertical: true)
            if existing > 0 {
                Toggle(PictureCopy.describeExisting(existing), isOn: $describeExisting)
                    .toggleStyle(.desktopCheckbox).accessibilityIdentifier("image-descriptions-existing")
                Text(existingNote)
                    .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack {
                Spacer()
                Button("Cancel", role: .cancel) { dismiss() }.buttonStyle(DesktopButtonStyle())
                Button(recipient == nil ? "Use This Model" : "Send Copies and Use") {
                    dismiss()
                    use(describeExisting)
                }
                .buttonStyle(DesktopButtonStyle(primary: true))
                .accessibilityIdentifier("image-descriptions-use")
            }
        }
        .padding(DesktopDesignTokens.Space.large)
        .frame(width: 460)
    }

    private var existingNote: String {
        [
            PictureCopy.existingSources(sources),
            PictureCopy.describeExistingHint,
            recipient == nil ? nil : PictureCopy.paidPerPicture,
        ].compactMap(\.self).joined(separator: "\n")
    }
}
