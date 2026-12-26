// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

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
            status.nothing > 0 ? PictureCopy.nothingToSay(status.nothing) : nil,
            status.failed > 0 ? PictureCopy.couldNotDescribe(status.failed) : nil,
            status.describeExisting == false ? PictureCopy.newPicturesOnly : nil,
            status.recipient.map { "Your library sends the small copies to \($0), which runs \(status.model ?? "the model")." },
            PictureCopy.writtenByAI,
        ].compactMap(\.self)
        return notes.isEmpty ? nil : notes.joined(separator: " ")
    }
}

/// How far describing the pictures has got, and describing them all again.
struct DesktopImageDescriptionsSection: View {
    let model: DesktopAISettingsModel
    @State private var confirmAgain = false
    @State private var working = false
    @State private var problem: String?

    var body: some View {
        if let status = model.imageDescriptions, status.state != .off {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
                if let problem { DesktopInlineNotice(tone: .error, text: problem) }
                state(status)
                if status.state == .describing, status.images > 0 {
                    ProgressView(value: status.fraction)
                        .accessibilityLabel(status.summary)
                }
            }
            .confirmationDialog(PictureCopy.describeAgainTitle, isPresented: $confirmAgain, titleVisibility: .visible) {
                Button(PictureCopy.describeAgainConfirm) { start { try await model.describeImagesAgain() } }.accessibilityIdentifier("image-descriptions-again-confirm")
            } message: {
                Text(PictureCopy.describeAgainMessage)
            }
        }
    }

    @ViewBuilder
    private func state(_ status: ImageCaptionsStatus) -> some View {
        if status.state == .unavailable {
            DesktopStatusCard(
                kind: .attention, title: "Pictures can’t be described right now",
                message: status.reason ?? "The chosen model isn’t responding."
            )
            .accessibilityIdentifier("image-descriptions-state")
        } else {
            DesktopStatusCard(
                kind: status.state == .describing ? .working : .ready, title: status.summary,
                message: DesktopImageDescriptions.notes(status)
            ) {
                if status.images > 0 {
                    if status.describeExisting == false {
                        Button(PictureCopy.describeExisting) { start { try await model.describeExistingImages() } }
                            .buttonStyle(DesktopButtonStyle()).disabled(working)
                            .accessibilityIdentifier("image-descriptions-include-existing")
                    }
                    Button(PictureCopy.describeAgain) { confirmAgain = true }
                        .buttonStyle(DesktopButtonStyle()).disabled(working)
                        .accessibilityIdentifier("image-descriptions-again")
                }
            }
            .accessibilityIdentifier("image-descriptions-state")
        }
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
    @State private var problem: String?

    var body: some View {
        if let older = model.olderPictures {
            DesktopSection(
                title: PictureCopy.olderTitle,
                footnote: older.isEmpty ? PictureCopy.phonesCatchUp : PictureCopy.nothingDeleted + "\n" + PictureCopy.phonesCatchUp
            ) {
                if let problem { DesktopInlineNotice(tone: .error, text: problem).accessibilityIdentifier("older-pictures-problem") }
                if !older.isEmpty {
                    Text(PictureCopy.olderIntroduction)
                        .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    DesktopRowList(items: older) { row($0) }
                }
            }
            .accessibilityIdentifier("older-pictures")
        }
    }

    private func row(_ source: OlderPictures) -> some View {
        let identity = store.sourceIdentity(source.sourceId)
        let account = store.sources.first { $0.id == source.sourceId }.flatMap { store.sourceAccount($0) }
        return HStack(alignment: .top, spacing: DesktopDesignTokens.Space.medium) {
            DesktopIdentityIcon(art: identity.art, size: 24)
            VStack(alignment: .leading, spacing: 2) {
                Text([identity.name, account].compactMap(\.self).joined(separator: " · "))
                    .font(DesktopDesignTokens.Typography.body.weight(.medium))
                VStack(alignment: .leading, spacing: 2) {
                    if let progress = source.progress {
                        Text(progress).foregroundStyle(source.state == .failed ? DesktopTheme.warning : DesktopTheme.secondary)
                    }
                    if source.startTitle != nil {
                        ForEach(source.cautions, id: \.self) { Text($0) }
                    }
                }
                .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
            }
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: DesktopDesignTokens.Space.medium)
            if working.contains(source.id) || source.state == .running { DesktopActivityIndicator().controlSize(.small) }
            if let title = source.startTitle {
                button(title, source, named: identity.name) { try await model.includeOlderPictures(sourceId: source.sourceId) }
            } else if source.state.underway {
                button(PictureCopy.stop, source, named: identity.name) { try await model.stopOlderPictures(sourceId: source.sourceId) }
            }
        }
        .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 10)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("older-pictures-row-" + source.sourceId)
    }

    private func button(
        _ title: String, _ source: OlderPictures, named name: String, action: @escaping @MainActor () async throws -> Void
    ) -> some View {
        Button(title) {
            model.context?.run { _ in
                working.insert(source.id)
                problem = nil
                defer { working.remove(source.id) }
                do {
                    try await action()
                } catch is CancellationError {} catch {
                    problem = DesktopSettingsError.sentence(error, "Omnesis couldn’t do this for \(name). Try again.")
                }
            }
        }
        .buttonStyle(DesktopButtonStyle()).disabled(working.contains(source.id))
        .accessibilityLabel("\(title), \(name)")
        .accessibilityIdentifier("older-pictures-action-" + source.sourceId)
    }
}

/// Asked before a model is given the pictures to describe: who receives them, how many there are already, and
/// whether to describe those too.
struct DesktopDescribePicturesSheet: View {
    let model: String
    /// Who receives the pictures, when the model runs elsewhere.
    let recipient: String?
    let existing: Int
    let use: (_ describeExisting: Bool) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var describeExisting: Bool

    init(model: String, recipient: String?, existing: Int, describeExisting: Bool, use: @escaping (_ describeExisting: Bool) -> Void) {
        self.model = model
        self.recipient = recipient
        self.existing = existing
        self.use = use
        _describeExisting = State(initialValue: describeExisting)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            Text(recipient.map { "Send small copies of your pictures to \($0)?" } ?? "Use \(model) for image descriptions?").font(DesktopDesignTokens.Typography.section)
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
                Text("Your library already keeps \(existing == 1 ? "1 picture" : "\(existing.formatted()) pictures").")
                    .font(DesktopDesignTokens.Typography.body)
                Toggle(PictureCopy.describeExisting, isOn: $describeExisting)
                    .accessibilityIdentifier("image-descriptions-existing")
                Text(PictureCopy.describeExistingHint)
                    .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
            }
            HStack {
                Spacer()
                Button("Cancel", role: .cancel) { dismiss() }.buttonStyle(DesktopButtonStyle())
                Button("Use \(model)") {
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
}
